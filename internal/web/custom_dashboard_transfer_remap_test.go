package web_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func (fixture dashboardActionFixture) formPageToken(t *testing.T) string {
	t.Helper()
	response, err := fixture.client.Get(fixture.serverURL + "/config/dashboards?dashboard=" + fixture.dashboard)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	page, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return formToken(t, page)
}

func createTransferCards(t *testing.T, fixture dashboardActionFixture, quickRunID string) {
	t.Helper()
	// 卡片 A：数值卡 + quick_run 操作 + browser_http 操作。
	actions, err := json.Marshal([]map[string]any{
		{"id": "act-restart", "label": "重启服务", "kind": "quick_run", "quickRunId": quickRunID, "publicAllowed": true},
		{"id": "act-hook", "label": "触发钩子", "kind": "browser_http", "method": "POST", "url": "https://example.test/hook"},
	})
	if err != nil {
		t.Fatal(err)
	}
	response, err := fixture.client.PostForm(fixture.serverURL+"/config/dashboards/"+fixture.dashboard+"/cards", url.Values{
		"csrf_token": {fixture.formPageToken(t)}, "name": {"操作卡"}, "type": {"number"},
		"source_url": {"https://api.example.test/v"}, "value_path": {"value"}, "refresh_seconds": {"300"},
		"actions_json": {string(actions)},
	})
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusSeeOther {
		t.Fatalf("create action card status=%d", response.StatusCode)
	}

}

func exportTransferBundle(t *testing.T, fixture dashboardActionFixture) map[string]any {
	t.Helper()
	response, err := fixture.client.Get(fixture.serverURL + "/config/dashboards?dashboard=" + fixture.dashboard)
	if err != nil {
		t.Fatal(err)
	}
	page, _ := io.ReadAll(response.Body)
	response.Body.Close()
	cardIDPattern := regexp.MustCompile(`action="/config/dashboard-cards/([^/"]+)"`)
	cardIDs := []string{}
	for _, match := range cardIDPattern.FindAllStringSubmatch(string(page), -1) {
		cardIDs = append(cardIDs, match[1])
	}
	if len(cardIDs) != 1 {
		t.Fatalf("expected 1 card, got %v", cardIDs)
	}
	values := url.Values{}
	for _, id := range cardIDs {
		values.Add("selection", id)
	}
	response, err = fixture.client.Get(fixture.serverURL + "/config/dashboards/" + fixture.dashboard + "/export?" + values.Encode())
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("export status=%d body=%s", response.StatusCode, body)
	}
	var bundle map[string]any
	if err := json.Unmarshal(body, &bundle); err != nil {
		t.Fatal(err)
	}
	return bundle
}

func importTransferBundle(t *testing.T, fixture dashboardActionFixture, dashboardID string, bundle map[string]any) *http.Response {
	t.Helper()
	response, err := fixture.client.Get(fixture.serverURL + "/config/dashboards?dashboard=" + dashboardID)
	if err != nil {
		t.Fatal(err)
	}
	page, _ := io.ReadAll(response.Body)
	response.Body.Close()
	encoded, err := json.Marshal(bundle)
	if err != nil {
		t.Fatal(err)
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("csrf_token", formToken(t, page))
	_ = writer.WriteField("dashboard_id", dashboardID)
	part, err := writer.CreateFormFile("dashboard_file", "dashboard.json")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = part.Write(encoded)
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest(http.MethodPost, fixture.serverURL+"/config/dashboards/import", &body)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", writer.FormDataContentType())
	response, err = fixture.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	return response
}

func createSecondDashboard(t *testing.T, fixture dashboardActionFixture, slug string) string {
	t.Helper()
	response, err := fixture.client.PostForm(fixture.serverURL+"/config/dashboards", url.Values{
		"csrf_token": {fixture.formPageToken(t)}, "name": {"导入目标"}, "slug": {slug},
	})
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	target, _ := url.Parse(response.Header.Get("Location"))
	id := target.Query().Get("dashboard")
	if id == "" {
		t.Fatal("second dashboard id missing")
	}
	return id
}

func importedCardConfig(t *testing.T, fixture dashboardActionFixture, dashboardID, cardName string) map[string]any {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(fixture.stateRoot, "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var config string
	if err := db.QueryRow("SELECT config_json FROM custom_dashboard_cards WHERE dashboard_id=? AND name=?", dashboardID, cardName).Scan(&config); err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal([]byte(config), &fields); err != nil {
		t.Fatal(err)
	}
	return fields
}

func TestCustomDashboardTransferRemapsQuickRunRefs(t *testing.T) {
	fixture := setupDashboardActionFixture(t)
	fixture.dashboard = createSecondDashboard(t, fixture, "export-source")
	quickRunID := fixture.quickRun
	createTransferCards(t, fixture, quickRunID)
	bundle := exportTransferBundle(t, fixture)

	nodes, _ := bundle["nodes"].([]any)
	if len(nodes) != 1 {
		t.Fatalf("bundle nodes=%v", nodes)
	}
	actionConfig := nodes[0].(map[string]any)["config"].(map[string]any)
	actions := actionConfig["actions"].([]any)
	firstAction := actions[0].(map[string]any)
	if firstAction["quickRunName"] != "面板操作" || firstAction["quickRunId"] != quickRunID {
		t.Fatalf("exported action=%v", firstAction)
	}
	// 跨实例模拟：抹掉本机 ID，只留名称，导入后应重映射回本机 ID。
	target := createSecondDashboard(t, fixture, "import-target")
	tampered := deepCopyBundle(t, bundle)
	for _, raw := range tampered["nodes"].([]any) {
		card := raw.(map[string]any)
		config, ok := card["config"].(map[string]any)
		if !ok {
			continue
		}
		if actions, ok := config["actions"].([]any); ok {
			for _, action := range actions {
				entry := action.(map[string]any)
				if _, isQuickRun := entry["quickRunId"]; isQuickRun {
					entry["quickRunId"] = "qr-foreign"
				}
			}
		}
	}
	// Older exports may contain retired cards alongside usable actions.
	tampered["nodes"] = append([]any{map[string]any{"type": "flow", "name": "Archived"}}, tampered["nodes"].([]any)...)
	response := importTransferBundle(t, fixture, target, tampered)
	response.Body.Close()
	if response.StatusCode != http.StatusSeeOther || strings.Contains(response.Header.Get("Location"), "import_error") {
		t.Fatalf("remap import status=%d location=%q", response.StatusCode, response.Header.Get("Location"))
	}
	importedAction := importedCardConfig(t, fixture, target, "操作卡")
	importedActions := importedAction["actions"].([]any)
	if importedActions[0].(map[string]any)["quickRunId"] != quickRunID {
		t.Fatalf("imported action not remapped: %v", importedActions[0])
	}
	if _, leaked := importedActions[0].(map[string]any)["quickRunName"]; leaked {
		t.Fatal("quickRunName annotation leaked into stored config")
	}
	// 未匹配的 action 名称：降级丢弃该操作，browser_http 保留。
	target2 := createSecondDashboard(t, fixture, "import-target-2")
	unmatched := deepCopyBundle(t, bundle)
	for _, raw := range unmatched["nodes"].([]any) {
		card := raw.(map[string]any)
		config, ok := card["config"].(map[string]any)
		if !ok {
			continue
		}
		if actions, ok := config["actions"].([]any); ok {
			for _, action := range actions {
				entry := action.(map[string]any)
				if _, isQuickRun := entry["quickRunId"]; isQuickRun {
					entry["quickRunId"] = "qr-foreign"
					entry["quickRunName"] = "no-such-run"
				}
			}
		}
	}
	response = importTransferBundle(t, fixture, target2, unmatched)
	response.Body.Close()
	if response.StatusCode != http.StatusSeeOther || strings.Contains(response.Header.Get("Location"), "import_error") {
		t.Fatalf("degraded import status=%d location=%q", response.StatusCode, response.Header.Get("Location"))
	}
	degraded := importedCardConfig(t, fixture, target2, "操作卡")["actions"].([]any)
	if len(degraded) != 1 || degraded[0].(map[string]any)["kind"] != "browser_http" {
		t.Fatalf("unmatched action should be dropped: %v", degraded)
	}

}

func deepCopyBundle(t *testing.T, bundle map[string]any) map[string]any {
	t.Helper()
	encoded, err := json.Marshal(bundle)
	if err != nil {
		t.Fatal(err)
	}
	var copied map[string]any
	if err := json.Unmarshal(encoded, &copied); err != nil {
		t.Fatal(err)
	}
	return copied
}
