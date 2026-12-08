package privilegebroker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestOperationFailureResponseReturnsRedactedCauseAndLogsContext(t *testing.T) {
	var diagnostics bytes.Buffer
	server := &Server{errorLogger: log.New(&diagnostics, "", 0)}
	request := wireRequest{RequestID: "failure-request", Operation: operationRedisOverview}
	response := server.operationFailureResponse(request, "redis", "redis_failed", "Redis operation failed", errors.New("dial tcp 127.0.0.1:6379: token=secret-value"))
	if response.ErrorCode != "redis_failed" || !strings.Contains(response.Message, "dial tcp 127.0.0.1:6379") {
		t.Fatalf("operation failure response = %#v", response)
	}
	if strings.Contains(response.Message, "secret-value") || !strings.Contains(response.Message, "token=[REDACTED]") {
		t.Fatalf("operation failure response was not redacted: %#v", response)
	}
	logged := diagnostics.String()
	for _, expected := range []string{`request_id="failure-request"`, `operation="redis_overview"`, `component="redis"`, `error_code="redis_failed"`, "dial tcp 127.0.0.1:6379", "token=[REDACTED]"} {
		if !strings.Contains(logged, expected) {
			t.Fatalf("operation failure log missing %q: %s", expected, logged)
		}
	}
	if strings.Contains(logged, "secret-value") {
		t.Fatalf("operation failure log exposed secret: %s", logged)
	}
}

func TestCapabilityIsSingleUseAndBoundToExactParameters(t *testing.T) {
	authorizer := &fixtureAuthorizer{actor: Actor{UserID: "user-1", Username: "admin", Role: "administrator"}}
	executor := &fixtureExecutor{}
	server, client := brokerFixture(t, authorizer, executor)
	defer server.Close()

	ctx := WithAuthorization(context.Background(), Authorization{SessionToken: "session-token-fixture-0123456789", RequestID: "request-1"})
	parameters := json.RawMessage(`{"id":"firewall-rule-1","enabled":true}`)
	capability, binding, err := client.authorize(ctx, ActionWindowsFirewallSet, "firewall-rule-1", "revision-1", parameters)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.execute(ctx, capability, binding, json.RawMessage(`{"id":"firewall-rule-1","enabled":false}`)); err == nil {
		t.Fatal("capability accepted modified parameters")
	}
	if executor.calls != 0 {
		t.Fatalf("executor calls=%d after parameter substitution", executor.calls)
	}
	if _, err := client.execute(ctx, capability, binding, parameters); err == nil {
		t.Fatal("consumed capability was replayed")
	}
}

func TestAuthorizedCapabilityExecutesExactlyOnce(t *testing.T) {
	authorizer := &fixtureAuthorizer{actor: Actor{UserID: "user-1", Username: "admin", Role: "administrator"}}
	executor := &fixtureExecutor{}
	server, client := brokerFixture(t, authorizer, executor)
	defer server.Close()

	ctx := WithAuthorization(context.Background(), Authorization{SessionToken: "session-token-fixture-0123456789", RequestID: "request-2"})
	parameters := json.RawMessage(`{"id":"firewall-rule-1","enabled":true}`)
	if err := client.Invoke(ctx, ActionWindowsFirewallSet, "firewall-rule-1", "revision-1", parameters); err != nil {
		t.Fatal(err)
	}
	if authorizer.calls != 1 || executor.calls != 1 || executor.action != ActionWindowsFirewallSet || string(executor.parameters) != string(parameters) {
		t.Fatalf("authorizer=%d executor=%d action=%q parameters=%s", authorizer.calls, executor.calls, executor.action, executor.parameters)
	}
}

func TestAuthorizationFailureNeverCreatesCapability(t *testing.T) {
	authorizer := &fixtureAuthorizer{err: errors.New("step-up expired")}
	executor := &fixtureExecutor{}
	server, client := brokerFixture(t, authorizer, executor)
	defer server.Close()

	ctx := WithAuthorization(context.Background(), Authorization{SessionToken: "session-token-fixture-0123456789", RequestID: "request-3"})
	err := client.Invoke(ctx, ActionWindowsFirewallDelete, "firewall-rule-1", "revision-1", json.RawMessage(`{"id":"firewall-rule-1"}`))
	if err == nil || executor.calls != 0 {
		t.Fatalf("authorization error=%v executor calls=%d", err, executor.calls)
	}
}

func TestProtocolRejectsDuplicateKeys(t *testing.T) {
	record := `{"version":1,"version":1,"operation":"authorize"}` + "\n"
	if _, err := readWireRequest(strings.NewReader(record)); err == nil {
		t.Fatal("protocol accepted duplicate JSON keys")
	}
}

func TestClientPreservesContextDeadlineWhenBrokerResponseIsInterrupted(t *testing.T) {
	clientSide, brokerSide := net.Pipe()
	defer brokerSide.Close()
	client := NewClient(ClientOptions{Dial: func(context.Context) (net.Conn, error) { return clientSide, nil }})
	go func() {
		var request wireRequest
		_ = json.NewDecoder(brokerSide).Decode(&request)
		var probe [1]byte
		_, _ = brokerSide.Read(probe[:])
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	_, err := client.call(ctx, wireRequest{Version: ProtocolVersion, Operation: operationRedisOverview, RequestID: "redis-timeout"})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("broker timeout error = %v, want context deadline exceeded", err)
	}
	if strings.Contains(err.Error(), "bounded JSONL record is invalid") {
		t.Fatalf("broker timeout leaked framing error: %v", err)
	}
}

func brokerFixture(t *testing.T, authorizer Authorizer, executor Executor) (*Server, *Client) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(ServerOptions{
		Listener: listener, Authorizer: authorizer, Executor: executor,
		VerifyPeer: func(net.Conn) error { return nil }, Now: time.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	server.Start()
	client := NewClient(ClientOptions{Dial: func(ctx context.Context) (net.Conn, error) {
		var dialer net.Dialer
		return dialer.DialContext(ctx, "tcp", listener.Addr().String())
	}})
	return server, client
}

type fixtureAuthorizer struct {
	actor Actor
	err   error
	calls int
}

func (fixture *fixtureAuthorizer) Authorize(_ context.Context, request AuthorizationRequest) (Actor, error) {
	fixture.calls++
	if fixture.err != nil {
		return Actor{}, fixture.err
	}
	return fixture.actor, nil
}

func (fixture *fixtureAuthorizer) AuthorizeSession(ctx context.Context, request AuthorizationRequest) (Actor, error) {
	return fixture.Authorize(ctx, request)
}

type fixtureExecutor struct {
	mu         sync.Mutex
	calls      int
	action     Action
	parameters json.RawMessage
}

func (fixture *fixtureExecutor) Execute(_ context.Context, request ExecutionRequest) error {
	fixture.mu.Lock()
	defer fixture.mu.Unlock()
	fixture.calls++
	fixture.action = request.Action
	fixture.parameters = append(json.RawMessage(nil), request.Parameters...)
	return nil
}

func TestResponseKeyScanMatchesWireChecks(t *testing.T) {
	for _, record := range []string{
		`{"a":[{},1,[null],{"pid":1},{"pid":2}]}`,
		`{"a":1,"\u0061":2}`, `[{"outer":{"x":1,"x":2}}]`,
		`{"a":"x","b":null}`, `{"a":1e400}`, `{"a":true} []`, `{"a":[`,
	} {
		want := rejectDuplicateJSONKeys([]byte(record))
		got := validateResponseKeys([]byte(record))
		if (want == nil) != (got == nil) {
			t.Fatalf("record %s: old=%v new=%v", record, want, got)
		}
	}
	for _, record := range []string{`{"unexpected":1}` + "\n", `{"status":"ok"} []` + "\n", `{"status":`, strings.Repeat(" ", MaxResponseBytes+1) + "\n"} {
		if _, err := readWireResponse(strings.NewReader(record)); err == nil {
			t.Fatal("accepted invalid wire response")
		}
	}
}
