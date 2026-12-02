package registrymonitor

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxResponseBytes       = 2 << 20
	defaultInspectTimeout  = 20 * time.Second
	maxCatalogPages        = 100
	maxCatalogRepositories = 480
	maxExpandedImages      = 500
	maxConcurrentTagChecks = 2
	ImageTimePushed        = "pushed"
	ImageTimeCreated       = "created"
)

var imagePattern = regexp.MustCompile(`^[a-z0-9]+(?:(?:[._-][a-z0-9]+)|(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*))*$`)

var digestPattern = regexp.MustCompile(`^[a-z0-9]+(?:[+._-][a-z0-9]+)*:[a-fA-F0-9]{32,}$`)

type Config struct {
	FullScan      bool     `json:"fullScan,omitempty"`
	ReadOnly      bool     `json:"readOnly,omitempty"`
	SkipTLSVerify bool     `json:"skipTLSVerify,omitempty"`
	Endpoint      string   `json:"endpoint"`
	Images        []string `json:"images"`
	AuthMode      string   `json:"authMode,omitempty"`
	Username      string   `json:"username,omitempty"`
	Password      string   `json:"-"`
}

type ImageResult struct {
	Image       string      `json:"image"`
	Tag         string      `json:"tag,omitempty"`
	Tags        []TagResult `json:"tags,omitempty"`
	EarliestTag *TagResult  `json:"earliestTag,omitempty"`
	// CompressedSizeMinBytes and CompressedSizeMaxBytes describe the compressed
	// bytes downloaded for one platform. They differ for multi-platform tags.
	CompressedSizeMinBytes  int64 `json:"compressedSizeMinBytes,omitempty"`
	CompressedSizeMaxBytes  int64 `json:"compressedSizeMaxBytes,omitempty"`
	CompressedSizeAvailable bool  `json:"compressedSizeAvailable,omitempty"`
	// PushedAt and PushTimeAvailable keep the persisted snapshot contract. TimeSource
	// distinguishes an actual Registry push time from the OCI image creation fallback.
	PushedAt          time.Time `json:"pushedAt,omitempty"`
	PushTimeAvailable bool      `json:"pushTimeAvailable,omitempty"`
	TimeSource        string    `json:"timeSource,omitempty"`
	Error             string    `json:"error,omitempty"`
	Stale             bool      `json:"stale,omitempty"`
}

type TagResult struct {
	Tag                     string    `json:"tag"`
	CompressedSizeMinBytes  int64     `json:"compressedSizeMinBytes,omitempty"`
	CompressedSizeMaxBytes  int64     `json:"compressedSizeMaxBytes,omitempty"`
	CompressedSizeAvailable bool      `json:"compressedSizeAvailable,omitempty"`
	PushedAt                time.Time `json:"pushedAt,omitempty"`
	PushTimeAvailable       bool      `json:"pushTimeAvailable,omitempty"`
	TimeSource              string    `json:"timeSource,omitempty"`
}

type Client struct {
	client         *http.Client
	inspectTimeout time.Duration
	tagCache       *tagMetadataCache
	monitorHTTP    *monitorHTTP
}

func New(client *http.Client) *Client {
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &Client{
		monitorHTTP: newMonitorHTTP(), client: client, inspectTimeout: defaultInspectTimeout,
		tagCache: &tagMetadataCache{entries: make(map[tagCacheKey]registryManifestMetadata), harbor: make(map[inspectionScope]harborCapability)},
	}
}

func NormalizeConfig(config Config) Config {
	config.Endpoint = strings.TrimRight(strings.TrimSpace(config.Endpoint), "/")
	config.Username = strings.TrimSpace(config.Username)
	if config.AuthMode == "" {
		if config.Username != "" || config.Password != "" {
			config.AuthMode = "basic"
		} else {
			config.AuthMode = "anonymous"
		}
	}
	images := make([]string, 0, len(config.Images))
	seen := map[string]bool{}
	for _, image := range config.Images {
		image = strings.Trim(strings.ToLower(strings.TrimSpace(image)), "/")
		if image != "" && !seen[image] {
			images = append(images, image)
			seen[image] = true
		}
	}
	config.Images = images
	return config
}

func ValidateConfig(config Config) error {
	config = NormalizeConfig(config)
	parsed, err := url.Parse(config.Endpoint)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("Registry 地址必须使用 HTTP 或 HTTPS")
	}
	if len(config.Images) == 0 {
		return errors.New("请至少填写一个镜像")
	}
	if len(config.Images) > 20 {
		return errors.New("一张卡片最多查询 20 个镜像")
	}
	for _, image := range config.Images {
		if !imagePattern.MatchString(image) && !isImageSelector(image) {
			return fmt.Errorf("镜像名称无效：%s（请勿包含仓库地址、标签或摘要）", image)
		}
	}
	if config.AuthMode != "anonymous" && config.AuthMode != "basic" {
		return errors.New("不支持的 Registry 认证方式")
	}
	if config.AuthMode == "basic" && config.Username == "" {
		return errors.New("用户名不能为空")
	}
	return nil
}

func (client *Client) Inspect(ctx context.Context, config Config) ([]ImageResult, error) {
	return client.inspect(ctx, config, inspectionScope{})
}

// InspectStored reuses metadata only within the same saved card revision.
func (client *Client) InspectStored(ctx context.Context, config Config, cardID, revision string) ([]ImageResult, error) {
	return client.inspect(ctx, config, inspectionScope{cardID: cardID, revision: revision})
}

func (client *Client) inspect(ctx context.Context, config Config, scope inspectionScope) ([]ImageResult, error) {
	config = NormalizeConfig(config)
	if err := ValidateConfig(config); err != nil {
		return nil, err
	}
	if config.SkipTLSVerify {
		// Reuse one connection pool for the inspection, including Harbor's metadata requests.
		inspector, closeConnections, err := client.withoutTLSVerification()
		if err != nil {
			return nil, err
		}
		defer closeConnections()
		client = inspector
		config.SkipTLSVerify = false
	}
	timeout := client.inspectTimeout
	if timeout <= 0 {
		timeout = defaultInspectTimeout
	}
	// One deadline covers every image and authentication round trip in this card inspection.
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	images := config.Images
	var catalogErr error
	if hasImageSelector(images) {
		var repositories []string
		repositories, catalogErr = client.catalog(ctx, config)
		if catalogErr == nil {
			var expandErr error
			images, expandErr = expandImageSelectors(ctx, images, repositories)
			if expandErr != nil {
				catalogErr = expandErr
				images = config.Images
			}
		}
	}
	results := make([]ImageResult, 0, len(images))
	checkHarbor, harborChecked := true, false
	for _, image := range images {
		result := ImageResult{Image: image}
		if isImageSelector(image) {
			if catalogErr != nil {
				result.Error = compactError(catalogErr)
			} else {
				result.Error = "Registry 仓库目录没有匹配的镜像"
			}
			results = append(results, result)
			continue
		}
		if err := ctx.Err(); err != nil {
			result.Error = compactError(err)
			results = append(results, result)
			continue
		}
		tags, err := client.tags(ctx, config, image)
		if err != nil {
			result.Error = compactError(err)
			results = append(results, result)
			continue
		}
		recentTags, earliestTag := displayTags(tags)
		selectedTags := append([]string(nil), recentTags...)
		if earliestTag != "" {
			selectedTags = append(selectedTags, earliestTag)
		}
		if !harborChecked && len(selectedTags) > 0 && strings.Contains(image, "/") && scope.revision != "" {
			checkHarbor = client.harborTimeSupported(ctx, config, scope, image, selectedTags[0])
			harborChecked = true
		}
		details := client.inspectTags(ctx, config, scope, image, selectedTags, checkHarbor)
		result.Tags = details[:len(recentTags)]
		if earliestTag != "" {
			result.EarliestTag = &details[len(details)-1]
		}
		if len(result.Tags) > 0 {
			result.Tag = result.Tags[0].Tag
		}
		if result.Tag == "" {
			// 修复空仓库使整张卡片进入错误状态：无标签仓库不产生可展示的镜像结果。
			continue
		}
		latest := result.Tags[0]
		result.CompressedSizeMinBytes = latest.CompressedSizeMinBytes
		result.CompressedSizeMaxBytes = latest.CompressedSizeMaxBytes
		result.CompressedSizeAvailable = latest.CompressedSizeAvailable
		result.PushedAt = latest.PushedAt
		result.PushTimeAvailable = latest.PushTimeAvailable
		result.TimeSource = latest.TimeSource
		results = append(results, result)
	}
	return results, nil
}

func (client *Client) inspectTags(ctx context.Context, config Config, scope inspectionScope, image string, tags []string, checkHarbor bool) []TagResult {
	results := make([]TagResult, len(tags))
	var wait sync.WaitGroup
	// Limit the request burst when a refresh loads several versions of the same repository.
	workers := min(maxConcurrentTagChecks, len(tags))
	for worker := range workers {
		wait.Go(func() {
			for index := worker; index < len(tags); index += workers {
				results[index] = client.inspectTag(ctx, config, tagCacheKey{scope: scope, image: image, tag: tags[index]}, checkHarbor)
			}
		})
	}
	wait.Wait()
	return results
}

func (client *Client) inspectTag(ctx context.Context, config Config, key tagCacheKey, checkHarbor bool) TagResult {
	result := TagResult{Tag: key.tag}
	previous := client.tagCache.get(key)
	metadata, ok := client.registryManifestMetadata(ctx, config, key.image, key.tag, 2, previous)
	// Only publish a size range when every platform supplied complete metadata.
	if metadata.CompressedSizesComplete && len(metadata.CompressedSizes) > 0 {
		result.CompressedSizeMinBytes = metadata.CompressedSizes[0]
		result.CompressedSizeMaxBytes = metadata.CompressedSizes[0]
		for _, size := range metadata.CompressedSizes[1:] {
			result.CompressedSizeMinBytes = min(result.CompressedSizeMinBytes, size)
			result.CompressedSizeMaxBytes = max(result.CompressedSizeMaxBytes, size)
		}
		result.CompressedSizeAvailable = true
	}
	if checkHarbor {
		if pushedAt, ok := client.harborPushTime(ctx, config, key.image, key.tag); ok {
			result.PushedAt = pushedAt
			result.PushTimeAvailable = true
			result.TimeSource = ImageTimePushed
		}
	}
	if !result.PushTimeAvailable {
		if !metadata.configRead && metadata.ConfigDigest != "" {
			cfg, read := client.registryImageConfig(ctx, config, key.image, metadata.ConfigDigest)
			metadata.config, metadata.configRead = cfg, read
		}
		if !metadata.config.Created.IsZero() {
			result.PushedAt = metadata.config.Created
			result.PushTimeAvailable = true
			result.TimeSource = ImageTimeCreated
		}
	}
	// Preserve validators independently of optional creation times. A failed
	// config read is retried even when the root subsequently returns 304.
	if ok && metadata.etag != "" && !metadata.retryChildren {
		client.tagCache.put(key, metadata)
	}
	return result
}

func isImageSelector(value string) bool {
	if value == "*" || value == "*/*" {
		return true
	}
	prefix, ok := strings.CutSuffix(value, "/*")
	return ok && imagePattern.MatchString(prefix)
}

func hasImageSelector(images []string) bool {
	for _, image := range images {
		if isImageSelector(image) {
			return true
		}
	}
	return false
}

func expandImageSelectors(ctx context.Context, configured, repositories []string) ([]string, error) {
	sort.Strings(repositories)
	expanded := make([]string, 0, len(configured)+len(repositories))
	seen := map[string]bool{}
	appendImage := func(image string) error {
		if !seen[image] {
			if len(expanded) >= maxExpandedImages {
				return fmt.Errorf("Registry 镜像匹配结果过多（最多 %d 个）", maxExpandedImages)
			}
			expanded = append(expanded, image)
			seen[image] = true
		}
		return nil
	}
	for _, configuredImage := range configured {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !isImageSelector(configuredImage) {
			if err := appendImage(configuredImage); err != nil {
				return nil, err
			}
			continue
		}
		// A selector with no catalog matches contributes no result; an empty Registry is a successful state.
		prefix := strings.TrimSuffix(configuredImage, "*")
		for _, repository := range repositories {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if prefix == "" || prefix == "*/" || strings.HasPrefix(repository, prefix) {
				if err := appendImage(repository); err != nil {
					return nil, err
				}
			}
		}
	}
	return expanded, nil
}

func (client *Client) catalog(ctx context.Context, config Config) ([]string, error) {
	endpoint, err := url.Parse(config.Endpoint)
	if err != nil {
		return nil, err
	}
	catalogPath := strings.TrimRight(endpoint.Path, "/") + "/v2/_catalog"
	next := *endpoint
	next.Path, next.RawPath, next.RawQuery = catalogPath, "", "n=100"
	seenPages := map[string]bool{}
	repositories := []string{}
	seenRepositories := map[string]bool{}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if len(seenPages) >= maxCatalogPages {
			return nil, fmt.Errorf("Registry 仓库目录分页过多（最多 %d 页）", maxCatalogPages)
		}
		pageURL := next.String()
		if seenPages[pageURL] {
			return nil, errors.New("Registry 仓库目录返回了重复分页")
		}
		seenPages[pageURL] = true
		names, following, err := client.catalogPage(ctx, config, next.RawQuery)
		if err != nil {
			return nil, err
		}
		for _, repository := range names {
			repository = strings.Trim(strings.ToLower(strings.TrimSpace(repository)), "/")
			if imagePattern.MatchString(repository) && !seenRepositories[repository] {
				if len(repositories) >= maxCatalogRepositories {
					return nil, fmt.Errorf("Registry 仓库目录包含过多镜像（最多 %d 个）", maxCatalogRepositories)
				}
				repositories = append(repositories, repository)
				seenRepositories[repository] = true
			}
		}
		if following == "" {
			return repositories, nil
		}
		next.RawQuery = following
	}
}

// catalogPage returns only the validated query for the next page. The endpoint
// and path always come from the saved connection, including after a restart.
func (client *Client) catalogPage(ctx context.Context, config Config, query string) ([]string, string, error) {
	endpoint, err := url.Parse(config.Endpoint)
	if err != nil {
		return nil, "", err
	}
	current := *endpoint
	current.Path = strings.TrimRight(endpoint.Path, "/") + "/v2/_catalog"
	current.RawPath = ""
	current.RawQuery = query
	if current.RawQuery == "" {
		current.RawQuery = "n=100"
	}
	if err := validateScanPage(current.RawQuery); err != nil {
		return nil, "", err
	}
	response, requestErr := client.doAuthenticated(ctx, current.String(), config)
	if requestErr != nil {
		return nil, "", requestErr
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		response.Body.Close()
		return nil, "", fmt.Errorf("Registry 仓库目录返回 HTTP %d", response.StatusCode)
	}
	var document struct {
		Repositories []string `json:"repositories"`
	}
	decodeErr := decodeJSON(response.Body, &document)
	link := strings.Join(response.Header.Values("Link"), ",")
	response.Body.Close()
	if decodeErr != nil {
		return nil, "", fmt.Errorf("解析 Registry 仓库目录：%w", decodeErr)
	}
	if strings.TrimSpace(link) == "" {
		return document.Repositories, "", nil
	}
	next, err := resolveCatalogLink(link, &current, endpoint, current.Path)
	if err != nil {
		return nil, "", err
	}
	if next.RawQuery == "" {
		return nil, "", errors.New("Registry 目录返回空分页")
	}
	return document.Repositories, next.RawQuery, nil
}

func validateScanPage(query string) error {
	values, err := url.ParseQuery(query)
	if err != nil || len(query) > 4096 {
		return errors.New("Registry 分页无效")
	}
	for name := range values {
		if name != "last" && name != "n" {
			return errors.New("Registry 分页参数无效")
		}
	}
	return nil
}

func resolveCatalogLink(link string, current, endpoint *url.URL, catalogPath string) (*url.URL, error) {
	var target string
	for _, value := range splitLinkValues(link) {
		start := strings.Index(value, "<")
		end := strings.Index(value, ">")
		if start < 0 || end <= start+1 || !linkHasRelation(value[end+1:], "next") {
			continue
		}
		target = value[start+1 : end]
		break
	}
	if target == "" {
		return nil, errors.New("Registry 仓库目录返回了无效分页")
	}
	reference, err := url.Parse(target)
	if err != nil {
		return nil, errors.New("Registry 仓库目录返回了无效分页")
	}
	resolved := current.ResolveReference(reference)
	if resolved.Scheme != endpoint.Scheme || resolved.Host != endpoint.Host || resolved.User != nil || resolved.Path != catalogPath || resolved.Fragment != "" {
		return nil, errors.New("Registry 仓库目录分页不能离开当前 Registry")
	}
	for name := range resolved.Query() {
		if name != "n" && name != "last" {
			return nil, errors.New("Registry 仓库目录返回了无效分页参数")
		}
	}
	return resolved, nil
}

func splitLinkValues(header string) []string {
	values := []string{}
	start := 0
	inAngle, inQuote, escaped := false, false, false
	for index, character := range header {
		switch {
		case escaped:
			escaped = false
		case inQuote && character == '\\':
			escaped = true
		case character == '"' && !inAngle:
			inQuote = !inQuote
		case character == '<' && !inQuote:
			inAngle = true
		case character == '>' && !inQuote:
			inAngle = false
		case character == ',' && !inAngle && !inQuote:
			values = append(values, strings.TrimSpace(header[start:index]))
			start = index + 1
		}
	}
	values = append(values, strings.TrimSpace(header[start:]))
	return values
}

func linkHasRelation(parameters, wanted string) bool {
	for _, parameter := range strings.Split(parameters, ";") {
		name, value, ok := strings.Cut(strings.TrimSpace(parameter), "=")
		if !ok || !strings.EqualFold(name, "rel") {
			continue
		}
		for _, relation := range strings.Fields(strings.Trim(strings.TrimSpace(value), `"`)) {
			if strings.EqualFold(relation, wanted) {
				return true
			}
		}
	}
	return false
}

func (client *Client) tags(ctx context.Context, config Config, image string) ([]string, error) {
	var selected []string
	query := ""
	seen := map[string]bool{}
	for len(seen) < maxCatalogPages {
		if seen[query] {
			return nil, errors.New("Registry 标签列表返回重复分页")
		}
		seen[query] = true
		tags, next, err := client.tagsPage(ctx, config, image, query)
		if err != nil {
			return nil, err
		}
		selected = MergeDisplayTags(selected, tags)
		if next == "" {
			return selected, nil
		}
		query = next
	}
	return nil, errors.New("Registry 标签分页超过上限")
}
func (client *Client) tagsPage(ctx context.Context, config Config, image, query string) ([]string, string, error) {
	if err := validateScanPage(query); err != nil {
		return nil, "", err
	}
	target, err := url.Parse(config.Endpoint + "/v2/" + escapeRepository(image) + "/tags/list")
	if err != nil {
		return nil, "", err
	}
	target.RawQuery = query
	response, err := client.doAuthenticated(ctx, target.String(), config)
	if err != nil {
		return nil, "", err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, "", fmt.Errorf("Registry 返回 HTTP %d", response.StatusCode)
	}
	var document struct{ Tags []string }
	if err = decodeJSON(response.Body, &document); err != nil {
		return nil, "", fmt.Errorf("解析标签列表：%w", err)
	}
	link := strings.Join(response.Header.Values("Link"), ",")
	if strings.TrimSpace(link) == "" {
		return document.Tags, "", nil
	}
	next, err := resolveCatalogLink(link, target, target, target.Path)
	if err != nil {
		return nil, "", err
	}
	if next.RawQuery == "" {
		return nil, "", errors.New("Registry 标签列表返回空分页")
	}
	return document.Tags, next.RawQuery, nil
}

func (client *Client) doAuthenticated(ctx context.Context, endpoint string, config Config) (*http.Response, error) {
	return client.doAuthenticatedAccept(ctx, endpoint, config, "application/json")
}

func (client *Client) doAuthenticatedAccept(ctx context.Context, endpoint string, config Config, accept string) (*http.Response, error) {
	return client.doAuthenticatedMethod(ctx, http.MethodGet, endpoint, config, accept, "")
}

func (client *Client) doAuthenticatedMethod(ctx context.Context, method, endpoint string, config Config, accept, ifNoneMatch string) (*http.Response, error) {
	if config.SkipTLSVerify {
		inspector, closeConnections, err := client.withoutTLSVerification()
		if err != nil {
			return nil, err
		}
		defer closeConnections()
		client = inspector
	}
	request, err := http.NewRequestWithContext(ctx, method, endpoint, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Accept", accept)
	if ifNoneMatch != "" {
		request.Header.Set("If-None-Match", ifNoneMatch)
	}
	if config.AuthMode == "basic" || config.Username != "" {
		request.SetBasicAuth(config.Username, config.Password)
	}
	repo, _ := ctx.Value(scanRepositoryKey{}).(string)
	key := scopedKey(ctx, repo, "pull")
	if token := client.monitorHTTP.token(key); token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response, err := client.doRegistryRequest(request)
	if err != nil || response.StatusCode != http.StatusUnauthorized {
		return response, err
	}
	challenge := strings.TrimSpace(response.Header.Get("WWW-Authenticate"))
	response.Body.Close()
	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(challenge)), "bearer ") {
		return response, nil
	}
	client.monitorHTTP.saveToken(key, bearerToken{})
	token, err := client.exchangeToken(ctx, challenge, config)
	if err != nil {
		return nil, err
	}
	retry := request.Clone(ctx)
	retry.Header.Set("Authorization", "Bearer "+token.value)
	result, err := client.doRegistryRequest(retry)
	if err == nil && result.StatusCode >= 200 && result.StatusCode < 400 {
		client.monitorHTTP.saveToken(key, token)
	}
	return result, err
}

func (client *Client) withoutTLSVerification() (*Client, func(), error) {
	copyClient := *client.client
	transport, ok := copyClient.Transport.(*http.Transport)
	if copyClient.Transport == nil {
		transport, ok = http.DefaultTransport.(*http.Transport)
	}
	if !ok {
		return nil, nil, errors.New("transport does not support explicit TLS configuration")
	}
	transport = transport.Clone()
	if transport.TLSClientConfig == nil {
		transport.TLSClientConfig = &tls.Config{}
	}
	transport.TLSClientConfig.InsecureSkipVerify = true // Explicit per-connection choice on the cloned transport.
	copyClient.Transport = transport
	copyInspector := *client
	copyInspector.client = &copyClient
	return &copyInspector, transport.CloseIdleConnections, nil
}

func (client *Client) doRegistryRequest(request *http.Request) (*http.Response, error) {
	registryClient := *client.client
	registryClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if scope, _ := request.Context().Value(scanContextKey{}).(inspectionScope); scope.revision != "" {
		trace, _ := request.Context().Value(traceKey{}).(*scanTrace)
		waitStart := time.Now()
		release, err := client.monitorHTTP.acquire(request)
		if trace != nil {
			trace.WaitMicros += time.Since(waitStart).Microseconds()
		}
		if err != nil {
			if trace != nil {
				trace.budgetBlocked = true
			}
			return nil, err
		}
		start := time.Now()
		phase := phaseFor(request)
		response, err := registryClient.Do(request)
		if err != nil {
			release()
			if trace != nil {
				trace.observe(phase, 0, start)
			}
			return nil, err
		}
		response.Body = &budgetBody{ReadCloser: response.Body, release: func() {
			release()
			if trace != nil {
				trace.observe(phase, response.StatusCode, start)
			}
		}}
		return response, nil
	}
	return registryClient.Do(request)
}

func (client *Client) exchangeToken(ctx context.Context, challenge string, config Config) (bearerToken, error) {
	parameters := parseChallenge(strings.TrimSpace(challenge[len("Bearer "):]))
	realm := parameters["realm"]
	parsed, err := url.Parse(realm)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return bearerToken{}, errors.New("Registry 返回了无效的令牌服务地址")
	}
	// A Bearer realm owns its HTTP/HTTPS choice independently from the Registry endpoint.
	query := parsed.Query()
	for _, name := range []string{"service", "scope"} {
		if parameters[name] != "" {
			query.Set(name, parameters[name])
		}
	}
	if config.Username != "" {
		query.Set("account", config.Username)
	}
	parsed.RawQuery = query.Encode()
	request, err := http.NewRequestWithContext(context.WithValue(ctx, tokenRequestKey{}, true), http.MethodGet, parsed.String(), nil)
	if err != nil {
		return bearerToken{}, err
	}
	if config.AuthMode == "basic" || config.Username != "" {
		request.SetBasicAuth(config.Username, config.Password)
	}
	response, err := client.doRegistryRequest(request)
	if err != nil {
		return bearerToken{}, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return bearerToken{}, fmt.Errorf("令牌服务返回 HTTP %d", response.StatusCode)
	}
	var document struct {
		Token       string `json:"token"`
		Expires     int64  `json:"expires_in"`
		AccessToken string `json:"access_token"`
	}
	if err := decodeJSON(response.Body, &document); err != nil {
		return bearerToken{}, fmt.Errorf("解析 Registry 令牌：%w", err)
	}
	if document.Token == "" {
		document.Token = document.AccessToken
	}
	if document.Token == "" {
		return bearerToken{}, errors.New("令牌服务没有返回 token")
	}
	ttl := document.Expires
	if ttl == 0 {
		ttl = 60
	}
	return bearerToken{value: document.Token, until: time.Now().Add(time.Duration(min(ttl, 86400)-5) * time.Second)}, nil
}

func (client *Client) harborPushTime(ctx context.Context, config Config, image, tag string) (time.Time, bool) {
	if !strings.Contains(image, "/") {
		return time.Time{}, false
	}
	response, err := client.harborArtifactRequest(ctx, config, image, tag)
	if err != nil {
		return time.Time{}, false
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return time.Time{}, false
	}
	var document struct {
		PushTime time.Time `json:"push_time"`
	}
	if decodeJSON(response.Body, &document) != nil || document.PushTime.IsZero() {
		return time.Time{}, false
	}
	return document.PushTime, true
}

func (client *Client) harborArtifactRequest(ctx context.Context, config Config, image, tag string) (*http.Response, error) {
	project, repository, _ := strings.Cut(image, "/")
	endpoint := config.Endpoint + "/api/v2.0/projects/" + url.PathEscape(project) + "/repositories/" + url.PathEscape(repository) + "/artifacts/" + url.PathEscape(tag)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	if config.AuthMode == "basic" || config.Username != "" {
		request.SetBasicAuth(config.Username, config.Password)
	}
	return client.doRegistryRequest(request)
}

type registryConfigMetadata struct {
	Created      time.Time `json:"created"`
	OS           string    `json:"os"`
	Architecture string    `json:"architecture"`
	Variant      string    `json:"variant"`
}

func (client *Client) registryImageConfig(ctx context.Context, config Config, image, configDigest string) (registryConfigMetadata, bool) {
	if !digestPattern.MatchString(configDigest) {
		return registryConfigMetadata{}, false
	}
	blobURL := config.Endpoint + "/v2/" + escapeRepository(image) + "/blobs/" + configDigest
	key := scopedKey(ctx, image, "config:"+configDigest)
	if cached := client.tagCache.get(key); cached.configRead {
		return cached.config, true
	}
	response, err := client.doAuthenticated(ctx, blobURL, config)
	if err != nil {
		rememberReadError(ctx, err)
		return registryConfigMetadata{}, false
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.StatusCode != http.StatusNotFound {
			rememberReadError(ctx, fmt.Errorf("Registry read returned HTTP %d", response.StatusCode))
		}
		return registryConfigMetadata{}, false
	}
	var imageConfig registryConfigMetadata
	if err := decodeJSON(response.Body, &imageConfig); err != nil {
		rememberReadError(ctx, err)
		return registryConfigMetadata{}, false
	}
	client.tagCache.put(key, registryManifestMetadata{configRead: true, config: imageConfig})
	return imageConfig, true
}

type registryManifestMetadata struct {
	ConfigDigest            string
	CompressedSizes         []int64
	CompressedSizesComplete bool
	etag                    string
	config                  registryConfigMetadata
	configRead              bool
	retryChildren           bool
}

func (client *Client) registryManifestMetadata(ctx context.Context, config Config, image, reference string, remainingDepth int, previous registryManifestMetadata) (registryManifestMetadata, bool) {
	if remainingDepth < 1 {
		return registryManifestMetadata{}, false
	}
	manifestURL := config.Endpoint + "/v2/" + escapeRepository(image) + "/manifests/" + url.PathEscape(reference)
	response, err := client.doAuthenticatedMethod(ctx, http.MethodGet, manifestURL, config, strings.Join([]string{
		"application/vnd.oci.image.manifest.v1+json",
		"application/vnd.oci.image.index.v1+json",
		"application/vnd.docker.distribution.manifest.v2+json",
		"application/vnd.docker.distribution.manifest.list.v2+json",
	}, ", "), previous.etag)
	if err != nil {
		rememberReadError(ctx, err)
		return registryManifestMetadata{}, false
	}
	if response.StatusCode == http.StatusNotModified && previous.etag != "" {
		response.Body.Close()
		return previous, true
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.StatusCode != http.StatusNotFound {
			rememberReadError(ctx, fmt.Errorf("Registry read returned HTTP %d", response.StatusCode))
		}
		response.Body.Close()
		return registryManifestMetadata{}, false
	}
	var manifest struct {
		Config struct {
			Digest string `json:"digest"`
			Size   *int64 `json:"size"`
		} `json:"config"`
		Layers []struct {
			Size *int64 `json:"size"`
		} `json:"layers"`
		Manifests []struct {
			Digest      string            `json:"digest"`
			Annotations map[string]string `json:"annotations"`
		} `json:"manifests"`
	}
	decodeErr := decodeJSON(response.Body, &manifest)
	response.Body.Close()
	if decodeErr != nil {
		rememberReadError(ctx, decodeErr)
		return registryManifestMetadata{}, false
	}
	metadata := registryManifestMetadata{}
	if etag := response.Header.Get("ETag"); len(etag) >= 2 && etag[0] == '"' && etag[len(etag)-1] == '"' &&
		!strings.Contains(etag[1:len(etag)-1], `"`) {
		metadata.etag = etag
	}
	if digestPattern.MatchString(manifest.Config.Digest) {
		metadata.ConfigDigest = manifest.Config.Digest
		if manifest.Config.Size != nil && *manifest.Config.Size >= 0 {
			total := *manifest.Config.Size
			complete := true
			for _, layer := range manifest.Layers {
				if layer.Size == nil || *layer.Size < 0 {
					complete = false
					break
				}
				if *layer.Size > (1<<63-1)-total {
					complete = false
					break
				}
				total += *layer.Size
			}
			if complete {
				metadata.CompressedSizes = append(metadata.CompressedSizes, total)
				metadata.CompressedSizesComplete = true
			}
		}
		return metadata, true
	}
	allSizesComplete := true
	foundChild := false
	for _, child := range manifest.Manifests {
		if child.Annotations["vnd.docker.reference.type"] == "attestation-manifest" {
			continue
		}
		if !digestPattern.MatchString(child.Digest) {
			continue
		}
		foundChild = true
		childKey := scopedKey(ctx, image, "manifest:"+child.Digest)
		childMetadata := client.tagCache.get(childKey)
		ok := childMetadata.ConfigDigest != ""
		if !ok {
			childMetadata, ok = client.registryManifestMetadata(ctx, config, image, child.Digest, remainingDepth-1, registryManifestMetadata{})
			if ok && !childMetadata.retryChildren {
				client.tagCache.put(childKey, childMetadata)
			}
		}
		if ok {
			if metadata.ConfigDigest == "" {
				metadata.ConfigDigest = childMetadata.ConfigDigest
			}
			if childMetadata.retryChildren {
				metadata.retryChildren = true
			}
			if childMetadata.CompressedSizesComplete {
				metadata.CompressedSizes = append(metadata.CompressedSizes, childMetadata.CompressedSizes...)
			} else {
				allSizesComplete = false
			}
		} else {
			// A platform failure makes the range incomplete; do not present the remaining sizes as authoritative.
			allSizesComplete = false
			metadata.retryChildren = true
		}
	}
	metadata.CompressedSizesComplete = foundChild && allSizesComplete && len(metadata.CompressedSizes) > 0
	return metadata, metadata.ConfigDigest != "" || len(metadata.CompressedSizes) > 0
}

func latestTag(tags []string) string {
	recent, _ := displayTags(tags)
	if len(recent) > 0 {
		return recent[0]
	}
	return ""
}

func displayTags(tags []string) ([]string, string) {
	unique := make([]string, 0, len(tags))
	seen := map[string]bool{}
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag != "" && !seen[tag] {
			unique = append(unique, tag)
			seen[tag] = true
		}
	}
	versions := make([]string, 0, len(unique))
	for _, tag := range unique {
		if _, ok := semanticParts(tag); ok {
			versions = append(versions, tag)
		}
	}
	if len(versions) > 0 {
		sort.Slice(versions, func(i, j int) bool { return compareSemantic(versions[i], versions[j]) > 0 })
		unique = versions
	} else {
		sort.Sort(sort.Reverse(sort.StringSlice(unique)))
		for index, tag := range unique {
			if tag == "latest" {
				copy(unique[1:index+1], unique[0:index])
				unique[0] = tag
				break
			}
		}
	}
	recentCount := min(5, len(unique))
	recent := append([]string(nil), unique[:recentCount]...)
	if len(unique) > recentCount {
		return recent, unique[len(unique)-1]
	}
	return recent, ""
}

func semanticParts(value string) ([]int, bool) {
	value = strings.TrimPrefix(strings.TrimSpace(value), "v")
	core := strings.SplitN(value, "-", 2)[0]
	segments := strings.Split(core, ".")
	if len(segments) < 2 || len(segments) > 4 {
		return nil, false
	}
	parts := make([]int, len(segments))
	for index, segment := range segments {
		if segment == "" {
			return nil, false
		}
		part, err := strconv.Atoi(segment)
		if err != nil {
			return nil, false
		}
		parts[index] = part
	}
	return parts, true
}

func compareSemantic(left, right string) int {
	a, _ := semanticParts(left)
	b, _ := semanticParts(right)
	for index := 0; index < 4; index++ {
		var av, bv int
		if index < len(a) {
			av = a[index]
		}
		if index < len(b) {
			bv = b[index]
		}
		if av > bv {
			return 1
		}
		if av < bv {
			return -1
		}
	}
	leftPrerelease := strings.Contains(strings.TrimPrefix(left, "v"), "-")
	rightPrerelease := strings.Contains(strings.TrimPrefix(right, "v"), "-")
	if leftPrerelease != rightPrerelease {
		if leftPrerelease {
			return -1
		}
		return 1
	}
	return strings.Compare(left, right)
}

func parseChallenge(value string) map[string]string {
	result := map[string]string{}
	for _, field := range strings.Split(value, ",") {
		name, raw, ok := strings.Cut(strings.TrimSpace(field), "=")
		if ok {
			result[strings.ToLower(name)] = strings.Trim(strings.TrimSpace(raw), `"`)
		}
	}
	return result
}

func escapeRepository(value string) string {
	parts := strings.Split(value, "/")
	for index := range parts {
		parts[index] = url.PathEscape(parts[index])
	}
	return strings.Join(parts, "/")
}

func decodeJSON(reader io.Reader, destination any) error {
	raw, err := io.ReadAll(io.LimitReader(reader, maxResponseBytes+1))
	if err != nil {
		return err
	}
	if len(raw) > maxResponseBytes {
		return errors.New("响应内容超过 2 MiB")
	}
	return json.Unmarshal(raw, destination)
}

func compactError(err error) string {
	message := strings.TrimSpace(err.Error())
	if len(message) > 180 {
		message = message[:180]
	}
	return message
}
