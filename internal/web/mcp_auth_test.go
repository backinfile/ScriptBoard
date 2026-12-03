package web_test

import (
	"crypto/tls"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	app "scriptboard/internal/web"
)

func TestMCPUnauthenticatedRequestAdvertisesOAuthDiscovery(t *testing.T) {
	t.Parallel()
	enabled := true
	application, err := app.Open(app.Config{StateRoot: t.TempDir(), MCPEnabled: &enabled, CanonicalExternalURL: "https://panel.example", AllowedHosts: []string{"panel.example"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = application.Close() })
	request := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	request.Host = "panel.example"
	response := httptest.NewRecorder()
	application.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d body=%q", response.Code, response.Body.String())
	}
	want := `Bearer resource_metadata="https://panel.example/.well-known/oauth-protected-resource", scope="scriptboard.observe"`
	if got := response.Header().Get("WWW-Authenticate"); got != want {
		t.Fatalf("WWW-Authenticate=%q want=%q", got, want)
	}
	if strings.Contains(strings.ToLower(response.Header().Get("Content-Type")), "text/html") {
		t.Fatalf("unauthenticated MCP response is HTML: %q", response.Header().Get("Content-Type"))
	}
}

func TestMCPProtectedResourceMetadataUsesCanonicalResource(t *testing.T) {
	t.Parallel()
	enabled := true
	application, err := app.Open(app.Config{StateRoot: t.TempDir(), MCPEnabled: &enabled, CanonicalExternalURL: "https://panel.example/base", AllowedHosts: []string{"panel.example"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = application.Close() })
	request := httptest.NewRequest(http.MethodGet, "/.well-known/oauth-protected-resource", nil)
	request.Host = "panel.example"
	response := httptest.NewRecorder()
	application.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%q", response.Code, response.Body.String())
	}
	var metadata struct {
		Resource             string   `json:"resource"`
		AuthorizationServers []string `json:"authorization_servers"`
		ScopesSupported      []string `json:"scopes_supported"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata.Resource != "https://panel.example/base/mcp" {
		t.Fatalf("resource=%q", metadata.Resource)
	}
	if len(metadata.AuthorizationServers) != 1 || metadata.AuthorizationServers[0] != "https://panel.example/base" {
		t.Fatalf("authorization_servers=%v", metadata.AuthorizationServers)
	}
}

func TestMCPDisabledDoesNotRegisterProtocolRoutes(t *testing.T) {
	t.Parallel()
	disabled := false
	application, err := app.Open(app.Config{StateRoot: t.TempDir(), MCPEnabled: &disabled})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = application.Close() })
	for _, path := range []string{"/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/oauth/token"} {
		request := httptest.NewRequest(http.MethodGet, path, nil)
		request.Host = "localhost"
		response := httptest.NewRecorder()
		application.Handler().ServeHTTP(response, request)
		if response.Code != http.StatusNotFound {
			t.Fatalf("%s status=%d, want 404", path, response.Code)
		}
	}
}

func TestMCPDiscoveryFromRequestOrigin(t *testing.T) {
	application, err := app.Open(app.Config{StateRoot: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = application.Close() })
	plain := httptest.NewServer(application.Handler())
	t.Cleanup(plain.Close)
	secure := httptest.NewTLSServer(application.Handler())
	t.Cleanup(secure.Close)
	// Exercise an explicit client-side certificate exception on this test listener.
	exception := secure.Client().Transport.(*http.Transport).Clone()
	exception.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	t.Cleanup(exception.CloseIdleConnections)
	for _, test := range []struct {
		name, base string
		client     *http.Client
	}{
		{"http", plain.URL, plain.Client()},
		{"verified-https", secure.URL, secure.Client()},
		{"explicit-certificate-exception", secure.URL, &http.Client{Transport: exception}},
	} {
		t.Run(test.name, func(t *testing.T) {
			resp, err := test.client.Post(test.base+"/mcp", "application/json", strings.NewReader("{}"))
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusUnauthorized || !strings.Contains(resp.Header.Get("WWW-Authenticate"), test.base+"/.well-known/oauth-protected-resource") {
				t.Fatalf("MCP challenge: %d %v", resp.StatusCode, resp.Header)
			}
			var metadata struct{ Resource string }
			if err := json.Unmarshal(getBody(t, test.client, test.base+"/.well-known/oauth-protected-resource/mcp", 200), &metadata); err != nil || metadata.Resource != test.base+"/mcp" {
				t.Fatalf("discovery resource=%q err=%v", metadata.Resource, err)
			}
		})
	}
}

func TestMCPViewerCopiesConnectionFromOwnAccount(t *testing.T) {
	admin, base := authenticatedClientWithConfig(t, app.Config{StateRoot: t.TempDir()})
	viewer := createRoleUserClient(t, admin, base, "mcp-viewer", "viewer")
	body := string(getBody(t, viewer, base+"/settings/account", http.StatusOK))
	if !strings.Contains(body, "codex mcp add scriptboard") || !strings.Contains(body, base+"/mcp") {
		t.Fatal("viewer account missing connection settings")
	}
	getBody(t, viewer, base+"/settings/mcp", http.StatusForbidden)
}

func TestOAuthAuthorizationResumesAfterLogin(t *testing.T) {
	t.Parallel()
	stateRoot := t.TempDir()
	enabled := true
	application, err := app.Open(app.Config{StateRoot: stateRoot, MCPEnabled: &enabled})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = application.Close() })
	if _, err := application.ResetAdminCredentials("admin"); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(application.Handler())
	t.Cleanup(server.Close)
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	authorizePath := "/oauth/authorize?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fclient.example%2Fcallback&scope=scriptboard.observe&state=s&code_challenge=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&code_challenge_method=S256&resource=%2Fmcp"
	response, err := client.Get(server.URL + authorizePath)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusSeeOther || response.Header.Get("Location") != "/login" {
		t.Fatalf("authorize redirect status=%d location=%q", response.StatusCode, response.Header.Get("Location"))
	}
	loginPage, err := client.Get(server.URL + "/login")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(loginPage.Body)
	_ = loginPage.Body.Close()
	password, err := recoveredPassword(t, application, stateRoot)
	if err != nil {
		t.Fatal(err)
	}
	response, err = client.PostForm(server.URL+"/login", url.Values{"username": {"admin"}, "password": {strings.TrimSpace(string(password))}, "csrf_token": {formToken(t, body)}})
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusSeeOther || response.Header.Get("Location") != authorizePath {
		t.Fatalf("login did not resume OAuth: status=%d location=%q", response.StatusCode, response.Header.Get("Location"))
	}
}

func TestOAuthConsentAllowsOnlyValidatedCallbackNavigation(t *testing.T) {
	client, base := authenticatedClientWithConfig(t, app.Config{StateRoot: t.TempDir(), CanonicalExternalURL: "https://panel.example"})
	page := getBody(t, client, base+"/settings/mcp", http.StatusOK)
	for _, expected := range []string{
		`data-copy-value="https://panel.example/mcp"`,
		`codex mcp add scriptboard --url`,
		`claude mcp add --transport http scriptboard`,
		`<details class="mcp-manual-registration">`,
	} {
		if !strings.Contains(string(page), expected) {
			t.Fatalf("MCP settings does not contain %q", expected)
		}
	}
	response, err := client.PostForm(base+"/settings/mcp/clients", url.Values{"csrf_token": {formToken(t, page)}, "client_id": {"browser-test"}, "name": {"Browser callback test"}, "redirect_uris": {"http://127.0.0.1:18880/callback"}})
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusSeeOther {
		t.Fatalf("register status=%d", response.StatusCode)
	}
	query := url.Values{"response_type": {"code"}, "client_id": {"browser-test"}, "redirect_uri": {"http://127.0.0.1:18880/callback"}, "scope": {"scriptboard.observe"}, "state": {"test-state"}, "code_challenge": {strings.Repeat("A", 43)}, "code_challenge_method": {"S256"}, "resource": {"https://panel.example/mcp"}}
	response, err = client.Get(base + "/oauth/authorize?" + query.Encode())
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != 200 || !strings.Contains(response.Header.Get("Content-Security-Policy"), "form-action 'self' http://127.0.0.1:18880") {
		t.Fatalf("consent status=%d policy=%s", response.StatusCode, response.Header.Get("Content-Security-Policy"))
	}
	if !strings.Contains(string(body), "data-native") || !strings.Contains(string(body), "/assets/app.css") {
		t.Fatal("consent needs native callback navigation and page styling")
	}
	query.Set("csrf_token", formToken(t, body))
	query.Set("decision", "deny")
	response, err = client.PostForm(base+"/oauth/authorize", query)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 303 || !strings.HasPrefix(response.Header.Get("Location"), "http://127.0.0.1:18880/callback?") {
		t.Fatal("denial must return to the validated callback")
	}
	query.Set("redirect_uri", "https://unregistered.example/callback")
	response, err = client.Get(base + "/oauth/authorize?" + query.Encode())
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 400 || strings.Contains(response.Header.Get("Content-Security-Policy"), "unregistered.example") {
		t.Fatal("unregistered callback must remain blocked")
	}
}
