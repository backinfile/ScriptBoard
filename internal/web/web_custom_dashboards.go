package web

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"scriptboard/internal/identity"
	"sort"
	"strconv"
	"strings"
	"time"

	"scriptboard/internal/customdashboard"
	"scriptboard/internal/registrymonitor"
	"scriptboard/internal/websitemonitor"
)

type customDashboardPageView struct {
	Locale                                      webLocale
	CSRFToken                                   string
	ImportError                                 string
	OneTimeKey                                  string
	Dashboards                                  []customdashboard.Dashboard
	Dashboard                                   customdashboard.Dashboard
	Cards                                       []customDashboardCardView
	WebsiteMonitors                             []websitemonitor.Monitor
	QuickRuns                                   []customDashboardQuickRunOption
	CanManage, PublicView, MonitorView, Reorder bool
	CanExecute                                  bool
	CanConfigureDockerEngine                    bool
	RegistryNotice                              string
}

type customDashboardQuickRunOption struct {
	ID, Name string
}

type customDashboardFlowNodeView struct {
	ID, Name, NeedsText string
	Kind, KindIcon      string
}

// flowNodeKind 与图标：run/script/uses 互斥；uses 按内置节点区分图标。
func flowNodeKind(runID, script, uses string) (kind, icon string) {
	switch {
	case runID != "":
		return "run", "zap"
	case strings.TrimSpace(script) != "":
		return "script", "code"
	}
	switch uses {
	case "git-sync":
		return "uses", "git-branch"
	case "copy-files":
		return "uses", "copy"
	case "write-file":
		return "uses", "file-plus-2"
	case "make-dir":
		return "uses", "folder-plus"
	case "remove-files":
		return "uses", "trash-2"
	case "http-request":
		return "uses", "globe-2"
	case "sleep":
		return "uses", "timer"
	}
	return "uses", "puzzle"
}

type customDashboardActionView struct {
	ID, Label, Kind, Style         string
	Confirm                        bool
	ConfirmText                    string
	Method, URL, VisitorCredential string
	PublicAllowed                  bool
	QuickRunID                     string
	IsQuickRun                     bool
}

type customDashboardCardView struct {
	customdashboard.Card
	ValueLabel, SecondaryLabel, HeadersText, Unit string
	StatusLabel, RetainedLabel, UnavailableLabel  string
	LastSuccessLabel                              string
	QuotaProgressLabel                            string
	QuotaProgress                                 float64
	DisplayIndex                                  int
	CanMoveUp, CanMoveDown, StringValue           bool
	Unavailable                                   bool
	Websites                                      []customDashboardWebsiteView
	SelectedMonitorIDs                            map[string]bool
	InsecureSource                                bool
	SourceAllowsPrivate, SourceSkipsTLSVerify     bool
	RegistryEndpoint, RegistryImagesText          string
	RegistryAuthMode, RegistryUsername            string
	RegistryFullScan                              bool
	RegistrySkipTLSVerify                         bool
	RegistryImageCount                            int
	RegistryImages                                []customDashboardRegistryImageView
	RegistryInsecureConfigured                    bool
	Actions                                       []customDashboardActionView
	ActionCount, PublicActionCount                int
	ActionsJSON                                   string
	FlowYAML                                      string
	FlowNodes                                     []customDashboardFlowNodeView
	FlowNodeCount                                 int
	FlowCustomCount                               int
	FlowConfirm                                   bool
}

type customDashboardRegistryImageView struct {
	Image, TimeLabel, TimeKindLabel, CompressedSizeLabel string
	Tags                                                 []customDashboardRegistryTagView
	EarliestTag                                          *customDashboardRegistryTagView
	Error, Stale                                         bool
}

type customDashboardRegistryTagView struct {
	Tag, TimeLabel, TimeKindLabel, CompressedSizeLabel string
	Selected                                           bool
}

type customDashboardWebsiteView struct {
	Name, State, StateLabel, AvailabilityLabel, LatencyLabel, SSLLabel, SSLTone, CheckedLabel string
	Availability                                                                              []websiteMonitorAvailabilityBucketView
}

func (a *App) legacyCustomDashboardPage(response http.ResponseWriter, request *http.Request) {
	target := "/config/dashboards"
	if request.URL.RawQuery != "" {
		target += "?" + request.URL.RawQuery
	}
	http.Redirect(response, request, target, http.StatusSeeOther)
}

func (a *App) customDashboardPage(response http.ResponseWriter, request *http.Request) {
	a.renderCustomDashboardPage(response, request, strings.TrimSpace(request.URL.Query().Get("dashboard")), "")
}

// renderCustomDashboardPage 渲染管理页；oneTimeKey 仅在可见性/Key 变更生成
// 新 Key 的本次响应中非空（一次性横幅，不经重定向以免进入 URL）。
func (a *App) renderCustomDashboardPage(response http.ResponseWriter, request *http.Request, dashboardID, oneTimeKey string) {
	current := request.Context().Value(sessionContextKey).(session)
	dashboards, err := a.customDashboards.ListDashboards(request.Context())
	if err != nil {
		http.Error(response, "无法读取自定义面板", http.StatusInternalServerError)
		return
	}
	for index := range dashboards {
		if complete, completeErr := a.customDashboards.GetDashboard(request.Context(), dashboards[index].ID); completeErr == nil {
			dashboards[index] = complete
		}
	}
	var dashboard customdashboard.Dashboard
	if dashboardID != "" {
		dashboard, err = a.customDashboards.GetDashboard(request.Context(), dashboardID)
	} else if len(dashboards) > 0 {
		dashboard, err = a.customDashboards.GetDashboard(request.Context(), dashboards[0].ID)
	}
	if err != nil && err != sql.ErrNoRows {
		http.Error(response, "无法读取自定义面板", http.StatusInternalServerError)
		return
	}
	view := a.newCustomDashboardPageView(request, dashboard, false)
	view.Dashboards = dashboards
	view.CSRFToken = current.csrfToken
	view.CanManage = identity.Allows(current.role, identity.PermissionManageOperations)
	view.CanExecute = identity.Allows(current.role, identity.PermissionExecute)
	view.OneTimeKey = oneTimeKey
	view.CanConfigureDockerEngine = identity.Allows(current.role, identity.PermissionConfigureDockerEngine)
	view.RegistryNotice = request.URL.Query().Get("registry_notice")
	view.Reorder = view.CanManage && request.URL.Query().Get("reorder") == "1"
	view.ImportError = customDashboardImportError(request.URL.Query().Get("import_error"))
	if view.CanManage {
		view.QuickRuns = a.customDashboardQuickRunOptions(request)
	}
	for index := range view.Cards {
		view.Cards[index].DisplayIndex = index + 1
		view.Cards[index].CanMoveUp = index > 0
		view.Cards[index].CanMoveDown = index < len(view.Cards)-1
	}
	response.Header().Set("Cache-Control", "no-store")
	response.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = customDashboardTemplate.Execute(response, view)
}

// customDashboardQuickRunOptions 为卡片操作编辑器提供快捷执行项下拉。
func (a *App) customDashboardQuickRunOptions(request *http.Request) []customDashboardQuickRunOption {
	rows, err := a.db.QueryContext(request.Context(), `SELECT id,name FROM quick_runs ORDER BY sort_order, created_at`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var options []customDashboardQuickRunOption
	for rows.Next() {
		var option customDashboardQuickRunOption
		if rows.Scan(&option.ID, &option.Name) == nil {
			options = append(options, option)
		}
	}
	return options
}

func (a *App) publicCustomDashboard(response http.ResponseWriter, request *http.Request) {
	dashboard, err := a.customDashboards.GetPublicDashboard(request.Context(), request.PathValue("slug"))
	if err != nil {
		http.NotFound(response, request)
		return
	}
	view := a.newCustomDashboardPageView(request, dashboard, true)
	view.PublicView = true
	response.Header().Set("Cache-Control", "public, max-age=15")
	response.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = customDashboardTemplate.Execute(response, view)
}

func (a *App) customDashboardMonitorPage(response http.ResponseWriter, request *http.Request) {
	dashboard, err := a.customDashboards.GetDashboard(request.Context(), request.PathValue("id"))
	if err != nil {
		if err == sql.ErrNoRows {
			http.NotFound(response, request)
			return
		}
		http.Error(response, "无法读取自定义面板", http.StatusInternalServerError)
		return
	}
	view := a.newCustomDashboardPageView(request, dashboard, false)
	view.MonitorView = true
	current := request.Context().Value(sessionContextKey).(session)
	view.CSRFToken = current.csrfToken
	view.CanExecute = identity.Allows(current.role, identity.PermissionExecute)
	response.Header().Set("Cache-Control", "no-store")
	response.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = customDashboardTemplate.Execute(response, view)
}

func (a *App) newCustomDashboardPageView(request *http.Request, dashboard customdashboard.Dashboard, public bool) customDashboardPageView {
	locale := resolveWebLocale(request)
	view := customDashboardPageView{Locale: locale, Dashboard: dashboard, PublicView: public}
	if monitors, err := a.websiteMonitor.List(request.Context(), websitemonitor.Filter{}); err == nil {
		view.WebsiteMonitors = monitors
	}
	for _, card := range dashboard.Cards {
		item := customDashboardCardView{Card: card, SelectedMonitorIDs: map[string]bool{}}
		item.LastSuccessLabel = dashboardLastSuccessLabel(locale, card.LastSuccessAt)
		for _, action := range customdashboard.CardActions(card.Config) {
			item.Actions = append(item.Actions, customDashboardActionView{
				ID: action.ID, Label: action.Label, Kind: action.Kind, Style: action.Style,
				Confirm: action.Confirm, ConfirmText: action.ConfirmText,
				Method: action.Method, URL: action.URL, VisitorCredential: action.VisitorCredential,
				PublicAllowed: action.PublicAllowed, QuickRunID: action.QuickRunID,
				IsQuickRun: action.Kind == string(customdashboard.ActionQuickRun),
			})
			item.ActionCount++
			if action.PublicAllowed {
				item.PublicActionCount++
			}
		}
		if encoded, err := json.Marshal(customdashboard.CardActions(card.Config)); err == nil && item.ActionCount > 0 {
			item.ActionsJSON = string(encoded)
		}
		if card.Type == customdashboard.CardFlow {
			if definition, ok := customdashboard.FlowDefinitionOf(card); ok {
				for _, node := range definition.Nodes {
					kind, icon := flowNodeKind(node.RunID, node.Script, node.Uses)
					item.FlowNodes = append(item.FlowNodes, customDashboardFlowNodeView{ID: node.ID, Name: node.Name, NeedsText: strings.Join(node.Needs, ", "), Kind: kind, KindIcon: icon})
					item.FlowConfirm = item.FlowConfirm || node.Confirm
					if kind != "run" {
						item.FlowCustomCount++
					}
				}
				item.FlowNodeCount = len(definition.Nodes)
			}
			if !public {
				if yamlText, err := customdashboard.FlowYAML(card); err == nil {
					item.FlowYAML = yamlText
				}
			}
		}
		var cardConfig struct {
			customdashboard.DataSourceConfig
			MonitorIDs []string `json:"monitorIds"`
		}
		_ = json.Unmarshal(card.Config, &cardConfig)
		var registryConfig registrymonitor.Config
		if card.Type == customdashboard.CardRegistry {
			_ = json.Unmarshal(card.Config, &registryConfig)
			item.RegistryEndpoint = registryConfig.Endpoint
			item.RegistryImagesText = strings.Join(registryConfig.Images, "\n")
			item.RegistryFullScan = registryConfig.FullScan
			item.RegistrySkipTLSVerify = registryConfig.SkipTLSVerify
			item.RegistryImageCount = len(registryConfig.Images)
			if p := card.Snapshot.RegistryProgress; p != nil {
				if p.Total == 0 {
					if locale == localeEnglishUS {
						item.LastSuccessLabel = "Scanning catalog"
					} else {
						item.LastSuccessLabel = "正在读取仓库目录"
					}
				} else if locale == localeEnglishUS {
					item.LastSuccessLabel = fmt.Sprintf("Checked %d/%d", p.Checked, p.Total)
				} else {
					item.LastSuccessLabel = fmt.Sprintf("已检查 %d/%d", p.Checked, p.Total)
				}
			}
			item.RegistryAuthMode = registryConfig.AuthMode
			item.RegistryUsername = registryConfig.Username
			item.InsecureSource = strings.HasPrefix(strings.ToLower(registryConfig.Endpoint), "http://")
			if item.InsecureSource && !public && a.registryConnections != nil {
				item.RegistryInsecureConfigured, _ = a.registryConnections.InsecureConfigured(request.Context(), registryConfig.Endpoint)
			}
			for _, image := range card.Snapshot.Images {
				imageView := customDashboardRegistryImageView{Image: image.Image, Error: image.Error != "", Stale: image.Stale}
				for index, tag := range image.Tags {
					tagView := customDashboardRegistryTag(tag)
					tagView.Selected = index == 0
					imageView.Tags = append(imageView.Tags, tagView)
				}
				if image.EarliestTag != nil {
					earliest := customDashboardRegistryTag(*image.EarliestTag)
					imageView.EarliestTag = &earliest
				}
				// 兼容升级前只保存单个 tag 的 Registry 快照。
				if len(imageView.Tags) == 0 && image.Tag != "" {
					imageView.Tags = []customDashboardRegistryTagView{{
						Tag: image.Tag, TimeLabel: registryTimeLabel(image.PushedAt, image.PushTimeAvailable),
						TimeKindLabel:       registryTimeKindLabel(image.TimeSource, image.PushTimeAvailable),
						CompressedSizeLabel: registryCompressedSizeLabel(image.CompressedSizeMinBytes, image.CompressedSizeMaxBytes, image.CompressedSizeAvailable), Selected: true,
					}}
				}
				if len(imageView.Tags) == 0 {
					imageView.Tags = []customDashboardRegistryTagView{{Tag: "—", TimeKindLabel: "更新时间", TimeLabel: "仓库未提供", Selected: true}}
				}
				imageView.TimeLabel = imageView.Tags[0].TimeLabel
				imageView.TimeKindLabel = imageView.Tags[0].TimeKindLabel
				imageView.CompressedSizeLabel = imageView.Tags[0].CompressedSizeLabel
				item.RegistryImages = append(item.RegistryImages, imageView)
			}
		}
		item.Unit = strings.TrimSpace(cardConfig.Unit)
		item.SourceAllowsPrivate = cardConfig.AllowPrivate
		item.SourceSkipsTLSVerify = cardConfig.SkipTLSVerify
		headerNames := make([]string, 0, len(card.Headers))
		for name := range card.Headers {
			headerNames = append(headerNames, name)
		}
		sort.Strings(headerNames)
		var headerLines []string
		for _, name := range headerNames {
			headerLines = append(headerLines, name+": "+card.Headers[name])
		}
		item.HeadersText = strings.Join(headerLines, "\n")
		if card.Type != customdashboard.CardRegistry {
			item.InsecureSource = strings.HasPrefix(strings.ToLower(card.SourceURL), "http://")
		}
		item.ValueLabel = formatDashboardValue(card.Snapshot.Value)
		item.SecondaryLabel = formatDashboardValue(card.Snapshot.Secondary)
		if _, ok := card.Snapshot.Value.(string); ok && card.Type == customdashboard.CardNumber {
			item.StringValue = true
		}
		if card.Type == customdashboard.CardNumber || card.Type == customdashboard.CardPercentage {
			item.SecondaryLabel = ""
		}
		item.QuotaProgress = card.Snapshot.Number
		if card.Type == customdashboard.CardQuota {
			used, usedOK := dashboardNumericValue(card.Snapshot.Value)
			remaining, remainingOK := dashboardNumericValue(card.Snapshot.Secondary)
			if usedOK && remainingOK && used+remaining > 0 {
				item.QuotaProgress = used / (used + remaining) * 100
			} else {
				item.QuotaProgress = 0
			}
		}
		if item.QuotaProgress < 0 {
			item.QuotaProgress = 0
		}
		if item.QuotaProgress > 100 {
			item.QuotaProgress = 100
		}
		item.QuotaProgressLabel = formatDashboardValue(item.QuotaProgress)
		if card.LastError != "" {
			item.StatusLabel = "错误"
			if card.LastSuccessAt.IsZero() {
				item.Unavailable = true
				item.UnavailableLabel = "暂时无法获取数据"
			} else {
				item.RetainedLabel = "沿用 " + card.LastSuccessAt.Local().Format("15:04") + " 的数据"
			}
			if locale == localeEnglishUS {
				item.StatusLabel = "Error"
				item.UnavailableLabel = "Data is temporarily unavailable"
				if !card.LastSuccessAt.IsZero() {
					item.RetainedLabel = "Using data from " + card.LastSuccessAt.Local().Format("15:04")
				}
			}
		}
		if card.Type == customdashboard.CardWebsite {
			for _, id := range cardConfig.MonitorIDs {
				item.SelectedMonitorIDs[id] = true
			}
			item.Websites, card.LastSuccessAt = a.customDashboardWebsiteCards(request, card)
			item.LastSuccessLabel = dashboardLastSuccessLabel(locale, card.LastSuccessAt)
		}
		view.Cards = append(view.Cards, item)
	}
	return view
}

func customDashboardRegistryTag(tag registrymonitor.TagResult) customDashboardRegistryTagView {
	return customDashboardRegistryTagView{
		Tag: tag.Tag, TimeLabel: registryTimeLabel(tag.PushedAt, tag.PushTimeAvailable),
		TimeKindLabel:       registryTimeKindLabel(tag.TimeSource, tag.PushTimeAvailable),
		CompressedSizeLabel: registryCompressedSizeLabel(tag.CompressedSizeMinBytes, tag.CompressedSizeMaxBytes, tag.CompressedSizeAvailable),
	}
}

func registryTimeLabel(value time.Time, available bool) string {
	if available && !value.IsZero() {
		return value.Local().Format("2006-01-02 15:04")
	}
	return "仓库未提供"
}

func registryTimeKindLabel(source string, available bool) string {
	if !available {
		return "更新时间"
	}
	if source == registrymonitor.ImageTimeCreated {
		return "构建时间"
	}
	return "上传时间"
}

func registryCompressedSizeLabel(minBytes, maxBytes int64, available bool) string {
	if !available {
		return ""
	}
	label := humanBytes(minBytes)
	if maxBytes != minBytes {
		label += "–" + humanBytes(maxBytes)
	}
	return label
}

func dashboardLastSuccessLabel(locale webLocale, refreshedAt time.Time) string {
	if refreshedAt.IsZero() {
		if locale == localeEnglishUS {
			return "Not refreshed yet"
		}
		return "尚未成功刷新"
	}
	if locale == localeEnglishUS {
		return "Refreshed " + refreshedAt.Local().Format("Jan 02 15:04")
	}
	return "刷新于 " + refreshedAt.Local().Format("01-02 15:04")
}

func (a *App) customDashboardWebsiteCards(request *http.Request, card customdashboard.Card) ([]customDashboardWebsiteView, time.Time) {
	var config struct {
		MonitorIDs []string `json:"monitorIds"`
	}
	_ = json.Unmarshal(card.Config, &config)
	result := make([]customDashboardWebsiteView, 0, len(config.MonitorIDs))
	var lastSuccessAt time.Time
	locale := resolveWebLocale(request)
	for _, id := range config.MonitorIDs {
		monitor, err := a.websiteMonitor.Get(request.Context(), id)
		if err != nil || monitor.DeletedAt != nil {
			continue
		}
		monitorView := a.newWebsiteMonitorPageView(request.Context(), monitor, locale)
		item := customDashboardWebsiteView{Name: monitor.Config.Name, State: string(monitor.State), StateLabel: monitorView.StateLabel, LatencyLabel: monitorView.LatencyLabel, AvailabilityLabel: "—", SSLLabel: "无 TLS 证书", SSLTone: "neutral", CheckedLabel: "尚未检查", Availability: monitorView.Availability}
		if !monitor.Latest.CheckedAt.IsZero() {
			if monitor.Latest.CheckedAt.After(lastSuccessAt) {
				lastSuccessAt = monitor.Latest.CheckedAt
			}
			item.LatencyLabel = fmt.Sprintf("%d ms", monitor.Latest.Latency.Milliseconds())
			item.CheckedLabel = monitor.Latest.CheckedAt.Local().Format("01-02 15:04")
		}
		if snapshot, detailErr := a.websiteMonitor.DetailSnapshot(request.Context(), id); detailErr == nil {
			item.AvailabilityLabel = fmt.Sprintf("%.2f%%", snapshot.AvailabilityPercent)
		}
		if !monitor.Latest.Certificate.NotAfter.IsZero() {
			days := monitor.Latest.Certificate.DaysRemaining
			item.SSLLabel = fmt.Sprintf("SSL %d 天", days)
			item.SSLTone = "success"
			if days <= 14 {
				item.SSLTone = "warning"
			}
			if days <= 0 {
				item.SSLTone = "danger"
			}
		}
		result = append(result, item)
	}
	return result, lastSuccessAt
}

func (a *App) createCustomDashboard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	dashboard, err := a.customDashboards.CreateDashboard(request.Context(), customdashboard.DashboardInput{Name: request.FormValue("name"), Note: request.FormValue("note"), Slug: request.FormValue("slug"), Public: false, ShowAsTab: request.FormValue("show_as_tab") == "1"})
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	a.recordAuditForRequest(request, "create_custom_dashboard", dashboard.ID, "succeeded")
	http.Redirect(response, request, "/config/dashboards?dashboard="+dashboard.ID, http.StatusSeeOther)
}
func (a *App) updateCustomDashboard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	current, err := a.customDashboards.GetDashboard(request.Context(), id)
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	_ = request.ParseForm()
	public := current.Public
	if _, provided := request.Form["public"]; provided {
		public = request.FormValue("public") == "1"
	}
	showAsTab := current.ShowAsTab
	if _, provided := request.Form["show_as_tab"]; provided {
		showAsTab = request.FormValue("show_as_tab") == "1"
	}
	_, err = a.customDashboards.UpdateDashboard(request.Context(), id, customdashboard.DashboardInput{Name: request.FormValue("name"), Note: request.FormValue("note"), Slug: request.FormValue("slug"), Public: public, ShowAsTab: showAsTab})
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	a.recordAuditForRequest(request, "update_custom_dashboard", id, "succeeded")
	http.Redirect(response, request, "/config/dashboards?dashboard="+id, http.StatusSeeOther)
}
func (a *App) deleteCustomDashboard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) || request.FormValue("confirm") != "yes" {
		http.Error(response, "请确认删除面板", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	if err := a.customDashboards.DeleteDashboard(request.Context(), id); err != nil {
		http.Error(response, err.Error(), http.StatusConflict)
		return
	}
	a.recordAuditForRequest(request, "delete_custom_dashboard", id, "succeeded")
	http.Redirect(response, request, "/config/dashboards", http.StatusSeeOther)
}

func (a *App) refreshCustomDashboard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	result := "succeeded"
	if err := a.customDashboards.RefreshDashboard(request.Context(), id); err != nil {
		result = "failed"
	}
	a.recordAuditForRequest(request, "refresh_custom_dashboard", id, result)
	http.Redirect(response, request, "/config/dashboards?dashboard="+url.QueryEscape(id)+"&refreshed=1", http.StatusSeeOther)
}

func (a *App) createCustomDashboardCard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	input, err := customDashboardCardInput(request, false)
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	if input.Type == customdashboard.CardKeyValue {
		http.Error(response, "不支持的卡片类型", http.StatusUnprocessableEntity)
		return
	}
	if err := a.applyDashboardFlowYAML(request, &input); err != nil {
		writeDashboardFlowValidation(response, request, err)
		return
	}
	if err := a.enforceFlowExecutionPermission(request, input); err != nil {
		http.Error(response, err.Error(), http.StatusForbidden)
		return
	}
	card, err := a.customDashboards.CreateCard(request.Context(), id, input)
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	if card.Type != customdashboard.CardWebsite {
		_, _ = a.customDashboards.RefreshCard(request.Context(), card.ID)
	}
	a.recordAuditForRequest(request, "create_custom_dashboard_card", card.ID, "succeeded")
	http.Redirect(response, request, "/config/dashboards?dashboard="+id, http.StatusSeeOther)
}
func (a *App) deleteCustomDashboardCard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) || request.FormValue("confirm") != "yes" {
		http.Error(response, "请确认删除卡片", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	dashboardID := request.FormValue("dashboard_id")
	if err := a.customDashboards.DeleteCard(request.Context(), id); err != nil {
		http.Error(response, err.Error(), http.StatusConflict)
		return
	}
	a.recordAuditForRequest(request, "delete_custom_dashboard_card", id, "succeeded")
	http.Redirect(response, request, "/config/dashboards?dashboard="+dashboardID, http.StatusSeeOther)
}
func (a *App) refreshCustomDashboardCard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	dashboardID := request.FormValue("dashboard_id")
	if _, err := a.customDashboards.RefreshCard(request.Context(), id); err != nil {
		a.recordAuditForRequest(request, "refresh_custom_dashboard_card", id, "failed")
	}
	http.Redirect(response, request, "/config/dashboards?dashboard="+dashboardID, http.StatusSeeOther)
}

func (a *App) registerCustomDashboardInsecureRegistry(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	card, err := a.customDashboards.GetCard(request.Context(), request.PathValue("id"))
	if err != nil {
		http.NotFound(response, request)
		return
	}
	if card.Type != customdashboard.CardRegistry {
		http.Error(response, "只有镜像版本卡片可以注册 HTTP Registry", http.StatusUnprocessableEntity)
		return
	}
	var config registrymonitor.Config
	if json.Unmarshal(card.Config, &config) != nil || !strings.HasPrefix(strings.ToLower(strings.TrimSpace(config.Endpoint)), "http://") {
		http.Error(response, "只有 HTTP Registry 可以加入 insecure-registries", http.StatusUnprocessableEntity)
		return
	}
	changed, err := a.registryConnections.RegisterInsecure(request.Context(), config.Endpoint)
	if err != nil {
		a.recordAuditForRequest(request, "register_insecure_registry", card.ID, "failed")
		http.Error(response, "无法更新 Docker Engine 配置："+err.Error(), http.StatusConflict)
		return
	}
	a.recordAuditForRequest(request, "register_insecure_registry", card.ID, "succeeded")
	notice := "already_registered"
	if changed {
		notice = "registered"
	}
	values := url.Values{"dashboard": {card.DashboardID}, "registry_notice": {notice}}
	http.Redirect(response, request, "/config/dashboards?"+values.Encode(), http.StatusSeeOther)
}

// testCustomDashboardCard intentionally does not write card, schedule, audit or log data.
// Its response lives only for this request and contains already-redacted request metadata.
func (a *App) testCustomDashboardCard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	existingID := strings.TrimSpace(request.PathValue("id"))
	input, err := customDashboardCardInput(request, existingID != "")
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	if input.Type == customdashboard.CardWebsite {
		http.Error(response, "网站状态卡片使用已有监控结果，无需测试请求", http.StatusUnprocessableEntity)
		return
	}
	if input.Type == customdashboard.CardFlow {
		http.Error(response, "流程卡片在监控页运行，无需测试请求", http.StatusUnprocessableEntity)
		return
	}
	result, err := a.customDashboards.TestCard(request.Context(), input, existingID)
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	response.Header().Set("Cache-Control", "no-store")
	response.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(response).Encode(result)
}

func (a *App) moveCustomDashboardCard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	direction := 0
	switch request.FormValue("direction") {
	case "up":
		direction = -1
	case "down":
		direction = 1
	}
	dashboardID, err := a.customDashboards.MoveCard(request.Context(), request.PathValue("id"), direction)
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	a.recordAuditForRequest(request, "move_custom_dashboard_card", request.PathValue("id"), "succeeded")
	http.Redirect(response, request, "/config/dashboards?dashboard="+dashboardID+"&reorder=1", http.StatusSeeOther)
}

func (a *App) updateCustomDashboardCard(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "页面已过期，请重试", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	input, err := customDashboardCardInput(request, true)
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	if err := a.applyDashboardFlowYAML(request, &input); err != nil {
		writeDashboardFlowValidation(response, request, err)
		return
	}
	if err := a.enforceFlowExecutionPermission(request, input); err != nil {
		http.Error(response, err.Error(), http.StatusForbidden)
		return
	}
	card, err := a.customDashboards.UpdateCard(request.Context(), id, input)
	if err != nil {
		http.Error(response, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	if card.Type != customdashboard.CardWebsite {
		_, _ = a.customDashboards.RefreshCard(request.Context(), card.ID)
	}
	a.recordAuditForRequest(request, "update_custom_dashboard_card", id, "succeeded")
	http.Redirect(response, request, "/config/dashboards?dashboard="+card.DashboardID, http.StatusSeeOther)
}

// applyDashboardFlowYAML 把卡片抽屉提交的流程 YAML 解析为规范化 config；
// 校验问题（FlowConfigError）逐条拼进错误信息，由调用方返回 422。
func (a *App) applyDashboardFlowYAML(request *http.Request, input *customdashboard.CardInput) error {
	if input.Type != customdashboard.CardFlow {
		return nil
	}
	config, err := a.customDashboards.NormalizeFlowYAML(request.Context(), request.FormValue("flow_yaml"))
	if err != nil {
		return err
	}
	// Replace only the flow definition so saving YAML retains sibling action buttons.
	var fields, normalized map[string]json.RawMessage
	if err := json.Unmarshal(input.Config, &fields); err != nil {
		return err
	}
	if err := json.Unmarshal(config, &normalized); err != nil {
		return err
	}
	if fields == nil {
		fields = map[string]json.RawMessage{}
	}
	fields["flow"] = normalized["flow"]
	input.Config, err = json.Marshal(fields)
	return err
}

// enforceFlowExecutionPermission 要求含 script/uses 节点的流程卡片由具备
// 执行管理权限的操作者保存或导入；纯 run 节点卡片维持原权限不变。
func (a *App) enforceFlowExecutionPermission(request *http.Request, input customdashboard.CardInput) error {
	if input.Type != customdashboard.CardFlow || !customdashboard.FlowNeedsManageExecution(input.Config) {
		return nil
	}
	current := request.Context().Value(sessionContextKey).(session)
	if identity.Allows(current.role, identity.PermissionManageExecution) {
		return nil
	}
	return errors.New("包含自定义脚本或内置节点的流程需要执行管理权限")
}

func customDashboardCardInput(request *http.Request, preserveRegistryPassword bool) (customdashboard.CardInput, error) {
	_ = request.ParseForm()
	refresh, _ := strconv.Atoi(request.FormValue("refresh_seconds"))
	preservePassword := false
	headers := map[string]string{}
	for _, line := range strings.Split(request.FormValue("headers"), "\n") {
		name, value, ok := strings.Cut(line, ":")
		if ok && strings.TrimSpace(name) != "" {
			headers[strings.TrimSpace(name)] = strings.TrimSpace(value)
		}
	}
	cardType := customdashboard.CardType(request.FormValue("type"))
	config := json.RawMessage(`{}`)
	if cardType == customdashboard.CardWebsite {
		encoded, err := json.Marshal(map[string]any{"monitorIds": request.Form["monitor_id"]})
		if err != nil {
			return customdashboard.CardInput{}, err
		}
		config = encoded
	} else if cardType == customdashboard.CardRegistry {
		authMode := request.FormValue("registry_auth_mode")
		password := request.FormValue("registry_password")
		if authMode == "basic" && strings.TrimSpace(request.FormValue("registry_username")) == "" {
			return customdashboard.CardInput{}, errors.New("用户名不能为空")
		}
		if authMode == "basic" && !preserveRegistryPassword && password == "" {
			return customdashboard.CardInput{}, errors.New("密码或访问令牌不能为空")
		}
		// 匿名 Registry 没有可保留的凭据；只有已有的 basic 卡片才能复用空密码。
		preservePassword = authMode == "basic" && preserveRegistryPassword && password == ""
		images := strings.FieldsFunc(request.FormValue("registry_images"), func(character rune) bool { return character == '\n' || character == '\r' || character == ',' })
		encoded, err := json.Marshal(registrymonitor.Config{
			Endpoint: request.FormValue("registry_endpoint"), Images: images,
			FullScan: request.FormValue("registry_full_scan") == "1", SkipTLSVerify: request.FormValue("registry_skip_tls_verify") == "1",
			AuthMode: authMode, Username: request.FormValue("registry_username"),
		})
		if err != nil {
			return customdashboard.CardInput{}, err
		}
		config = encoded
	} else if cardType != customdashboard.CardFlow {
		sourceConfig := customdashboard.DataSourceConfig{
			AllowPrivate:  request.FormValue("source_allow_private") == "1",
			SkipTLSVerify: request.FormValue("source_skip_tls_verify") == "1",
		}
		if cardType == customdashboard.CardNumber || cardType == customdashboard.CardQuota {
			unitRunes := []rune(strings.TrimSpace(request.FormValue("unit")))
			if len(unitRunes) > 16 {
				unitRunes = unitRunes[:16]
			}
			sourceConfig.Unit = string(unitRunes)
		}
		encoded, err := json.Marshal(sourceConfig)
		if err != nil {
			return customdashboard.CardInput{}, err
		}
		config = encoded
	}
	// 操作按钮随卡片表单以 JSON 提交；仅在表单包含该字段时合并，
	// 避免未含操作段的请求清掉既有配置。合法性由 Manager 校验。
	if rawActions, provided := request.Form["actions_json"]; provided {
		var object map[string]json.RawMessage
		if err := json.Unmarshal(config, &object); err != nil {
			return customdashboard.CardInput{}, errors.New("卡片配置无效")
		}
		trimmed := strings.TrimSpace(rawActions[0])
		if trimmed == "" || trimmed == "[]" || trimmed == "null" {
			delete(object, "actions")
		} else {
			var actions []json.RawMessage
			if err := json.Unmarshal([]byte(trimmed), &actions); err != nil {
				return customdashboard.CardInput{}, errors.New("操作按钮配置无效")
			}
			encoded, err := json.Marshal(actions)
			if err != nil {
				return customdashboard.CardInput{}, err
			}
			object["actions"] = encoded
		}
		encoded, err := json.Marshal(object)
		if err != nil {
			return customdashboard.CardInput{}, err
		}
		config = encoded
	}
	return customdashboard.CardInput{Name: request.FormValue("name"), Note: request.FormValue("note"), Type: cardType, SourceURL: request.FormValue("source_url"), Headers: headers, ValuePath: request.FormValue("value_path"), SecondaryPath: request.FormValue("secondary_path"), Config: config, RefreshSeconds: refresh, RegistryPassword: request.FormValue("registry_password"), PreserveRegistryPassword: preservePassword}, nil
}

func formatDashboardValue(value any) string {
	if value == nil {
		return "—"
	}
	switch v := value.(type) {
	case float64:
		rounded := math.Round(v*100) / 100
		if rounded == 0 {
			return "0"
		}
		return strconv.FormatFloat(rounded, 'f', -1, 64)
	case string:
		return v
	default:
		encoded, _ := json.Marshal(v)
		return string(encoded)
	}
}

func dashboardNumericValue(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		return typed, true
	case float32:
		return float64(typed), true
	case int:
		return float64(typed), true
	case int64:
		return float64(typed), true
	case json.Number:
		number, err := typed.Float64()
		return number, err == nil
	case string:
		number, err := strconv.ParseFloat(strings.TrimSpace(typed), 64)
		return number, err == nil
	default:
		return 0, false
	}
}

// Field errors preserve the open YAML editor instead of displaying an HTTP failure dialog.
func writeDashboardFlowValidation(w http.ResponseWriter, r *http.Request, err error) {
	if !strings.Contains(r.Header.Get("Accept"), "application/json") {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	line := 0
	if match := regexp.MustCompile("line ([0-9]+)").FindStringSubmatch(err.Error()); len(match) > 1 {
		line, _ = strconv.Atoi(match[1])
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusUnprocessableEntity)
	_ = json.NewEncoder(w).Encode(map[string]any{"field": "flow_yaml", "message": dashboardFlowValidationMessage(resolveWebLocale(r), err.Error()), "line": line})
}
