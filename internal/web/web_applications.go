package web

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"scriptboard/internal/appstatus"
	"scriptboard/internal/identity"
)

type applicationsPageView struct {
	appstatus.View
	Locale    webLocale
	CSRFToken string
	Query     appstatus.Query
	CanManage bool
}

type applicationRowView struct {
	appstatus.Application
	Locale    webLocale
	CSRFToken string
	CanManage bool
}

func (p applicationsPageView) Row(app appstatus.Application) applicationRowView {
	return applicationRowView{app, p.Locale, p.CSRFToken, p.CanManage}
}

func (p applicationsPageView) RowPrototype() applicationRowView {
	return p.Row(appstatus.Application{ID: "prototype", Running: true, Pinnable: true})
}

func applicationSortURL(query appstatus.Query, field string) string {
	direction := "desc"
	if query.Sort == field && query.Direction == "desc" {
		direction = "asc"
	}
	return "/monitor/applications?" + applicationQueryValues(query, field, direction).Encode()
}

func (p applicationsPageView) DataURL() string {
	// Poll with the validated query used by the HTML, including its defaults.
	return "/monitor/applications/data?" + applicationQueryValues(p.Query, p.Query.Sort, p.Query.Direction).Encode()
}

func applicationQueryValues(query appstatus.Query, field, direction string) url.Values {
	values := url.Values{
		"direction": {direction},
		"sort":      {field},
	}
	if query.Search != "" {
		values.Set("query", query.Search)
	}
	return values
}

func parseApplicationsQuery(request *http.Request) (appstatus.Query, error) {
	query := appstatus.Query{
		Search:    strings.TrimSpace(request.URL.Query().Get("query")),
		Sort:      request.URL.Query().Get("sort"),
		Direction: request.URL.Query().Get("direction"),
		Limit:     100,
	}
	switch request.URL.Query().Get("kind") {
	case "", "all", "host":
		query.Kind = appstatus.KindHost
	default:
		return appstatus.Query{}, errors.New("invalid application kind")
	}
	switch query.Sort {
	case "":
		query.Sort = "cpu"
	case "pinned", "name", "cpu", "memory", "read", "write", "processes":
	default:
		return appstatus.Query{}, errors.New("invalid application sort field")
	}
	switch query.Direction {
	case "":
		query.Direction = "desc"
	case "asc", "desc":
	default:
		return appstatus.Query{}, errors.New("invalid application sort direction")
	}
	return query, nil
}

func hostApplicationsOnly(view appstatus.View) appstatus.View {
	pinned := view.Pinned[:0]
	for _, application := range view.Pinned {
		if application.Kind == appstatus.KindHost {
			pinned = append(pinned, application)
		}
	}
	view.Pinned = pinned
	return view
}

func (a *App) loadApplications(request *http.Request, query appstatus.Query) (appstatus.View, error) {
	query.Kind = appstatus.KindHost
	view, err := a.applicationStatus.View(request.Context(), query)
	if err != nil {
		return appstatus.View{}, err
	}
	if view.CollectedAt.IsZero() {
		if err := a.applicationStatus.Refresh(request.Context()); err != nil {
			return appstatus.View{}, err
		}
		view, err = a.applicationStatus.View(request.Context(), query)
	}
	if err != nil {
		return appstatus.View{}, err
	}
	return hostApplicationsOnly(view), nil
}

func (a *App) applicationsPage(response http.ResponseWriter, request *http.Request) {
	response.Header().Set("Cache-Control", "no-store")
	query, err := parseApplicationsQuery(request)
	if err != nil {
		query = appstatus.Query{Sort: "cpu", Direction: "desc", Limit: 100}
	}
	view, err := a.loadApplications(request, query)
	if err != nil {
		http.Error(response, "Unable to read application status", http.StatusInternalServerError)
		return
	}
	current := request.Context().Value(sessionContextKey).(session)
	page := applicationsPageView{
		View: view, Locale: resolveWebLocale(request), CSRFToken: current.csrfToken, Query: query,
		CanManage: identity.Allows(current.role, identity.PermissionManageOperations),
	}
	response.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = applicationsTemplate.Execute(response, page)
}

func (a *App) applicationsData(response http.ResponseWriter, request *http.Request) {
	response.Header().Set("Cache-Control", "no-store")
	query, err := parseApplicationsQuery(request)
	if err != nil {
		http.Error(response, "Invalid application query", http.StatusBadRequest)
		return
	}
	query.Scope = appstatus.ListScope(request.URL.Query().Get("scope"))
	switch query.Scope {
	case "", appstatus.PinnedList, appstatus.RunningList:
	default:
		http.Error(response, "Invalid application list", http.StatusBadRequest)
		return
	}
	view, err := a.loadApplications(request, query)
	if err != nil {
		http.Error(response, "Unable to read application status", http.StatusInternalServerError)
		return
	}
	response.Header().Set("Content-Type", "application/json; charset=utf-8")
	enc := json.NewEncoder(response)
	switch query.Scope {
	case appstatus.PinnedList:
		_ = enc.Encode(struct {
			CollectedAt time.Time               `json:"collectedAt"`
			HostCount   int                     `json:"hostCount"`
			Pinned      []appstatus.Application `json:"pinned"`
		}{view.CollectedAt, view.HostCount, view.Pinned})
	case appstatus.RunningList:
		_ = enc.Encode(struct {
			CollectedAt  time.Time               `json:"collectedAt"`
			HostCount    int                     `json:"hostCount"`
			Applications []appstatus.Application `json:"applications"`
			Matched      int                     `json:"matched"`
			Truncated    bool                    `json:"truncated"`
		}{view.CollectedAt, view.HostCount, view.Applications, view.Matched, view.Truncated})
	default:
		_ = enc.Encode(view)
	}
}

func (a *App) pinApplication(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "CSRF validation failed", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	if err := a.applicationStatus.Pin(request.Context(), id); err != nil {
		http.Error(response, "Unable to Pin application", http.StatusBadRequest)
		return
	}
	a.recordAuditForRequest(request, "pin_application", id, "succeeded")
	http.Redirect(response, request, "/monitor/applications", http.StatusSeeOther)
}

func (a *App) unpinApplication(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "CSRF validation failed", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	if err := a.applicationStatus.Unpin(request.Context(), id); err != nil {
		http.Error(response, "Unable to unpin application", http.StatusBadRequest)
		return
	}
	a.recordAuditForRequest(request, "unpin_application", id, "succeeded")
	http.Redirect(response, request, "/monitor/applications", http.StatusSeeOther)
}

func (a *App) applicationDetails(response http.ResponseWriter, request *http.Request) {
	response.Header().Set("Cache-Control", "no-store")
	if _, err := a.loadApplications(request, appstatus.Query{Limit: 1}); err != nil {
		writeApplicationJSONError(response, http.StatusInternalServerError, "snapshot_unavailable", "Unable to read application status")
		return
	}
	details, err := a.applicationStatus.Details(
		request.Context(),
		request.PathValue("id"),
		request.URL.Query().Get("range"),
	)
	if errors.Is(err, appstatus.ErrApplicationNotFound) {
		writeApplicationJSONError(response, http.StatusNotFound, "application_not_found", "Application not found")
		return
	}
	if err != nil {
		if errors.Is(err, appstatus.ErrUnsupportedHistoryRange) {
			writeApplicationJSONError(response, http.StatusBadRequest, "invalid_history_range", "Invalid application history range")
			return
		}
		writeApplicationJSONError(response, http.StatusInternalServerError, "details_unavailable", "Unable to read application details")
		return
	}
	response.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(response).Encode(details)
}

func writeApplicationJSONError(response http.ResponseWriter, status int, code, message string) {
	response.Header().Set("Content-Type", "application/json; charset=utf-8")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(map[string]any{
		"error": map[string]string{"code": code, "message": message},
	})
}

func (a *App) movePinnedApplication(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "CSRF validation failed", http.StatusForbidden)
		return
	}
	id := request.PathValue("id")
	direction := request.FormValue("direction")
	if err := a.applicationStatus.MovePin(request.Context(), id, direction); err != nil {
		http.Error(response, "Unable to move pinned application: "+err.Error(), http.StatusBadRequest)
		return
	}
	a.recordAuditForRequest(request, "move_pinned_application", id, "succeeded")
	if acceptsJSON(request) {
		response.Header().Set("Cache-Control", "no-store")
		response.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(response).Encode(map[string]string{
			"id": id, "direction": strings.ToLower(strings.TrimSpace(direction)),
		})
		return
	}
	http.Redirect(response, request, "/monitor/applications", http.StatusSeeOther)
}
