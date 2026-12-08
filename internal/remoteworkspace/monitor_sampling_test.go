package remoteworkspace

import (
	"context"
	"crypto/ed25519"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"net"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	_ "modernc.org/sqlite"

	"scriptboard/internal/secretstore"
)

type samplingSSHServer struct {
	host      Host
	logins    chan *ssh.ServerConn
	execs     atomic.Int32
	stallNext atomic.Bool
}

func newSamplingSSHServer(t *testing.T) *samplingSSHServer {
	t.Helper()
	_, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	addr := listener.Addr().(*net.TCPAddr)
	server := &samplingSSHServer{
		host:   Host{ID: id(), Name: "test SSH", Address: addr.IP.String(), Port: addr.Port, Login: "sampler", Fingerprint: ssh.FingerprintSHA256(signer.PublicKey())},
		logins: make(chan *ssh.ServerConn, 10),
	}
	config := &ssh.ServerConfig{PasswordCallback: func(_ ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
		if string(password) != "test-password" && string(password) != "rotated-password" {
			return nil, errors.New("invalid test password")
		}
		return nil, nil
	}}
	config.AddHostKey(signer)
	go func() {
		for {
			raw, err := listener.Accept()
			if err != nil {
				return
			}
			go server.serve(raw, config)
		}
	}()
	return server
}

func (server *samplingSSHServer) serve(raw net.Conn, cfg *ssh.ServerConfig) {
	defer raw.Close()
	conn, channels, requests, err := ssh.NewServerConn(raw, cfg)
	if err != nil {
		return
	}
	defer conn.Close()
	server.logins <- conn
	go ssh.DiscardRequests(requests)
	for ch := range channels {
		switch ch.ChannelType() {
		case "session":
			go server.exec(ch)
		case "direct-tcpip":
			go forwardTestSSH(ch)
		default:
			_ = ch.Reject(ssh.UnknownChannelType, "unsupported test channel")
		}
	}
}

func (server *samplingSSHServer) exec(request ssh.NewChannel) {
	ch, requests, err := request.Accept()
	if err != nil {
		return
	}
	defer ch.Close()
	for req := range requests {
		if req.Type != "exec" {
			_ = req.Reply(false, nil)
			continue
		}
		server.execs.Add(1)
		_ = req.Reply(true, nil)
		if server.stallNext.Swap(false) {
			for range requests {
			}
			return
		}
		_, _ = io.WriteString(ch, "12 34 56 78 90")
		_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{}))
		return
	}
}

func forwardTestSSH(request ssh.NewChannel) {
	var target struct {
		Host       string
		Port       uint32
		Origin     string
		OriginPort uint32
	}
	if err := ssh.Unmarshal(request.ExtraData(), &target); err != nil || target.Host != "127.0.0.1" {
		_ = request.Reject(ssh.Prohibited, "expected a local test address")
		return
	}
	dst, err := net.DialTimeout("tcp", address(Host{Address: target.Host, Port: int(target.Port)}), time.Second)
	if err != nil {
		_ = request.Reject(ssh.ConnectionFailed, "test target unavailable")
		return
	}
	defer dst.Close()
	ch, requests, err := request.Accept()
	if err != nil {
		return
	}
	defer ch.Close()
	go ssh.DiscardRequests(requests)
	go func() {
		_, _ = io.Copy(dst, ch)
		_ = dst.Close()
	}()
	_, _ = io.Copy(ch, dst)
}

func newSamplingService(t *testing.T) *Service {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "sampling.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	for _, stmt := range SchemaStatements {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	vault, err := secretstore.New(filepath.Join(t.TempDir(), "state"))
	if err != nil {
		t.Fatal(err)
	}
	s := New(db, vault)
	t.Cleanup(s.Close)
	return s
}

func waitForSampling(t *testing.T, description string, ready func() bool) {
	t.Helper()
	deadline := time.After(4 * time.Second)
	tick := time.NewTicker(time.Millisecond)
	defer tick.Stop()
	for !ready() {
		select {
		case <-tick.C:
		case <-deadline:
			t.Fatalf("waiting for %s", description)
		}
	}
}

func (server *samplingSSHServer) login(t *testing.T) *ssh.ServerConn {
	t.Helper()
	select {
	case conn := <-server.logins:
		return conn
	case <-time.After(4 * time.Second):
		t.Fatal("expected an SSH authentication")
		return nil
	}
}

func TestSamplingIntervalPersistsAndSupportsLegacyOptions(t *testing.T) {
	s := newSamplingService(t)
	ctx := t.Context()
	key, err := s.saveHost(ctx, Host{Name: "test", Address: "127.0.0.1", Port: 22, Login: "sampler"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.prefer(ctx, "@monitor", key, `{"Enabled":false,"CPU":80}`); err != nil {
		t.Fatal(err)
	}
	request := Request{Action: "monitor.config", HostID: key}
	s.Start()
	waitForSampling(t, "legacy monitor options", func() bool {
		got, err := s.Do(ctx, "test", request)
		return err == nil && got == (MonitorOptions{CPU: 80, IntervalSeconds: defaultSampleInterval})
	})
	set := Request{Action: "monitor.configure", HostID: key, Monitor: MonitorOptions{IntervalSeconds: 47}}
	if got, err := s.Do(ctx, "test", set); err != nil || got != set.Monitor {
		t.Fatalf("save interval: %v, %v", got, err)
	}
	restarted := New(s.db, s.vault)
	t.Cleanup(restarted.Close)
	restarted.Start()
	waitForSampling(t, "persisted monitor options", func() bool {
		got, err := restarted.Do(ctx, "test", request)
		return err == nil && got == set.Monitor
	})
	for _, interval := range []int{minSampleInterval - 1, maxSampleInterval + 1} {
		invalid := set
		invalid.Monitor.IntervalSeconds = interval
		if _, err := s.Do(ctx, "test", invalid); err == nil {
			t.Fatalf("accepted invalid interval %d", interval)
		}
	}
}

func TestSamplingReusesSSHAndReopensAfterRouteChanges(t *testing.T) {
	s := newSamplingService(t)
	target, jump := newSamplingSSHServer(t), newSamplingSSHServer(t)
	ctx := t.Context()
	identity, err := s.saveIdentity(ctx, Identity{Name: "test"}, Credential{Password: "test-password"}, false)
	if err != nil {
		t.Fatal(err)
	}
	jump.host.Identity, err = s.saveIdentity(ctx, Identity{Name: "jump"}, Credential{Password: "test-password"}, false)
	if err != nil {
		t.Fatal(err)
	}
	target.host.Identity, target.host.Jump = identity, jump.host.ID
	for _, host := range []Host{jump.host, target.host} {
		if _, err := s.saveHost(ctx, host); err != nil {
			t.Fatal(err)
		}
	}
	opt := MonitorOptions{Enabled: true, IntervalSeconds: minSampleInterval}
	request := Request{Action: "monitor.configure", HostID: target.host.ID, Monitor: opt}
	if _, err := s.Do(ctx, "test", request); err != nil {
		t.Fatal(err)
	}

	// A silent SSH peer must not hold up healthy hosts or acquire a second sample slot.
	slow, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = slow.Close() })
	quiet := Host{Name: "slow", Address: "127.0.0.1", Port: slow.Addr().(*net.TCPAddr).Port, Login: "sampler"}
	slowID, err := s.saveHost(ctx, quiet)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(ctx, "test", Request{Action: "monitor.configure", HostID: slowID, Monitor: opt}); err != nil {
		t.Fatal(err)
	}

	now := time.Now()
	key := target.host.ID
	schedule := func(at time.Time, count uint64) {
		t.Helper()
		s.scheduleSamples(s.life, at)
		waitForSampling(t, "sample completion", func() bool {
			s.mu.Lock()
			defer s.mu.Unlock()
			return s.samples[key].sequence >= count
		})
		s.mu.Lock()
		sample := s.samples[key].tail(1)[0]
		s.mu.Unlock()
		if sample.Error != "" || sample.CPU != 12 || sample.Time != at.Unix() {
			t.Fatalf("unexpected sample: %+v", sample)
		}
	}
	schedule(now, 1)
	jump.login(t)
	targetConn := target.login(t)
	s.scheduleSamples(s.life, now.Add(time.Second))
	s.mu.Lock()
	next := s.samples[key].Next
	active := s.monitorActive
	s.mu.Unlock()
	if !next.Equal(now.Add(5*time.Second)) || active != 1 {
		t.Fatalf("next sample: %v, active samples: %d", next, active)
	}

	schedule(next, 2)
	if len(jump.logins) != 0 || len(target.logins) != 0 || target.execs.Load() != 2 {
		t.Fatal("second exec should reuse the authenticated jump chain")
	}
	if err := targetConn.Close(); err != nil {
		t.Fatal(err)
	}
	waitForSampling(t, "disconnected transport removal", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.samples[key].conn == nil
	})
	schedule(next.Add(5*time.Second), 3)
	jump.login(t)
	target.login(t)

	// Updating a credential used by the jump chain revokes the cached transport.
	if _, err := s.saveIdentity(ctx, Identity{ID: jump.host.Identity}, Credential{Password: "rotated-password"}, true); err != nil {
		t.Fatal(err)
	}
	schedule(next.Add(6*time.Second), 4)
	jump.login(t)
	target.login(t)

	// A command that stalls can time out without disconnecting another SSH consumer.
	other, err := s.borrow(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	jump.login(t)
	target.login(t)
	s.mu.Lock()
	monitorConn := s.samples[key].conn
	s.mu.Unlock()
	target.stallNext.Store(true)
	timeout, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	if _, err := runSSHCommand(timeout, monitorConn, linuxMetrics); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("sample timeout: %v", err)
	}
	if target.stallNext.Load() {
		t.Fatal("server did not receive the stalled exec")
	}
	if out, err := runSSHCommand(ctx, other, "test"); err != nil || out != "12 34 56 78 90" {
		t.Fatalf("unrelated channel after sample timeout: %q, %v", out, err)
	}
	waitForSampling(t, "timed-out transport removal", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.samples[key].conn == nil
	})
	schedule(next.Add(11*time.Second), 5)
	jump.login(t)
	activeConn := target.login(t)
	request.Monitor.Enabled = false
	if _, err := s.Do(ctx, "test", request); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	connectionReleased := s.samples[key].conn == nil
	s.mu.Unlock()
	if !connectionReleased {
		t.Fatal("disabling monitoring left a transport open")
	}
	closed := make(chan struct{})
	go func() {
		_ = activeConn.Wait()
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(4 * time.Second):
		t.Fatal("disabling monitoring did not disconnect the SSH server")
	}
}

type pendingMonitorConnection struct {
	entered, canceled, release chan struct{}
}

func (p pendingMonitorConnection) Driver() driver.Driver { return nil }
func (p pendingMonitorConnection) Connect(ctx context.Context) (driver.Conn, error) {
	close(p.entered)
	<-ctx.Done()
	close(p.canceled)
	<-p.release
	return nil, ctx.Err()
}

func TestCloseWaitsForMonitorDatabaseRead(t *testing.T) {
	conn := pendingMonitorConnection{make(chan struct{}), make(chan struct{}), make(chan struct{})}
	db := sql.OpenDB(conn)
	defer db.Close()
	s := New(db, nil)
	s.Start()
	<-conn.entered
	closed := make(chan struct{})
	go func() { s.Close(); close(closed) }()
	<-conn.canceled
	select {
	case <-closed:
		close(conn.release)
		t.Fatal("Close returned before the canceled database read released its connection")
	case <-time.After(20 * time.Millisecond):
	}
	close(conn.release)
	select {
	case <-closed:
	case <-time.After(3 * time.Second):
		t.Fatal("monitor did not finish shutting down")
	}
}
