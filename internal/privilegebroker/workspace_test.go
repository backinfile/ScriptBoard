package privilegebroker

import (
	"context"
	"database/sql"
	"encoding/json"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
	"scriptboard/internal/remoteworkspace"
)

// Exercise the JSONL-to-stream transition on a real socket. A held update
// lease prevents new work until the Web process releases its connection.
func TestWorkspaceMaintenanceLeaseAndImport(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "workspace.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range append(append([]string{}, remoteworkspace.SchemaStatements...), "CREATE TABLE mysql_operations(phase TEXT)", "CREATE TABLE file_operations(phase TEXT)") {
		if _, err = db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	service := remoteworkspace.New(db, nil)
	defer service.Close()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(ServerOptions{Listener: listener, Workspace: service, VerifyPeer: func(net.Conn) error { return nil }, Authorizer: &fixtureAuthorizer{actor: Actor{UserID: "user", Role: "administrator"}}, Executor: &fixtureExecutor{}})
	if err != nil {
		t.Fatal(err)
	}
	server.Start()
	defer server.Close()
	client := NewClient(ClientOptions{Dial: func(ctx context.Context) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", listener.Addr().String())
	}})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	token := strings.Repeat("a", 24)
	importHosts := remoteworkspace.Request{Action: "host.import", Name: "ops", Value: "Host app\n HostName localhost\n ProxyJump hop\nHost hop\n HostName localhost"}
	if _, err = client.Workspace(ctx, token, importHosts); err != nil {
		t.Fatal(err)
	}
	importHosts.Value += "\nHost bad\n Port 70000"
	if _, err = client.Workspace(ctx, token, importHosts); err == nil {
		t.Fatal("invalid import succeeded")
	}
	b, err := client.Workspace(ctx, token, remoteworkspace.Request{Action: "catalog"})
	if err != nil {
		t.Fatal(err)
	}
	var c remoteworkspace.Catalog
	if json.Unmarshal(b, &c) != nil || len(c.Hosts) != 2 || c.Hosts[0].Jump != c.Hosts[1].ID {
		t.Fatal("import did not preserve the existing jump chain")
	}
	lease, err := client.HoldWorkspaceMaintenance(ctx, token)
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Close()
	if finish, e := service.Writes.Begin(); e == nil {
		finish()
		t.Fatal("maintenance admitted a write")
	}
	lease.Close()
	for {
		if finish, e := service.Writes.Begin(); e == nil {
			finish()
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("closing the pipe did not release maintenance")
		case <-time.After(time.Millisecond):
		}
	}
}
