package remoteworkspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

type connection struct {
	release func()
	*ssh.Client
	parents []*ssh.Client
	hosts   map[string]bool
}

func (c *connection) Close() {
	if c.release != nil {
		c.release()
		return
	}
	c.Client.Close()
	for i := len(c.parents) - 1; i >= 0; i-- {
		c.parents[i].Close()
	}
}
func (s *Service) connect(ctx context.Context, key string, probe bool) (result *connection, fingerprint string, err error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var chain []Host
	seen := map[string]bool{}
	for key != "" {
		if seen[key] || len(chain) >= 9 {
			return nil, "", errors.New("invalid SSH jump chain")
		}
		seen[key] = true
		h, e := s.host(ctx, key)
		if e != nil {
			return nil, "", e
		}
		if h.Disabled {
			return nil, "", errors.New("host is disabled")
		}
		chain = append(chain, h)
		key = h.Jump
	}
	if len(chain) == 0 {
		return nil, "", errors.New("select a host")
	}
	var clients []*ssh.Client
	defer func() {
		if result == nil {
			for _, c := range clients {
				c.Close()
			}
		}
	}()
	for i := len(chain) - 1; i >= 0; i-- {
		h := chain[i]
		probing := probe && i == 0
		cfg := &ssh.ClientConfig{User: h.Login, HostKeyCallback: func(_ string, _ net.Addr, pub ssh.PublicKey) error {
			actual := ssh.FingerprintSHA256(pub)
			if probing {
				fingerprint = actual
				return errors.New("fingerprint received")
			}
			if actual != h.Fingerprint {
				return fmt.Errorf("SSH host fingerprint needs confirmation: %s", actual)
			}
			return nil
		}}
		if !probing && h.Identity != "" {
			var sealed []byte
			if err = s.db.QueryRowContext(ctx, "SELECT secret FROM remote_identities WHERE id=?", h.Identity).Scan(&sealed); err != nil {
				return nil, "", err
			}
			raw, e := s.vault.Unseal("remote-ssh:"+h.Identity, sealed)
			if e != nil {
				return nil, "", e
			}
			var c Credential
			e = json.Unmarshal(raw, &c)
			clear(raw)
			if e != nil {
				return nil, "", e
			}
			if c.PrivateKey != "" {
				var signer ssh.Signer
				if c.Passphrase != "" {
					signer, e = ssh.ParsePrivateKeyWithPassphrase([]byte(c.PrivateKey), []byte(c.Passphrase))
				} else {
					signer, e = ssh.ParsePrivateKey([]byte(c.PrivateKey))
				}
				if e != nil {
					return nil, "", e
				}
				cfg.Auth = append(cfg.Auth, ssh.PublicKeys(signer))
			}
			if c.Password != "" {
				cfg.Auth = append(cfg.Auth, ssh.Password(c.Password))
			}
		}
		var raw net.Conn
		if len(clients) == 0 {
			raw, err = (&net.Dialer{}).DialContext(ctx, "tcp", address(h))
		} else {
			raw, err = clients[len(clients)-1].DialContext(ctx, "tcp", address(h))
		}
		if err != nil {
			return nil, "", err
		}
		stop := context.AfterFunc(ctx, func() { raw.Close() })
		wire, ch, req, e := ssh.NewClientConn(raw, address(h), cfg)
		stop()
		if e != nil {
			raw.Close()
			if probing && fingerprint != "" {
				return nil, fingerprint, nil
			}
			return nil, "", e
		}
		clients = append(clients, ssh.NewClient(wire, ch, req))
	}
	return &connection{Client: clients[len(clients)-1], parents: clients[:len(clients)-1], hosts: seen}, fingerprint, nil
}

type terminal struct {
	mu          sync.Mutex
	owner, host string
	conn        *connection
	session     *ssh.Session
	input       io.WriteCloser
	output      []byte
	offset      int64
	ended       bool
	last        time.Time
	signal      chan struct{}
}

func (t *terminal) notify() { close(t.signal); t.signal = make(chan struct{}) }
func (t *terminal) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.output = append(t.output, p...)
	const limit = 256 << 10
	if n := len(t.output) - limit; n > 0 {
		t.offset += int64(n)
		t.output = append([]byte(nil), t.output[n:]...)
	}
	t.notify()
	return len(p), nil
}
func (s *Service) openTerminal(ctx context.Context, owner, key string, cols, rows int) (string, error) {
	s.edit.Lock()
	defer s.edit.Unlock()
	c, _, err := s.connect(ctx, key, false)
	if err != nil {
		return "", err
	}
	session, err := c.NewSession()
	if err != nil {
		c.Close()
		return "", err
	}
	t := &terminal{owner: owner, host: key, conn: c, session: session, last: time.Now(), signal: make(chan struct{})}
	session.Stdout = t
	session.Stderr = t
	t.input, err = session.StdinPipe()
	cols, rows = dimensions(cols, rows)
	if err == nil {
		err = session.RequestPty("xterm-256color", rows, cols, ssh.TerminalModes{ssh.ECHO: 1})
	}
	if err == nil {
		err = session.Shell()
	}
	if err != nil {
		c.Close()
		return "", err
	}
	keyID := id()
	s.mu.Lock()
	s.sessions[keyID] = t
	s.mu.Unlock()
	s.used(ctx, key)
	go func() {
		_ = session.Wait()
		t.mu.Lock()
		t.ended = true
		t.notify()
		t.mu.Unlock()
		c.Close()
	}()
	return keyID, nil
}
func dimensions(cols, rows int) (int, int) {
	if cols <= 0 {
		cols = 80
	}
	if rows <= 0 {
		rows = 24
	}
	return min(cols, 600), min(rows, 300)
}

type Output struct {
	Data         []byte
	Offset, Next int64
	Ended        bool
}

func (s *Service) terminalAction(ctx context.Context, user string, r Request) (any, error) {
	s.mu.Lock()
	t := s.sessions[r.ID]
	s.mu.Unlock()
	if t == nil || t.owner != user {
		return nil, errors.New("terminal session has expired")
	}
	t.mu.Lock()
	t.last = time.Now()
	t.mu.Unlock()
	switch r.Action {
	case "terminal.input":
		_, err := t.input.Write(r.Data)
		return nil, err
	case "terminal.resize":
		c, h := dimensions(r.Cols, r.Rows)
		return nil, t.session.WindowChange(h, c)
	case "terminal.close":
		s.mu.Lock()
		delete(s.sessions, r.ID)
		s.mu.Unlock()
		t.conn.Close()
		return nil, nil
	}
	t.mu.Lock()
	if !t.ended && r.Offset == t.offset+int64(len(t.output)) {
		signal := t.signal
		t.mu.Unlock()
		select {
		case <-signal:
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(2 * time.Second):
		}
		t.mu.Lock()
	}
	defer t.mu.Unlock()
	start := max(t.offset, min(r.Offset, t.offset+int64(len(t.output))))
	data := append([]byte(nil), t.output[start-t.offset:]...)
	return Output{data, start, start + int64(len(data)), t.ended}, nil
}
