package web_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"

	app "scriptboard/internal/web"
)

func TestBrowserNotificationRunStream(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "managed")
	client, base := authenticatedClient(t, dir, filepath.Join(root, "state"))
	page := getSecurityPage(t, client, base+"/settings/account")
	user := regexp.MustCompile(`data-notification-user="([^"]+)"`).FindSubmatch(page)
	if len(user) != 2 || !bytes.Contains(page, []byte(`data-notify="run"`)) || !bytes.Contains(page, []byte(`data-notify="website"`)) {
		t.Fatal("account settings lack browser notification controls")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	connect := func(userID, cursor string) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, "GET", base+"/monitor/notifications/events?user="+url.QueryEscape(userID), nil)
		if err != nil {
			t.Fatal(err)
		}
		if cursor != "" {
			req.Header.Set("Last-Event-ID", cursor)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { res.Body.Close() })
		return res
	}
	if res := connect("other-user", ""); res.StatusCode != http.StatusNoContent {
		t.Fatalf("stale account tab received %s", res.Status)
	}
	res := connect(string(user[1]), "")
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/event-stream" || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected stream response %s %v", res.Status, res.Header)
	}
	reader := bufio.NewReader(res.Body)
	read := func() string {
		t.Helper()
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSuffix(line, "\n")
	}
	if read() != "id: 0" || read() != "event: ready" || read() != "data: {}" || read() != "" {
		t.Fatal("missing initial cursor")
	}
	script, source := "hello.sh", "#!/bin/sh\necho private-output\n"
	if runtime.GOOS == "windows" {
		script, source = "hello.cmd", "@echo private-output\r\n"
	}
	path := filepath.Join(dir, script)
	if err := os.WriteFile(path, []byte(source), 0755); err != nil {
		t.Fatal(err)
	}
	start, err := client.PostForm(base+"/history/runs/start", url.Values{"csrf_token": {formToken(t, page)}, "script": {path}})
	if err != nil {
		t.Fatal(err)
	}
	start.Body.Close()
	runID := strings.TrimPrefix(start.Header.Get("Location"), "/history/runs/")
	if start.StatusCode != http.StatusSeeOther || runID == "" || read() != "id: 1" {
		t.Fatalf("missing run result, start response %s", start.Status)
	}
	var result map[string]string
	if err := json.Unmarshal([]byte(strings.TrimPrefix(read(), "data: ")), &result); err != nil {
		t.Fatal(err)
	}
	if len(result) != 4 || result["kind"] != "run" || result["id"] != runID || result["name"] != script || result["state"] != "succeeded" {
		t.Fatalf("unexpected browser payload %v", result)
	}
	res.Body.Close()
	reader = bufio.NewReader(connect(string(user[1]), "1").Body)
	if read() != "id: 1" || read() != "event: ready" {
		t.Fatal("reconnect replayed the completed run")
	}
}

func TestNotificationsPageIsReadOnlyAndStatesImplementedCoverage(t *testing.T) {
	t.Parallel()
	client, serverURL := authenticatedClientWithConfig(t, app.Config{StateRoot: filepath.Join(t.TempDir(), "state")})
	page := getSecurityPage(t, client, serverURL+"/settings/notifications")
	for _, expected := range [][]byte{
		[]byte("Notification status"),
		[]byte("Every committed audit event"),
		[]byte("No alert records yet"),
		[]byte("Broker email fixed templates"),
		[]byte("Five fixed v1 templates cover security alerts"),
		[]byte("Structured v1 outage and recovery templates are enabled"),
		[]byte("tokens are never shown"),
	} {
		if !bytes.Contains(page, expected) {
			t.Fatalf("notifications page missing %q: %s", expected, page)
		}
	}
	pageBody := string(page)
	if strings.Contains(pageBody, "Email delivery is not implemented") {
		t.Fatalf("notifications page still claims Broker email is unimplemented: %s", page)
	}
	pageStart := strings.Index(pageBody, `data-notifications-page`)
	if pageStart < 0 || strings.Contains(pageBody[pageStart:], "<form") {
		t.Fatalf("read-only notifications page unexpectedly contains a form: %s", page)
	}
}
