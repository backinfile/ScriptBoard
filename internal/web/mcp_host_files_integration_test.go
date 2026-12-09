package web_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"scriptboard/internal/auditlog"
	"scriptboard/internal/externaltrigger"
	"scriptboard/internal/hostfiles"
	"scriptboard/internal/mcpaccess"
	"scriptboard/internal/privilegebroker"
	app "scriptboard/internal/web"
)

func TestMCPHostFilesThroughDatabaseAuthorizedBroker(t *testing.T) {
	root := t.TempDir()
	stateRoot := filepath.Join(root, "state")
	hostRoot := filepath.Join(root, "host")
	staging := filepath.Join(stateRoot, "inbox", "host-files-broker")
	for _, path := range []string{hostRoot, staging} {
		if err := os.MkdirAll(path, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	protected := filepath.Join(hostRoot, "protected.txt")
	if err := os.WriteFile(protected, []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(hostRoot, "existing"), 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(hostRoot, "original.txt")
	if err := os.WriteFile(path, []byte("original\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	database, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(stateRoot, "app.db"))+"?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	security, err := privilegebroker.NewDatabaseSecurity(database, auditlog.New(database), time.Now)
	if err != nil {
		t.Fatal(err)
	}
	manager, err := hostfiles.Open(hostfiles.Options{Topology: testHostTopology{root: hostRoot}, ProtectedPaths: []string{protected}})
	if err != nil {
		t.Fatal(err)
	}
	operations, err := privilegebroker.NewBrokerHostFileOperationStore(database)
	if err != nil {
		t.Fatal(err)
	}
	engine := hostfiles.NewMoveEngine(manager, operations)
	external := externaltrigger.New(database, externaltrigger.Options{})
	brokerFiles, err := privilegebroker.NewBrokerHostFilesServiceWithMoves(manager, staging, engine, context.Background(), database, external)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	broker, err := privilegebroker.NewServer(privilegebroker.ServerOptions{
		Listener: listener, VerifyPeer: func(net.Conn) error { return nil },
		Authorizer: security, Auditor: security, Executor: rejectGenericPrivilegedExecutor{}, HostFiles: brokerFiles,
	})
	if err != nil {
		t.Fatal(err)
	}
	broker.Start()
	t.Cleanup(func() { _ = broker.Close() })
	backend := privilegebroker.NewHostFilesBackend(privilegebroker.NewClient(privilegebroker.ClientOptions{Dial: func(ctx context.Context) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", listener.Addr().String())
	}}), staging)
	admin, base := authenticatedClientWithConfig(t, app.Config{StateRoot: stateRoot, FileTopology: rejectingHostTopology{}, HostFilesBackend: backend})
	grant := authorizeMCPTestGrant(t, admin, base, mcpaccess.ScopeHostFilesWrite, http.StatusSeeOther)
	adminToken := grant.access
	mcp := func(name string, arguments any) map[string]any {
		t.Helper()
		return callMCPTestTool(t, base, adminToken, name, arguments, false)
	}
	adminTools := listMCPTestTools(t, base, adminToken)
	if len(adminTools) != 29 || !adminTools["scriptboard.clean_host_trash"] || adminTools["scriptboard.start_quick_run"] {
		t.Fatalf("unexpected write tool catalogue: %v", adminTools)
	}

	mcp("list_host_files", nil)
	listed := mcp("list_host_files", map[string]any{"path": hostRoot, "limit": 1})
	if listed["next_offset"] != float64(1) {
		t.Fatalf("expected paginated list, got %v", listed)
	}
	mcp("get_host_file", map[string]any{"path": path})
	mcp("search_host_files", map[string]any{"path": hostRoot, "query": "original", "recursive": true})
	text := mcp("read_host_text", map[string]any{"path": path})
	if text["content"] != "original\n" {
		t.Fatalf("read text: %v", text)
	}
	read := mcp("read_host_file", map[string]any{"path": path, "limit": 2, "offset": 1})
	if read["content_base64"] != base64.StdEncoding.EncodeToString([]byte("ri")) || read["next_offset"] != float64(3) {
		t.Fatalf("read range: %v", read)
	}
	mcp("download_host_files", map[string]any{"paths": []string{path}})
	logPath := filepath.Join(hostRoot, "follow.log")
	if err := os.WriteFile(logPath, []byte("existing\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	history := mcp("read_host_file_log", map[string]any{"path": logPath})
	cursor := history["entries"].([]any)[0].(map[string]any)["cursor"]
	if err := os.WriteFile(logPath, []byte("existing\nappended\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	poll := mcp("read_host_file_log", map[string]any{"path": logPath, "after": cursor})
	if poll["after"] == cursor || !strings.Contains(string(mustMCPJSON(t, poll)), "appended") {
		t.Fatalf("poll did not deliver the appended line: %v", poll)
	}
	permissions := mcp("get_host_file_permissions", map[string]any{"path": path})
	change := map[string]any{"mode": 0o640}
	if runtime.GOOS == "windows" {
		change = map[string]any{"inheritance_enabled": permissions["inheritance_enabled"]}
	}
	mcp("set_host_file_permissions", map[string]any{"path": path, "change": change})
	callMCPTestTool(t, base, adminToken, "read_host_text", map[string]any{"path": protected}, true)
	callMCPTestTool(t, base, adminToken, "save_host_text", map[string]any{"path": path, "digest": strings.Repeat("f", 64), "content": "stale"}, true)
	backup := mcp("save_host_text", map[string]any{"path": path, "digest": text["digest"], "content": "edited\n"})
	mcp("restore_host_file", map[string]any{"id": backup["trash_id"], "replace": true})
	if content := mcp("read_host_text", map[string]any{"path": path})["content"]; content != "original\n" {
		t.Fatalf("overwrite restore content %q", content)
	}
	dir := mcp("create_host_directory", map[string]any{"directory": hostRoot, "name": "new"})["path"].(string)
	mcp("upload_host_files", map[string]any{"directory": dir, "files": []map[string]any{
		{"name": "one.txt", "content_base64": "MQo="}, {"name": "nested/two.txt", "content_base64": "Mgo="},
	}})
	adminToken = testMCPHostTransfers(t, admin, base, dir, grant)
	one := filepath.Join(dir, "one.txt")
	moved := filepath.Join(dir, "renamed.txt")
	mcp("move_host_file", map[string]any{"source": one, "destination": moved})
	mcp("move_host_files", map[string]any{"paths": []string{moved, filepath.Join(dir, "nested")}, "directory": hostRoot})
	trash := mcp("trash_host_files", map[string]any{"paths": []string{filepath.Join(hostRoot, "renamed.txt"), filepath.Join(hostRoot, "nested")}})
	items := trash["items"].([]any)
	mcp("list_host_trash", nil)
	id := items[0].(map[string]any)["id"]
	callMCPTestTool(t, base, adminToken, "purge_host_file", map[string]any{"id": id, "confirm": false}, true)
	mcp("purge_host_file", map[string]any{"id": id, "confirm": true})
	mcp("clean_host_trash", map[string]any{"retention": "all", "confirm": true})

	operator := createRoleUserClient(t, admin, base, "mcp-operator", "operator")
	readToken := authorizeMCPTestClient(t, operator, base, mcpaccess.ScopeHostFilesRead, http.StatusSeeOther)
	operatorTools := listMCPTestTools(t, base, readToken)
	if len(operatorTools) != 16 || !operatorTools["scriptboard.read_host_file"] || operatorTools["scriptboard.upload_host_files"] {
		t.Fatalf("unexpected read tool catalogue: %v", operatorTools)
	}
	authorizeMCPTestClient(t, operator, base, mcpaccess.ScopeHostFilesWrite, http.StatusForbidden)
	viewer := createRoleUserClient(t, admin, base, "mcp-viewer", "viewer")
	authorizeMCPTestClient(t, viewer, base, mcpaccess.ScopeHostFilesRead, http.StatusForbidden)

	// An observe-only grant can verify a published Quick Run, but it cannot
	// use the same Broker operation for an unrelated path.
	scriptPath := filepath.Join(hostRoot, "published.sh")
	content := []byte("#!/bin/sh\nprintf 'published\\n'\n")
	if runtime.GOOS == "windows" {
		scriptPath, content = filepath.Join(hostRoot, "published.cmd"), []byte("@echo off\r\necho published\r\n")
	}
	if err := os.WriteFile(scriptPath, content, 0o700); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(content)
	if _, err := database.Exec(`INSERT INTO quick_runs (id,name,script_path,script_path_key,script_sha256,arguments_template,timeout_seconds,memory_limit,sort_order,created_at,updated_at) VALUES ('published','Published',?,?,?,?,30,'',1,1,1)`, scriptPath, hostfiles.ComparisonKey(scriptPath), hex.EncodeToString(digest[:]), ""); err != nil {
		t.Fatal(err)
	}
	observe := authorizeMCPTestClient(t, viewer, base, mcpaccess.ScopeObserve, http.StatusSeeOther)
	quickRuns := callMCPTestTool(t, base, observe, "list_quick_runs", nil, false)
	if !strings.Contains(string(mustMCPJSON(t, quickRuns)), "published") {
		t.Fatalf("published Quick Run disappeared on a Broker deployment: %v", quickRuns)
	}
	brokerContext := mcpaccess.WithCredential(context.Background(), mcpaccess.Credential{Token: observe, Resource: base + "/mcp"})
	if _, err := backend.PrepareScript(privilegebroker.WithMCPQuickRun(brokerContext, "published"), path); err == nil {
		t.Fatal("observe grant prepared an unrelated path")
	}
	brokerContext = mcpaccess.WithCredential(context.Background(), mcpaccess.Credential{Token: readToken, Resource: base + "/mcp"})
	if err := backend.CreateDirectory(brokerContext, hostRoot, "unauthorized"); err == nil {
		t.Fatal("Broker accepted a write with a read-only OAuth grant")
	}
	brokerContext = mcpaccess.WithCredential(context.Background(), mcpaccess.Credential{Token: adminToken, Resource: base + "/mcp"})
	if _, err := database.Exec("UPDATE mcp_oauth_authorizations SET updated_at = ?", time.Now().Add(-time.Hour).UnixNano()); err != nil {
		t.Fatal(err)
	}
	mcp("read_host_text", map[string]any{"path": path})
	callMCPTestTool(t, base, adminToken, "move_host_file", map[string]any{"source": path, "destination": filepath.Join(hostRoot, "expired.txt")}, true)
	if err := backend.Move(brokerContext, path, filepath.Join(hostRoot, "expired.txt")); err == nil {
		t.Fatal("Broker accepted a move after recent consent expired")
	}
	if _, err := database.Exec("UPDATE mcp_oauth_authorizations SET revoked_at = ?", time.Now().UnixNano()); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Roots(brokerContext); err == nil {
		t.Fatal("Broker accepted a revoked OAuth grant")
	}
}

type mcpTestGrant struct {
	access, refresh, clientID string
}

func authorizeMCPTestClient(t *testing.T, browser *http.Client, base, scope string, wantStatus int) string {
	t.Helper()
	return authorizeMCPTestGrant(t, browser, base, scope, wantStatus).access
}

func authorizeMCPTestGrant(t *testing.T, browser *http.Client, base, scope string, wantStatus int) mcpTestGrant {
	t.Helper()
	const callback = "http://127.0.0.1:49022/callback"
	const verifier = "test-oauth-pkce-verifier-for-host-files-0123456789"
	registration, err := browser.Post(base+"/oauth/register", "application/json", strings.NewReader(`{"client_name":"Host Files tests","redirect_uris":["`+callback+`"]}`))
	if err != nil {
		t.Fatal(err)
	}
	clientID := decodeMCPJSON(t, registration, http.StatusCreated)["client_id"].(string)
	hash := sha256.Sum256([]byte(verifier))
	params := url.Values{
		"response_type": {"code"}, "client_id": {clientID}, "redirect_uri": {callback},
		"scope": {scope}, "resource": {base + "/mcp"}, "code_challenge_method": {"S256"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(hash[:])},
	}
	if wantStatus == http.StatusForbidden {
		getBody(t, browser, base+"/oauth/authorize?"+params.Encode(), http.StatusForbidden)
		return mcpTestGrant{}
	}
	page := getBody(t, browser, base+"/oauth/authorize?"+params.Encode(), http.StatusOK)
	params.Set("csrf_token", formToken(t, page))
	params.Set("decision", "approve")
	approval, err := browser.PostForm(base+"/oauth/authorize", params)
	if err != nil {
		t.Fatal(err)
	}
	approvalBody, _ := io.ReadAll(approval.Body)
	_ = approval.Body.Close()
	if approval.StatusCode != wantStatus {
		t.Fatalf("approve: status=%d body=%s", approval.StatusCode, approvalBody)
	}
	redirect, err := approval.Location()
	if err != nil || redirect.Query().Get("code") == "" {
		t.Fatalf("approval callback does not contain an authorization code: %v", err)
	}
	response, err := http.PostForm(base+"/oauth/token", url.Values{
		"grant_type": {"authorization_code"}, "client_id": {clientID}, "redirect_uri": {callback},
		"resource": {base + "/mcp"}, "code_verifier": {verifier}, "code": {redirect.Query().Get("code")},
	})
	if err != nil {
		t.Fatal(err)
	}
	tokens := decodeMCPJSON(t, response, http.StatusOK)
	return mcpTestGrant{access: tokens["access_token"].(string), refresh: tokens["refresh_token"].(string), clientID: clientID}
}

func testMCPHostTransfers(t *testing.T, browser *http.Client, base, directory string, grant mcpTestGrant) string {
	t.Helper()
	token := grant.access
	mcp := func(name string, arguments map[string]any) map[string]any {
		t.Helper()
		return callMCPTestTool(t, base, token, name, arguments, false)
	}
	const chunkBytes = 480 << 10
	content := make([]byte, 910<<10)
	if _, err := rand.Read(content); err != nil {
		t.Fatal(err)
	}
	encode := base64.StdEncoding.EncodeToString
	first := map[string]any{"size": len(content), "offset": 0, "content_base64": encode(content[:chunkBytes])}
	staged := mcp("stage_host_upload", first)
	id := staged["upload_id"].(string)
	first["upload_id"] = id
	replayed := mcp("stage_host_upload", first)
	if staged["complete"] != false || replayed["next_offset"] != float64(chunkBytes) {
		t.Fatalf("first chunk or replay: %v, %v", staged, replayed)
	}
	first["content_base64"] = encode([]byte("conflicting chunk"))
	callMCPTestTool(t, base, token, "stage_host_upload", first, true)
	batch := map[string]any{"directory": directory, "files": []map[string]any{{"name": "large.bin", "upload_id": id}}}
	callMCPTestTool(t, base, token, "upload_host_files", batch, true)

	second := map[string]any{"size": len(content), "offset": chunkBytes, "upload_id": id, "content_base64": encode(content[chunkBytes:])}
	otherClient := authorizeMCPTestClient(t, browser, base, mcpaccess.ScopeHostFilesWrite, http.StatusSeeOther)
	callMCPTestTool(t, base, otherClient, "stage_host_upload", second, true)
	refresh, err := http.PostForm(base+"/oauth/token", url.Values{
		"grant_type": {"refresh_token"}, "client_id": {grant.clientID}, "resource": {base + "/mcp"}, "refresh_token": {grant.refresh},
	})
	if err != nil {
		t.Fatal(err)
	}
	token = decodeMCPJSON(t, refresh, http.StatusOK)["access_token"].(string)
	if result := mcp("stage_host_upload", second); result["complete"] != true || result["next_offset"] != float64(len(content)) {
		t.Fatalf("did not complete upload after refresh: %v", result)
	}
	path := filepath.Join(directory, "large.bin")
	if err := os.WriteFile(path, []byte("old content"), 0o600); err != nil {
		t.Fatal(err)
	}
	callMCPTestTool(t, base, token, "upload_host_files", batch, true)
	batch["replace"] = true
	mcp("upload_host_files", batch)
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, content) {
		t.Fatalf("published upload is incorrect: size %d, error %v", len(got), err)
	}
	callMCPTestTool(t, base, token, "upload_host_files", batch, true)

	archive := mcp("download_host_files", map[string]any{"paths": []string{path}})
	if archive["eof"] != false {
		t.Fatal("incompressible test file did not require more than one archive chunk")
	}
	archiveID := archive["archive_id"].(string)
	part := map[string]any{"archive_id": archiveID, "offset": archive["next_offset"]}
	callMCPTestTool(t, base, otherClient, "download_host_files", part, true)
	var combined []byte
	for {
		data, err := base64.StdEncoding.DecodeString(archive["content_base64"].(string))
		if err != nil {
			t.Fatal(err)
		}
		combined = append(combined, data...)
		if archive["eof"] == true {
			break
		}
		if next := archive["next_offset"].(float64); next != float64(len(combined)) {
			t.Fatalf("archive chunk produced an incorrect cursor: %v", next)
		}
		archive = mcp("download_host_files", map[string]any{"archive_id": archiveID, "offset": len(combined)})
	}
	zipContents, err := zip.NewReader(bytes.NewReader(combined), int64(len(combined)))
	if err != nil {
		t.Fatal(err)
	}
	file, err := zipContents.Open("large.bin")
	if err != nil {
		t.Fatal(err)
	}
	got, err = io.ReadAll(file)
	_ = file.Close()
	if err != nil || !bytes.Equal(got, content) {
		t.Fatalf("archive file differs from upload: size %d, error %v", len(got), err)
	}

	textPath := filepath.Join(directory, "text.txt")
	if err := os.WriteFile(textPath, []byte("text"), 0o600); err != nil {
		t.Fatal(err)
	}
	edit := bytes.Repeat([]byte("text\n"), 160000)
	textUpload := mcp("stage_host_upload", map[string]any{"size": len(edit), "offset": 0, "content_base64": encode(edit[:chunkBytes])})
	mcp("stage_host_upload", map[string]any{"size": len(edit), "offset": chunkBytes, "upload_id": textUpload["upload_id"], "content_base64": encode(edit[chunkBytes:])})
	original := mcp("read_host_text", map[string]any{"path": textPath})
	callMCPTestTool(t, base, token, "save_host_text", map[string]any{"path": textPath, "digest": strings.Repeat("f", 64), "upload_id": textUpload["upload_id"]}, true)
	mcp("save_host_text", map[string]any{"path": textPath, "digest": original["digest"], "upload_id": textUpload["upload_id"]})
	got, err = os.ReadFile(textPath)
	if err != nil || !bytes.Equal(got, edit) {
		t.Fatalf("staged text save is incorrect: size %d, error %v", len(got), err)
	}
	return token
}

func listMCPTestTools(t *testing.T, base, token string) map[string]bool {
	t.Helper()
	result := sendMCPTestRequest(t, base, token, "tools/list", nil)
	tools := map[string]bool{}
	for _, tool := range result["tools"].([]any) {
		tools[tool.(map[string]any)["name"].(string)] = true
	}
	return tools
}

func callMCPTestTool(t *testing.T, base, token, name string, arguments any, wantError bool) map[string]any {
	t.Helper()
	if arguments == nil {
		arguments = map[string]any{}
	}
	result := sendMCPTestRequest(t, base, token, "tools/call", map[string]any{"name": "scriptboard." + name, "arguments": arguments})
	isError, _ := result["isError"].(bool)
	if isError != wantError {
		t.Fatalf("%s error=%t, expected %t: %v", name, isError, wantError, result)
	}
	output, _ := result["structuredContent"].(map[string]any)
	return output
}

func sendMCPTestRequest(t *testing.T, base, token, method string, params any) map[string]any {
	t.Helper()
	body := mustMCPJSON(t, map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	request, err := http.NewRequest(http.MethodPost, base+"/mcp", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Accept", "application/json, text/event-stream")
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("MCP-Protocol-Version", "2025-06-18")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	message := decodeMCPJSON(t, response, http.StatusOK)
	result, ok := message["result"].(map[string]any)
	if !ok {
		t.Fatalf("%s lacks a result: %v", method, message)
	}
	return result
}

func decodeMCPJSON(t *testing.T, response *http.Response, status int) map[string]any {
	t.Helper()
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != status {
		t.Fatalf("status=%d, expected %d, body=%s, err=%v", response.StatusCode, status, body, err)
	}
	var result map[string]any
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatalf("invalid JSON %s: %v", body, err)
	}
	return result
}

func mustMCPJSON(t *testing.T, value any) []byte {
	t.Helper()
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return body
}
