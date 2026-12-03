package mcpaccess

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMCPDynamicRegistrationIgnoresInformationalMetadata(t *testing.T) {
	store, _, _ := testStore(t)
	oauth := &OAuthHTTP{Store: store}
	body := `{"redirect_uris":["http://127.0.0.1/callback"],"client_uri":"https://agent.example","application_type":"native","scope":"scriptboard.execute"}`
	response := httptest.NewRecorder()
	oauth.Register(response, httptest.NewRequest(http.MethodPost, "/oauth/register", strings.NewReader(body)))
	var registered map[string]any
	if response.Code != http.StatusCreated || json.Unmarshal(response.Body.Bytes(), &registered) != nil || registered["client_id"] == nil || registered["scope"] != nil {
		t.Fatalf("registration: %d %s", response.Code, response.Body)
	}
}

func TestRevocationEndpointDoesNotHideStorageFailure(t *testing.T) {
	store, db, _ := testStore(t)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	oauth := &OAuthHTTP{Store: store, Limiter: NewLimiter(10, 1)}
	request := httptest.NewRequest(http.MethodPost, "/oauth/revoke", strings.NewReader("token=value"))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response := httptest.NewRecorder()
	oauth.Revoke(response, request)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("status=%d body=%q, want 500", response.Code, response.Body.String())
	}
}
