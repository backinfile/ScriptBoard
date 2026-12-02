package web

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	rw "scriptboard/internal/remoteworkspace"
)

type remoteGrant struct {
	CAPEM                                            string
	Token, Rule, Kind, Domain, Target, Scheme, RunID string
	Insecure                                         bool
	Expires                                          time.Time
}
type remoteAccessStore struct {
	mu     sync.Mutex
	grants map[string]remoteGrant
}

func (s *remoteAccessStore) put(g remoteGrant) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.grants == nil {
		s.grants = map[string]remoteGrant{}
	}
	for k, v := range s.grants {
		if time.Now().After(v.Expires) {
			delete(s.grants, k)
		}
	}
	key := rand.Text()
	s.grants[key] = g
	return key
}
func (s *remoteAccessStore) get(key, kind, host string, consume bool) (remoteGrant, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, ok := s.grants[key]
	if !ok || g.Kind != kind || !strings.EqualFold(g.Domain, host) || time.Now().After(g.Expires) {
		return remoteGrant{}, false
	}
	if consume {
		delete(s.grants, key)
	}
	return g, true
}
func forwardBase(r *http.Request) *url.URL {
	base := strings.TrimRight(os.Getenv("SCRIPTBOARD_FORWARD_BASE_URL"), "/")
	if base == "" {
		h := (&url.URL{Host: r.Host}).Hostname()
		if h != "localhost" && net.ParseIP(h).IsLoopback() == false && !strings.HasSuffix(h, ".localhost") {
			return nil
		}
		scheme := "http"
		if isSecureRequest(r) {
			scheme = "https"
		}
		_, port, _ := net.SplitHostPort(r.Host)
		base = scheme + "://localhost"
		if port != "" {
			base += ":" + port
		}
	}
	u, e := url.Parse(base)
	if e != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Path != "" {
		return nil
	}
	return u
}
func (a *App) workspaceAccess(w http.ResponseWriter, r *http.Request) {
	if !validSessionCSRFValue(r, r.Header.Get("X-CSRF-Token")) {
		http.Error(w, "invalid CSRF token", 403)
		return
	}
	current := r.Context().Value(sessionContextKey).(session)
	var input struct{ ID string }
	if json.NewDecoder(r.Body).Decode(&input) != nil {
		http.Error(w, "invalid rule", 400)
		return
	}
	raw, e := a.workspaceCall(r.Context(), current, rw.Request{Action: "catalog"})
	var catalog rw.Catalog
	if e != nil || json.Unmarshal(raw, &catalog) != nil {
		http.Error(w, "workspace unavailable", 503)
		return
	}
	for _, rule := range catalog.Rules {
		if rule.ID != input.ID || rule.State != "running" {
			continue
		}
		g := remoteGrant{CAPEM: rule.CAPEM, Token: current.rawToken, Rule: rule.ID, RunID: rule.RunID, Target: rule.Target, Scheme: rule.Scheme, Insecure: rule.SkipVerify, Expires: time.Now().Add(time.Hour)}
		var location string
		switch rule.Kind {
		case "client":
			g.Kind = "client"
			g.Domain = r.Host
			scheme := "ws"
			if isSecureRequest(r) {
				scheme = "wss"
			}
			location = scheme + "://" + r.Host + "/remote/client"
		case "web":
			base := forwardBase(r)
			if base == nil {
				http.Error(w, "configure SCRIPTBOARD_FORWARD_BASE_URL for forwarded sites", 409)
				return
			}
			g.Kind = "entry"
			g.Domain = strings.ToLower(rule.ID) + "." + base.Host
			g.Expires = time.Now().Add(time.Minute)
			location = base.Scheme + "://" + g.Domain + "/.scriptboard/access"
		default:
			http.Error(w, "this rule uses its listening address", 400)
			return
		}
		key := a.remoteAccess.put(g)
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		if rule.Kind == "web" {
			location += "?ticket=" + url.QueryEscape(key)
			key = ""
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"url": location, "ticket": key})
		return
	}
	http.Error(w, "start the forwarding rule first", 409)
}
func (a *App) grantSession(r *http.Request, g remoteGrant) (session, bool) {
	check := r.Clone(r.Context())
	check.Header.Del("Cookie")
	check.AddCookie(&http.Cookie{Name: sessionCookieName, Value: g.Token})
	v, _, ok := a.loadSession(check)
	v.rawToken = g.Token
	return v, ok && (v.role == "administrator" || v.role == "maintainer")
}
func (a *App) forwardSessionContext(r *http.Request, user session, g remoteGrant) (context.Context, func()) {
	ctx, cancel := context.WithDeadline(r.Context(), g.Expires)
	id := a.registerAuthenticatedRequest(user.userID, cancel)
	if _, valid := a.grantSession(r, g); !valid {
		cancel()
	}
	return ctx, func() { a.unregisterAuthenticatedRequest(user.userID, id); cancel() }
}
func (a *App) workspaceClient(w http.ResponseWriter, r *http.Request) {
	g, ok := a.remoteAccess.get(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), "client", r.Host, false)
	current, valid := a.grantSession(r, g)
	if !ok || !valid {
		http.Error(w, "invalid forwarding ticket", 403)
		return
	}
	ctx, done := a.forwardSessionContext(r, current, g)
	defer done()
	conn, e := a.openRule(ctx, current, g.Rule, g.RunID)
	if e != nil {
		http.Error(w, e.Error(), 502)
		return
	}
	ws, e := remoteUpgrade.Upgrade(w, r, nil)
	if e != nil {
		conn.Close()
		return
	}
	relaySocket(ctx, ws, conn)
}
func (a *App) serveForwardOrigin(w http.ResponseWriter, r *http.Request) bool {
	base := forwardBase(r)
	if base == nil || !strings.HasSuffix(strings.ToLower(r.Host), "."+strings.ToLower(base.Host)) {
		return false
	}
	hostname := strings.TrimSuffix(strings.ToLower(r.Host), "."+strings.ToLower(base.Host))
	if strings.Contains(hostname, ".") {
		http.NotFound(w, r)
		return true
	}
	const cookie = "sb_forward_grant"
	if r.URL.Path == "/.scriptboard/access" {
		g, ok := a.remoteAccess.get(r.URL.Query().Get("ticket"), "entry", r.Host, true)
		if !ok {
			http.Error(w, "expired forwarding link", 403)
			return true
		}
		g.Kind = "web"
		g.Expires = time.Now().Add(time.Hour)
		http.SetCookie(w, &http.Cookie{Name: cookie, Value: a.remoteAccess.put(g), Path: "/", HttpOnly: true, Secure: base.Scheme == "https", SameSite: http.SameSiteLaxMode})
		w.Header().Set("Referrer-Policy", "no-referrer")
		http.Redirect(w, r, "/", 303)
		return true
	}
	c, e := r.Cookie(cookie)
	if e != nil {
		http.Error(w, "open this site from Port forwarding", 403)
		return true
	}
	g, ok := a.remoteAccess.get(c.Value, "web", r.Host, false)
	current, valid := a.grantSession(r, g)
	if !ok || !valid {
		http.Error(w, "forwarding session expired", 403)
		return true
	}
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return a.openRule(ctx, current, g.Rule, g.RunID)
	}, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: g.Insecure}, TLSHandshakeTimeout: 12 * time.Second, ResponseHeaderTimeout: 30 * time.Second}
	if g.CAPEM != "" {
		roots, e := x509.SystemCertPool()
		if e != nil {
			roots = x509.NewCertPool()
		}
		if !roots.AppendCertsFromPEM([]byte(g.CAPEM)) {
			http.Error(w, "invalid CA certificate", 400)
			return true
		}
		transport.TLSClientConfig.RootCAs = roots
	}
	defer transport.CloseIdleConnections()
	upstream := &url.URL{Scheme: g.Scheme, Host: g.Target}
	proxy := httputil.ReverseProxy{Transport: transport, Rewrite: func(p *httputil.ProxyRequest) {
		p.SetURL(upstream)
		p.Out.Host = g.Target
		p.Out.Header.Del("Cookie")
		for _, v := range p.In.Cookies() {
			if v.Name != cookie && v.Name != sessionCookieName {
				p.Out.AddCookie(v)
			}
		}
		p.Out.Header.Del("Referer")
		if p.In.Header.Get("Origin") != "" {
			p.Out.Header.Set("Origin", upstream.String())
		}
	}, ModifyResponse: func(res *http.Response) error {
		cookies := res.Cookies()
		res.Header.Del("Set-Cookie")
		for _, v := range cookies {
			if v.Name != cookie && v.Name != sessionCookieName {
				v.Domain = ""
				res.Header.Add("Set-Cookie", v.String())
			}
		}
		if loc, e := res.Location(); e == nil && strings.EqualFold(loc.Host, g.Target) {
			loc.Scheme = base.Scheme
			loc.Host = r.Host
			res.Header.Set("Location", loc.String())
		}
		return nil
	}}
	ctx, done := a.forwardSessionContext(r, current, g)
	defer done()
	proxy.ServeHTTP(w, r.WithContext(ctx))
	return true
}
