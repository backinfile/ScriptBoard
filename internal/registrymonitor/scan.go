package registrymonitor

import (
	"context"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// A saved scan reads one catalog page, one tag list, or one displayed tag at a
// time. No resumable request can supply a Registry URL or credentials.
type ScanRequest struct {
	Image string `json:"image,omitempty"`
	Tag   string `json:"tag,omitempty"`
	Page  string `json:"page,omitempty"`
}
type ScanRead struct {
	Deferred bool       `json:"deferred,omitempty"`
	Timing   ScanTiming `json:"timing,omitempty"`
	Names    []string   `json:"names,omitempty"`
	Next     string     `json:"next,omitempty"`
	Detail   TagResult  `json:"detail,omitempty"`
}
type ScanReader interface {
	ReadScan(context.Context, string, ScanRequest) (ScanRead, error)
}

var scanTagPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)

func (r ScanRequest) Valid() bool {
	if r.Image == "" {
		return r.Tag == "" && len(r.Page) <= 4096
	}
	return (r.Page == "" || r.Tag == "" && len(r.Page) <= 4096) && len(r.Image) <= 255 && imagePattern.MatchString(r.Image) && (r.Tag == "" || scanTagPattern.MatchString(r.Tag))
}
func UsesCatalog(images []string) bool { return hasImageSelector(images) }
func ExpandRepositories(ctx context.Context, images, catalog []string) ([]string, error) {
	return expandImageSelectors(ctx, images, catalog)
}

const ScanUnitTimeout = 8 * time.Second
const CatalogPageLimit = maxCatalogPages
const CatalogRepositoryLimit = maxCatalogRepositories

type scanContextKey struct{}
type scanRepositoryKey struct{}

func scopedKey(ctx context.Context, image, tag string) tagCacheKey {
	scope, _ := ctx.Value(scanContextKey{}).(inspectionScope)
	return tagCacheKey{scope: scope, image: image, tag: tag}
}

func (c *Client) ReadScan(ctx context.Context, cfg Config, cardID, revision string, r ScanRequest) (out ScanRead, resultErr error) {
	trace := &scanTrace{ScanTiming: ScanTiming{Phases: map[string]PhaseTiming{}}}
	ctx = context.WithValue(ctx, traceKey{}, trace)
	defer func() {
		out.Timing = trace.ScanTiming
		if trace.budgetBlocked {
			out.Deferred = true
			resultErr = nil
		}
	}()
	ctx, cancel := context.WithTimeout(ctx, ScanUnitTimeout)
	defer cancel()
	if !r.Valid() {
		return out, errors.New("Registry 扫描参数无效")
	}
	if r.Image == "" && !UsesCatalog(cfg.Images) {
		return out, errors.New("此连接未配置目录扫描")
	}
	if r.Image != "" && !matchesScanImage(cfg.Images, r.Image) {
		return out, errors.New("镜像不在此卡片配置范围内")
	}
	if cfg.SkipTLSVerify {
		inspector, err := c.scanTLSClient()
		if err != nil {
			return out, err
		}
		c = inspector
	}
	cfg.SkipTLSVerify = false
	scope := inspectionScope{cardID: cardID, revision: revision}
	ctx = context.WithValue(ctx, scanContextKey{}, scope)
	ctx = context.WithValue(ctx, scanRepositoryKey{}, r.Image)
	if r.Image == "" {
		names, next, err := c.catalogPage(ctx, cfg, r.Page)
		if err != nil {
			return out, err
		}
		out.Next = next
		for _, name := range names {
			name = strings.Trim(strings.ToLower(strings.TrimSpace(name)), "/")
			if imagePattern.MatchString(name) && len(name) <= 255 && matchesScanImage(cfg.Images, name) {
				out.Names = append(out.Names, name)
			}
		}
		return out, nil
	}
	if r.Tag == "" {
		tags, next, err := c.tagsPage(ctx, cfg, r.Image, r.Page)
		if err != nil {
			return out, err
		}
		out.Next = next
		recent, earliest := displayTags(tags)
		out.Names = recent
		if earliest != "" {
			out.Names = append(out.Names, earliest)
		}
		return out, nil
	}
	harbor := strings.Contains(r.Image, "/") && c.harborTimeSupported(ctx, cfg, scope, r.Image, r.Tag)
	out.Detail = c.inspectTag(ctx, cfg, tagCacheKey{scope: scope, image: r.Image, tag: r.Tag}, harbor)
	if err := ctx.Err(); err != nil {
		return out, err
	}
	return out, trace.readErr
}

func matchesScanImage(images []string, name string) bool {
	for _, v := range images {
		if v == name || v == "*" || v == "*/*" || isImageSelector(v) && strings.HasPrefix(name, strings.TrimSuffix(v, "*")) {
			return true
		}
	}
	return false
}

type hostBudget struct {
	rate   *rate.Limiter
	active chan struct{}
	last   time.Time
}
type monitorHTTP struct {
	mu        sync.Mutex
	hosts     map[string]*hostBudget
	tokens    map[tagCacheKey]bearerToken
	tlsOnce   sync.Once
	tlsClient *Client
	tlsErr    error
}

func newMonitorHTTP() *monitorHTTP {
	return &monitorHTTP{hosts: make(map[string]*hostBudget), tokens: make(map[tagCacheKey]bearerToken)}
}
func (c *Client) scanTLSClient() (*Client, error) {
	h := c.monitorHTTP
	h.tlsOnce.Do(func() { h.tlsClient, _, h.tlsErr = c.withoutTLSVerification() })
	return h.tlsClient, h.tlsErr
}
func (h *monitorHTTP) acquire(request *http.Request) (func(), error) {
	port := request.URL.Port()
	if port == "" {
		if request.URL.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}
	key := strings.ToLower(request.URL.Hostname()) + ":" + port
	h.mu.Lock()
	budget := h.hosts[key]
	if budget == nil {
		for k, v := range h.hosts {
			if time.Since(v.last) > time.Hour && len(v.active) == 0 {
				delete(h.hosts, k)
			}
		}
		budget = &hostBudget{rate: rate.NewLimiter(2, 1), active: make(chan struct{}, 2)}
		h.hosts[key] = budget
	}
	budget.last = time.Now()
	h.mu.Unlock()
	ctx := request.Context()
	select {
	case budget.active <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	release := func() { <-budget.active }
	if err := budget.rate.Wait(ctx); err != nil {
		release()
		return nil, err
	}
	return release, nil
}

type budgetBody struct {
	io.ReadCloser
	release func()
	once    sync.Once
}

func (b *budgetBody) Close() error {
	err := b.ReadCloser.Close()
	b.once.Do(b.release)
	return err
}

type bearerToken struct {
	value string
	until time.Time
}

func (h *monitorHTTP) token(key tagCacheKey) string {
	if key.scope.revision == "" {
		return ""
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	t := h.tokens[key]
	if time.Now().Before(t.until) {
		return t.value
	}
	delete(h.tokens, key)
	return ""
}
func (h *monitorHTTP) saveToken(key tagCacheKey, t bearerToken) {
	if key.scope.revision == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if !time.Now().Before(t.until) {
		delete(h.tokens, key)
		return
	}
	if len(h.tokens) >= maxCachedTags {
		for k := range h.tokens {
			delete(h.tokens, k)
			break
		}
	}
	h.tokens[key] = t
}

func MergeDisplayTags(previous, current []string) []string {
	recent, earliest := displayTags(append(previous, current...))
	if earliest != "" {
		recent = append(recent, earliest)
	}
	return recent
}
