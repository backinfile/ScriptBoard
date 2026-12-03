package web

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"

	"scriptboard/internal/mcpserver"
)

// Read only the fields exposed by MCP. Monitor configuration and execution arguments stay in their owning modules.
func (a *App) ListRuns(ctx context.Context, in mcpserver.RunListInput) (mcpserver.Page[mcpserver.RunSummary], error) {
	var before int64
	var beforeID string
	if in.Cursor != "" {
		stamp, id, ok := strings.Cut(in.Cursor, ":")
		parsed, err := strconv.ParseInt(stamp, 10, 64)
		if !ok || err != nil || id == "" {
			return mcpserver.Page[mcpserver.RunSummary]{}, errors.New("invalid run cursor")
		}
		before, beforeID = parsed, id
	}
	rows, err := a.db.QueryContext(ctx, `SELECT id,status,source_type,source_id,source_name,created_at FROM runs
		WHERE (? = '' OR (created_at, id) < (?, ?)) AND (? = '' OR status = ?) AND (? = '' OR source_id = ?)
		ORDER BY created_at DESC, id DESC LIMIT ?`, in.Cursor, before, beforeID, in.Status, in.Status, in.SourceID, in.SourceID, in.Limit+1)
	if err != nil {
		return mcpserver.Page[mcpserver.RunSummary]{}, err
	}
	return readMCPPage(rows, in.Limit, func(item *mcpserver.RunSummary) (string, error) {
		var created int64
		err := rows.Scan(&item.RunID, &item.Status, &item.SourceType, &item.SourceID, &item.SourceName, &created)
		item.CreatedAt = time.Unix(0, created).UTC()
		return strconv.FormatInt(created, 10) + ":" + item.RunID, err
	})
}

func (a *App) ListSchedules(ctx context.Context, in mcpserver.PageInput) (mcpserver.Page[mcpserver.ScheduleSummary], error) {
	rows, err := a.db.QueryContext(ctx, `SELECT id,name,enabled,expression,next_fire_at FROM schedules
		WHERE deleted=0 AND id>? ORDER BY id LIMIT ?`, in.Cursor, in.Limit+1)
	if err != nil {
		return mcpserver.Page[mcpserver.ScheduleSummary]{}, err
	}
	return readMCPPage(rows, in.Limit, func(item *mcpserver.ScheduleSummary) (string, error) {
		var next int64
		err := rows.Scan(&item.ID, &item.Name, &item.Enabled, &item.Expression, &next)
		if item.Enabled && next > 0 {
			value := time.Unix(0, next).UTC()
			item.NextFireAt = &value
		}
		return item.ID, err
	})
}

func (a *App) ListWebsiteStatuses(ctx context.Context, in mcpserver.WebsiteListInput) (mcpserver.Page[mcpserver.WebsiteStatus], error) {
	rows, err := a.db.QueryContext(ctx, `SELECT id,name,state,last_status_code,last_latency_ms,last_checked_at FROM website_monitors
		WHERE deleted_at IS NULL AND id>? AND (? = '' OR state=?) ORDER BY id LIMIT ?`, in.Cursor, in.State, in.State, in.Limit+1)
	if err != nil {
		return mcpserver.Page[mcpserver.WebsiteStatus]{}, err
	}
	return readMCPPage(rows, in.Limit, func(item *mcpserver.WebsiteStatus) (string, error) {
		var checked int64
		err := rows.Scan(&item.ID, &item.Name, &item.State, &item.StatusCode, &item.LatencyMS, &checked)
		if checked > 0 {
			value := time.Unix(0, checked).UTC()
			item.LastCheckedAt = &value
		}
		return item.ID, err
	})
}

func readMCPPage[T any](rows *sql.Rows, limit int, scan func(*T) (string, error)) (mcpserver.Page[T], error) {
	defer rows.Close()
	page := mcpserver.Page[T]{Items: []T{}}
	var last string
	for rows.Next() {
		if len(page.Items) == limit {
			page.NextCursor = last
			break
		}
		var item T
		cursor, err := scan(&item)
		if err != nil {
			return mcpserver.Page[T]{}, err
		}
		page.Items = append(page.Items, item)
		last = cursor
	}
	return page, rows.Err()
}
