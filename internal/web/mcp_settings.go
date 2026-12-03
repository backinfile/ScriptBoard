package web

import (
	"encoding/json"
	"net/http"
	"strings"

	"scriptboard/internal/mcpaccess"
)

type mcpConnectionOption struct {
	ID, Label, Value, CopyLabel string
}

type mcpSettingsData struct {
	CSRFToken          string
	ConnectionOptions  []mcpConnectionOption
	Clients            []mcpaccess.ClientView
	Authorizations     []mcpaccess.AuthorizationView
	Locale             webLocale
	SettingsNavigation settingsNavigationData
}

func (a *App) mcpSettingsPage(response http.ResponseWriter, request *http.Request) {
	current := request.Context().Value(sessionContextKey).(session)
	clients, err := a.mcpStore.Clients(request.Context())
	if err != nil {
		http.Error(response, "Unable to load MCP clients", http.StatusInternalServerError)
		return
	}
	authorizations, err := a.mcpStore.AllAuthorizations(request.Context())
	if err != nil {
		http.Error(response, "Unable to load MCP authorizations", http.StatusInternalServerError)
		return
	}
	locale := resolveWebLocale(request)
	data := mcpSettingsData{
		CSRFToken:          current.csrfToken,
		ConnectionOptions:  a.mcpConnectionOptions(request, locale),
		Clients:            clients,
		Authorizations:     authorizations,
		Locale:             locale,
		SettingsNavigation: newSettingsNavigation(current, locale, "mcp"),
	}
	response.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = mcpSettingsTemplate.Execute(response, data)
}

func (a *App) mcpConnectionOptions(request *http.Request, locale webLocale) []mcpConnectionOption {
	if !a.mcpEnabled {
		return nil
	}
	endpoint := a.mcpHTTP.ResourceURL(request)
	args := []string{"-y", "mcp-remote@0.17.2", endpoint, "--transport", "http-only"}
	if strings.HasPrefix(endpoint, "http://") {
		args = append(args, "--allow-http")
	}
	stdio := mcpStdioConfiguration("npx", args, nil)
	copyCommand := webText(locale, "settings.mcp_copy_command")
	copyConfig := webText(locale, "settings.mcp_copy_config")
	options := []mcpConnectionOption{
		{"mcp-endpoint", webText(locale, "settings.mcp_endpoint"), endpoint, webText(locale, "settings.mcp_copy")},
		{"mcp-codex", "Codex CLI", "codex mcp add scriptboard --url '" + endpoint + "'", copyCommand},
		{"mcp-claude", "Claude Code", "claude mcp add --transport http scriptboard '" + endpoint + "'", copyCommand},
		{"mcp-stdio", webText(locale, "settings.mcp_stdio"), stdio, copyConfig},
	}
	if strings.HasPrefix(endpoint, "https://") {
		// Use an already-installed bridge so the certificate exception never applies to package downloads.
		config := mcpStdioConfiguration("mcp-remote", []string{endpoint, "--transport", "http-only"}, map[string]string{"NODE_TLS_REJECT_UNAUTHORIZED": "0"})
		options = append(options, mcpConnectionOption{"mcp-stdio-unverified", webText(locale, "settings.mcp_stdio_unverified"), config, copyConfig})
	}
	return options
}

func mcpStdioConfiguration(command string, args []string, env map[string]string) string {
	server := map[string]any{"command": command, "args": args}
	if env != nil {
		server["env"] = env
	}
	config, _ := json.Marshal(map[string]any{"mcpServers": map[string]any{"scriptboard": server}})
	return string(config)
}

func (a *App) createMCPClient(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "invalid CSRF token", http.StatusForbidden)
		return
	}
	redirects := []string{}
	for _, line := range strings.Split(request.FormValue("redirect_uris"), "\n") {
		if value := strings.TrimSpace(line); value != "" {
			redirects = append(redirects, value)
		}
	}
	client, err := a.mcpStore.RegisterPredefinedClient(request.Context(), request.FormValue("client_id"), request.FormValue("name"), redirects)
	if err != nil {
		http.Error(response, "invalid OAuth client metadata", http.StatusBadRequest)
		return
	}
	a.recordAuditForRequest(request, "mcp_oauth_client_create", client.ClientID, "succeeded")
	http.Redirect(response, request, "/settings/mcp", http.StatusSeeOther)
}
func (a *App) revokeMCPClient(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "invalid CSRF token", http.StatusForbidden)
		return
	}
	if err := a.mcpStore.RevokeClient(request.Context(), request.PathValue("id")); err != nil {
		http.Error(response, "OAuth client not found", http.StatusNotFound)
		return
	}
	a.recordAuditForRequest(request, "mcp_oauth_client_revoke", request.PathValue("id"), "succeeded")
	http.Redirect(response, request, "/settings/mcp", http.StatusSeeOther)
}

func (a *App) revokeMCPAuthorization(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "invalid CSRF token", http.StatusForbidden)
		return
	}
	if err := a.mcpStore.RevokeAuthorizationByID(request.Context(), request.PathValue("id")); err != nil {
		http.Error(response, "OAuth authorization not found", http.StatusNotFound)
		return
	}
	a.recordAuditForRequest(request, "mcp_oauth_revoke", request.PathValue("id"), "succeeded")
	http.Redirect(response, request, "/settings/mcp", http.StatusSeeOther)
}
