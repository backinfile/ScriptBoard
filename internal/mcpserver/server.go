// Package mcpserver adapts ScriptBoard's application capabilities to the MCP
// protocol. It contains no session, OAuth, persistence, or Broker logic.
package mcpserver

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"scriptboard/internal/mcpaccess"
)

type Backend interface {
	HostStatus(context.Context) (any, error)
	ListQuickRuns(context.Context, string, int) (QuickRunPage, error)
	ListRuns(context.Context, RunListInput) (Page[RunSummary], error)
	ListSchedules(context.Context, PageInput) (Page[ScheduleSummary], error)
	ListWebsiteStatuses(context.Context, WebsiteListInput) (Page[WebsiteStatus], error)
	GetRun(context.Context, string) (any, error)
	GetRunLogs(context.Context, string, string, int) (RunLogPage, error)
	StartQuickRun(context.Context, mcpaccess.Principal, StartQuickRunInput) (any, error)
	StopRun(context.Context, mcpaccess.Principal, StopRunInput) (any, error)
}

type QuickRun struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Group          string `json:"group,omitempty"`
	Version        int64  `json:"version"`
	TimeoutSeconds int    `json:"timeout_seconds"`
	Running        bool   `json:"running"`
}
type QuickRunPage struct {
	Items      []QuickRun `json:"items"`
	NextCursor string     `json:"next_cursor,omitempty"`
}
type RunLogEvent struct {
	Cursor string    `json:"cursor"`
	Time   time.Time `json:"time"`
	Source string    `json:"source"`
	Text   string    `json:"text"`
}
type RunLogPage struct {
	Events     []RunLogEvent `json:"events"`
	NextCursor string        `json:"next_cursor,omitempty"`
	Truncated  bool          `json:"truncated"`
}
type PageInput struct {
	Cursor string `json:"cursor,omitempty" jsonschema:"Pass the next_cursor from the previous page with the same filters"`
	Limit  int    `json:"limit,omitempty" jsonschema:"Maximum number of items to return"`
}
type Page[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"next_cursor,omitempty"`
}
type RunListInput struct {
	PageInput
	Status   string `json:"status,omitempty" jsonschema:"Exact Run status, for example failed or running"`
	SourceID string `json:"source_id,omitempty" jsonschema:"Quick Run or schedule ID"`
}
type RunSummary struct {
	RunID      string    `json:"run_id"`
	Status     string    `json:"status"`
	SourceType string    `json:"source_type"`
	SourceID   string    `json:"source_id,omitempty"`
	SourceName string    `json:"source_name,omitempty"`
	CreatedAt  time.Time `json:"created_at"`
}
type ScheduleSummary struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Enabled    bool       `json:"enabled"`
	Expression string     `json:"expression"`
	NextFireAt *time.Time `json:"next_fire_at,omitempty"`
}
type WebsiteListInput struct {
	PageInput
	State string `json:"state,omitempty" jsonschema:"Optional state: pending, up, verifying, down or paused"`
}
type WebsiteStatus struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	State         string     `json:"state"`
	StatusCode    int        `json:"status_code,omitempty"`
	LatencyMS     int64      `json:"latency_ms"`
	LastCheckedAt *time.Time `json:"last_checked_at,omitempty"`
}
type RunInput struct {
	RunID string `json:"run_id" jsonschema:"Run identifier"`
}
type RunLogsInput struct {
	RunID  string `json:"run_id"`
	Cursor string `json:"cursor,omitempty" jsonschema:"Pass the next_cursor from the previous page with the same filters"`
	Limit  int    `json:"limit,omitempty" jsonschema:"Maximum number of items to return"`
}
type StartQuickRunInput struct {
	QuickRunID     string `json:"quick_run_id"`
	RequestID      string `json:"request_id"`
	ConfirmOverlap bool   `json:"confirm_overlap,omitempty"`
}
type StopRunInput struct {
	RunID     string `json:"run_id"`
	RequestID string `json:"request_id"`
}
type EmptyInput struct{}

type Handler struct {
	access   *mcpaccess.Store
	backend  Backend
	boundary *mcpaccess.HTTPBoundary
	protocol http.Handler
	limiter  *mcpaccess.Limiter
}
type principalKey struct{}

func New(access *mcpaccess.Store, backend Backend, boundary *mcpaccess.HTTPBoundary) *Handler {
	h := &Handler{access: access, backend: backend, boundary: boundary, limiter: mcpaccess.NewLimiter(120, 8)}
	h.protocol = mcp.NewStreamableHTTPHandler(h.serverForRequest, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true, MaxRequestBodyBytes: 1 << 20, PropagateRequestCancellation: true, DisableLocalhostProtection: true})
	return h
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	release, ok := h.limiter.Acquire(mcpaccess.SourceKey(r.RemoteAddr))
	if !ok {
		w.Header().Set("Retry-After", "60")
		http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
		return
	}
	defer release()
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	scheme, token, _ := strings.Cut(auth, " ")
	if !strings.EqualFold(scheme, "Bearer") {
		h.boundary.RequireOAuth(w, r)
		return
	}
	credential := mcpaccess.Credential{Token: strings.TrimSpace(token), Resource: h.boundary.ResourceURL(r)}
	p, err := h.access.Authenticate(r.Context(), credential.Token, credential.Resource)
	if err != nil {
		h.boundary.RequireOAuth(w, r)
		return
	}
	principalRelease, ok := h.limiter.Acquire(p.UserID + "\x00" + p.ClientID)
	if !ok {
		w.Header().Set("Retry-After", "60")
		http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
		return
	}
	defer principalRelease()
	ctx := mcpaccess.WithCredential(context.WithValue(r.Context(), principalKey{}, p), credential)
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	h.protocol.ServeHTTP(w, r.WithContext(ctx))
}

func boolPointer(value bool) *bool { return &value }
func (h *Handler) serverForRequest(r *http.Request) *mcp.Server {
	p, ok := r.Context().Value(principalKey{}).(mcpaccess.Principal)
	if !ok {
		return nil
	}
	s := mcp.NewServer(&mcp.Implementation{Name: "scriptboard", Version: "1"}, &mcp.ServerOptions{Instructions: "Use list_runs to find a run_id for get_run or get_run_logs. List schedules and website statuses to inspect monitoring. Start only published Quick Runs."})
	readonly := mcp.ToolAnnotations{ReadOnlyHint: true, DestructiveHint: boolPointer(false), OpenWorldHint: boolPointer(false)}
	mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.get_host_status", Description: "Return a bounded snapshot of ScriptBoard host status.", Annotations: &readonly}, func(ctx context.Context, _ *mcp.CallToolRequest, _ EmptyInput) (*mcp.CallToolResult, any, error) {
		out, err := h.backend.HostStatus(ctx)
		return nil, out, err
	})
	mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.list_quick_runs", Description: "List currently valid published Quick Runs without scripts or variables.", Annotations: &readonly}, func(ctx context.Context, _ *mcp.CallToolRequest, in PageInput) (*mcp.CallToolResult, QuickRunPage, error) {
		out, err := h.backend.ListQuickRuns(ctx, in.Cursor, boundedLimit(in.Limit, 100))
		return nil, out, err
	})
	mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.list_runs", Description: "Find recent runs, newest first. Filter by status or source_id. Use run_id for details and logs.", Annotations: &readonly}, func(ctx context.Context, _ *mcp.CallToolRequest, in RunListInput) (*mcp.CallToolResult, Page[RunSummary], error) {
		in.Limit = boundedLimit(in.Limit, 100)
		page, err := h.backend.ListRuns(ctx, in)
		return nil, page, err
	})
	mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.list_schedules", Description: "List active and disabled schedules, their cron expressions and next firing times.", Annotations: &readonly}, func(ctx context.Context, _ *mcp.CallToolRequest, in PageInput) (*mcp.CallToolResult, Page[ScheduleSummary], error) {
		in.Limit = boundedLimit(in.Limit, 100)
		page, err := h.backend.ListSchedules(ctx, in)
		return nil, page, err
	})
	mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.list_website_statuses", Description: "Read the latest recorded website checks, optionally filtered by state. Does not trigger probes.", Annotations: &readonly}, func(ctx context.Context, _ *mcp.CallToolRequest, in WebsiteListInput) (*mcp.CallToolResult, Page[WebsiteStatus], error) {
		in.Limit = boundedLimit(in.Limit, 100)
		page, err := h.backend.ListWebsiteStatuses(ctx, in)
		return nil, page, err
	})
	mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.get_run", Description: "Return sanitized Run metadata and result.", Annotations: &readonly}, func(ctx context.Context, _ *mcp.CallToolRequest, in RunInput) (*mcp.CallToolResult, any, error) {
		out, err := h.backend.GetRun(ctx, in.RunID)
		return nil, out, err
	})
	mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.get_run_logs", Description: "Return a bounded, redacted page of Run log events.", Annotations: &readonly}, func(ctx context.Context, _ *mcp.CallToolRequest, in RunLogsInput) (*mcp.CallToolResult, RunLogPage, error) {
		out, err := h.backend.GetRunLogs(ctx, in.RunID, in.Cursor, boundedLimit(in.Limit, 200))
		return nil, out, err
	})
	if p.Scopes[mcpaccess.ScopeExecute] {
		write := mcp.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPointer(false), IdempotentHint: true, OpenWorldHint: boolPointer(false)}
		mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.start_quick_run", Description: "Start an existing published Quick Run. request_id is idempotent for 24 hours.", Annotations: &write}, func(ctx context.Context, _ *mcp.CallToolRequest, in StartQuickRunInput) (*mcp.CallToolResult, any, error) {
			if err := validateRequestID(in.RequestID); err != nil {
				return nil, nil, err
			}
			out, err := h.backend.StartQuickRun(ctx, p, in)
			return nil, out, err
		})
		destructive := write
		destructive.DestructiveHint = boolPointer(true)
		mcp.AddTool(s, &mcp.Tool{Name: "scriptboard.stop_run", Description: "Stop an active Run subject to current role and ownership.", Annotations: &destructive}, func(ctx context.Context, _ *mcp.CallToolRequest, in StopRunInput) (*mcp.CallToolResult, any, error) {
			if err := validateRequestID(in.RequestID); err != nil {
				return nil, nil, err
			}
			out, err := h.backend.StopRun(ctx, p, in)
			return nil, out, err
		})
	}
	if files, ok := h.backend.(HostFilesBackend); ok {
		addHostFileTools(s, files, p)
	}
	return s
}
func boundedLimit(value, maximum int) int {
	if value <= 0 {
		return min(50, maximum)
	}
	if value > maximum {
		return maximum
	}
	return value
}
func validateRequestID(value string) error {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 128 {
		return errors.New("request_id must contain 1 to 128 characters")
	}
	return nil
}
