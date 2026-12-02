package remoteworkspace

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"strconv"
	"sync"
	"time"
)

var validRuleID = regexp.MustCompile("^[A-Z2-7]{26}$")

type Rule struct {
	CAPEM                                                                 string
	RunID                                                                 string
	ID, HostID, Name, Kind, Listen, Target, State, Bound, Failure, Scheme string
	Auto, SkipVerify                                                      bool
}
type forward struct {
	mu       sync.Mutex
	rule     Rule
	conn     *connection
	listener net.Listener
	ctx      context.Context
	cancel   context.CancelFunc
}

func readRule(row scanner) (Rule, error) {
	var r Rule
	var key, host, raw string
	if e := row.Scan(&key, &host, &raw); e != nil {
		return r, e
	}
	err := json.Unmarshal([]byte(raw), &r)
	r.ID = key
	r.HostID = host
	return r, err
}
func (s *Service) rule(ctx context.Context, key string) (Rule, error) {
	return readRule(s.db.QueryRowContext(ctx, "SELECT id,host_id,config FROM remote_rules WHERE id=?", key))
}
func (s *Service) ruleStatus(r *Rule) {
	r.State = "stopped"
	s.mu.Lock()
	f := s.running[r.ID]
	s.mu.Unlock()
	if f != nil {
		f.mu.Lock()
		r.RunID = f.rule.RunID
		r.State, r.Bound, r.Failure = f.rule.State, f.rule.Bound, f.rule.Failure
		f.mu.Unlock()
	}
}
func validEndpoint(addr string, allowZero bool) bool {
	host, p, err := net.SplitHostPort(addr)
	n, e := strconv.Atoi(p)
	return err == nil && e == nil && host != "" && n >= 0 && (n > 0 || allowZero) && n <= 65535
}
func (s *Service) saveRule(ctx context.Context, r Rule) (string, error) {
	if r.Name == "" {
		return "", errors.New("rule name required")
	}
	switch r.Kind {
	case "local", "reverse", "socks", "client", "web":
	default:
		return "", errors.New("unknown forwarding mode")
	}
	if r.Kind != "socks" && !validEndpoint(r.Target, false) {
		return "", errors.New("target must be host:port")
	}
	if r.Kind == "local" || r.Kind == "socks" || r.Kind == "reverse" {
		if !validEndpoint(r.Listen, true) {
			return "", errors.New("listen address must be host:port")
		}
		host, _, _ := net.SplitHostPort(r.Listen)
		if r.Kind != "reverse" && !net.ParseIP(host).IsLoopback() {
			return "", errors.New("service listener must use a loopback address")
		}
	}
	if r.Kind == "web" && r.Scheme != "http" && r.Scheme != "https" {
		return "", errors.New("select HTTP or HTTPS")
	}
	if r.ID == "" {
		r.ID = id()
	} else if !validRuleID.MatchString(r.ID) {
		return "", errors.New("invalid rule ID")
	}
	r.State = ""
	r.Failure = ""
	r.Bound = ""
	b, err := json.Marshal(r)
	if err != nil {
		return "", err
	}
	s.edit.Lock()
	defer s.edit.Unlock()
	_, err = s.db.ExecContext(ctx, "INSERT INTO remote_rules(id,host_id,config) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET host_id=excluded.host_id,config=excluded.config", r.ID, r.HostID, string(b))
	if err == nil {
		s.stopRule(r.ID)
	}
	return r.ID, err
}
func (s *Service) stopRule(key string) {
	s.mu.Lock()
	f := s.running[key]
	delete(s.running, key)
	s.mu.Unlock()
	if f != nil {
		f.stop()
	}
}
func (f *forward) stop() {
	f.cancel()
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.listener != nil {
		f.listener.Close()
	}
	if f.conn != nil {
		f.conn.Close()
	}
}
func (s *Service) startRule(ctx context.Context, key string) (Rule, error) {
	s.edit.Lock()
	defer s.edit.Unlock()
	r, err := s.rule(ctx, key)
	if err != nil {
		return r, err
	}
	s.stopRule(key)
	task, cancel := context.WithCancel(context.Background())
	f := &forward{ctx: task, cancel: cancel, rule: r}
	s.mu.Lock()
	s.running[key] = f
	s.mu.Unlock()
	err = s.bind(ctx, f)
	s.ruleStatus(&r)
	if err != nil && !r.Auto {
		return r, err
	}
	go func() {
		delay := time.Second
		for {
			f.mu.Lock()
			c := f.conn
			f.mu.Unlock()
			if c != nil {
				_ = c.Wait()
			}
			if f.ctx.Err() != nil {
				return
			}
			f.mu.Lock()
			if f.listener != nil {
				f.listener.Close()
			}
			if f.conn != nil {
				f.conn.Close()
			}
			f.conn = nil
			f.rule.State = "failed"
			if f.rule.Failure == "" {
				f.rule.Failure = "SSH connection closed"
			}
			f.mu.Unlock()
			if !r.Auto {
				return
			}
			select {
			case <-f.ctx.Done():
				return
			case <-time.After(delay):
			}
			if s.bind(f.ctx, f) == nil {
				delay = time.Second
			} else {
				delay = min(30*time.Second, delay*2)
			}
		}
	}()
	return r, nil
}
func (s *Service) bind(ctx context.Context, f *forward) error {
	f.mu.Lock()
	rule := f.rule
	f.mu.Unlock()
	c, _, err := s.connect(ctx, rule.HostID, false)
	var l net.Listener
	if err == nil {
		switch rule.Kind {
		case "reverse":
			l, err = c.Listen("tcp", rule.Listen)
		case "local", "socks":
			l, err = net.Listen("tcp", rule.Listen)
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ctx.Err() != nil {
		if l != nil {
			l.Close()
		}
		if c != nil {
			c.Close()
		}
		return f.ctx.Err()
	}
	if err != nil {
		if c != nil {
			c.Close()
		}
		f.rule.State = "failed"
		f.rule.Failure = err.Error()
		return err
	}
	f.conn = c
	f.listener = l
	f.rule.RunID = id()
	f.rule.State = "running"
	f.rule.Failure = ""
	if l != nil {
		f.rule.Bound = l.Addr().String()
		go acceptForward(f.ctx, l, c, rule)
	}
	return nil
}
func acceptForward(ctx context.Context, l net.Listener, c *connection, r Rule) {
	for {
		a, e := l.Accept()
		if e != nil {
			return
		}
		go func() {
			defer a.Close()
			var b net.Conn
			var err error
			dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			switch r.Kind {
			case "reverse":
				b, err = (&net.Dialer{}).DialContext(dialCtx, "tcp", r.Target)
			case "socks":
				var target string
				_ = a.SetDeadline(time.Now().Add(15 * time.Second))
				target, err = socksTarget(a)
				if err == nil {
					b, err = c.DialContext(dialCtx, "tcp", target)
					code := byte(0)
					if err != nil {
						code = 5
					}
					_, _ = a.Write([]byte{5, code, 0, 1, 0, 0, 0, 0, 0, 0})
				}
				_ = a.SetDeadline(time.Time{})
			default:
				b, err = c.DialContext(dialCtx, "tcp", r.Target)
			}
			if err == nil {
				defer b.Close()
				Relay(a, b)
			}
		}()
	}
}
func Relay(a, b net.Conn) {
	done := make(chan struct{}, 2)
	copyHalf := func(dst, src net.Conn) {
		_, _ = io.Copy(dst, src)
		if w, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = w.CloseWrite()
		} else {
			dst.Close()
		}
		done <- struct{}{}
	}
	go copyHalf(a, b)
	go copyHalf(b, a)
	<-done
	<-done
}
func socksTarget(c net.Conn) (string, error) {
	var h [4]byte
	if _, err := io.ReadFull(c, h[:2]); err != nil || h[0] != 5 {
		return "", errors.New("SOCKS5 required")
	}
	methods := make([]byte, h[1])
	if _, err := io.ReadFull(c, methods); err != nil {
		return "", err
	}
	ok := false
	for _, v := range methods {
		if v == 0 {
			ok = true
		}
	}
	if !ok {
		c.Write([]byte{5, 255})
		return "", errors.New("unsupported SOCKS authentication")
	}
	if _, err := c.Write([]byte{5, 0}); err != nil {
		return "", err
	}
	if _, err := io.ReadFull(c, h[:]); err != nil || h[0] != 5 || h[1] != 1 {
		return "", errors.New("SOCKS CONNECT required")
	}
	n := 0
	switch h[3] {
	case 1:
		n = 4
	case 4:
		n = 16
	case 3:
		if _, e := io.ReadFull(c, h[:1]); e != nil {
			return "", e
		}
		n = int(h[0])
	default:
		return "", errors.New("unsupported address type")
	}
	addr := make([]byte, n)
	if _, e := io.ReadFull(c, addr); e != nil {
		return "", e
	}
	port := make([]byte, 2)
	if _, e := io.ReadFull(c, port); e != nil {
		return "", e
	}
	host := string(addr)
	if h[3] != 3 {
		host = net.IP(addr).String()
	}
	return net.JoinHostPort(host, fmt.Sprint(binary.BigEndian.Uint16(port))), nil
}
func (s *Service) OpenRule(ctx context.Context, key, runID string) (net.Conn, error) {
	s.mu.Lock()
	f := s.running[key]
	s.mu.Unlock()
	if f == nil {
		return nil, errors.New("forward is stopped")
	}
	f.mu.Lock()
	c, r := f.conn, f.rule
	f.mu.Unlock()
	if c == nil || runID == "" || r.RunID != runID || (r.Kind != "client" && r.Kind != "web") {
		return nil, errors.New("forward unavailable")
	}
	return c.DialContext(ctx, "tcp", r.Target)
}
