package registrymonitor

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/time/rate"
)

// Keep protocol tests fast while exercising the production transport and cache.
func unpaceTestHost(t *testing.T, c *Client, endpoint string) {
	t.Helper()
	u, err := url.Parse(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	c.monitorHTTP.hosts[u.Hostname()+":"+u.Port()] = &hostBudget{rate: rate.NewLimiter(rate.Inf, 1), active: make(chan struct{}, 2), last: time.Now()}
}
func TestScanContentAndTokenReuse(t *testing.T) {
	for _, mode := range []string{"http", "https", "skipTLS"} {
		t.Run(mode, func(t *testing.T) {
			child := "sha256:" + strings.Repeat("a", 64)
			blob := "sha256:" + strings.Repeat("b", 64)
			version := 1
			var exchange, childReads, configReads, challenges int
			var endpoint string
			server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/token" {
					exchange++
					fmt.Fprint(w, `{"token":"fixture","expires_in":60}`)
					return
				}
				if r.Header.Get("Authorization") != "Bearer fixture" {
					challenges++
					w.Header().Set("WWW-Authenticate", fmt.Sprintf("Bearer realm=%q,service=\"registry\",scope=\"repository:app:pull\"", endpoint+"/token"))
					w.WriteHeader(401)
					return
				}
				switch r.URL.Path {
				case "/v2/app/manifests/v1":
					tag := fmt.Sprintf("\"v%d\"", version)
					w.Header().Set("ETag", tag)
					if r.Header.Get("If-None-Match") == tag {
						w.WriteHeader(304)
						return
					}
					fmt.Fprintf(w, `{"manifests":[{"digest":%q}]}`, child)
				case "/v2/app/manifests/" + child:
					childReads++
					fmt.Fprintf(w, `{"config":{"digest":%q,"size":1},"layers":[{"size":2}]}`, blob)
				case "/v2/app/blobs/" + blob:
					configReads++
					fmt.Fprint(w, `{"os":"linux"}`)
				default:
					http.NotFound(w, r)
				}
			}))
			if mode == "http" {
				server.Start()
			} else {
				server.StartTLS()
			}
			defer server.Close()
			endpoint = server.URL
			c := New(server.Client())
			if mode == "skipTLS" {
				c = New(&http.Client{})
			}
			unpaceTestHost(t, c, endpoint)
			cfg := Config{Endpoint: endpoint, Images: []string{"app"}, SkipTLSVerify: mode == "skipTLS"}
			read := func(revision string) ScanRead {
				p, err := c.ReadScan(context.Background(), cfg, "card", revision, ScanRequest{Image: "app", Tag: "v1"})
				if err != nil {
					t.Fatal(err)
				}
				if p.Detail.CompressedSizeMinBytes != 3 || p.Detail.PushTimeAvailable {
					t.Fatalf("invalid optional metadata: %#v", p.Detail)
				}
				return p
			}
			read("first")
			warm := read("first")
			if warm.Timing.Phases["tag_manifest"].NotModified != 1 {
				t.Fatalf("missing 304: %#v", warm.Timing)
			}
			version++
			read("first")
			if childReads != 1 || configReads != 1 || challenges != 1 || exchange != 1 {
				t.Fatalf("child=%d config=%d challenges=%d exchange=%d", childReads, configReads, challenges, exchange)
			}
			read("edited")
			if childReads != 2 || configReads != 2 || exchange != 2 {
				t.Fatal("cached facts or credentials crossed revision")
			}
		})
	}
}
func TestScanSharesHostRateAndCancelsWait(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests.Add(1); fmt.Fprint(w, `{"tags":[]}`) }))
	defer server.Close()
	c := New(server.Client())
	cfg := Config{Endpoint: server.URL, Images: []string{"a"}}
	q := ScanRequest{Image: "a"}
	if _, err := c.ReadScan(context.Background(), cfg, "a", "first", q); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if result, err := c.ReadScan(ctx, cfg, "b", "second", q); err != nil || !result.Deferred {
		t.Fatal("second card bypassed host limit")
	}
	out, err := c.ReadScan(context.Background(), cfg, "b", "second", q)
	if err != nil || requests.Load() != 2 || out.Timing.WaitMicros < 300000 {
		t.Fatalf("requests=%d, wait=%d, err=%v", requests.Load(), out.Timing.WaitMicros, err)
	}
}
func TestScanRestrictsPagesAndRepositories(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.Header().Set("Link", `<https://other.invalid/v2/team/a/tags/list?n=2>; rel="next"`)
		fmt.Fprint(w, `{"tags":["1","2"]}`)
	}))
	defer server.Close()
	c := New(server.Client())
	unpaceTestHost(t, c, server.URL)
	cfg := Config{Endpoint: server.URL, Images: []string{"team/*"}}
	for _, q := range []ScanRequest{{Image: "other/a"}, {Image: "team/a", Page: "redirect=elsewhere"}, {Image: "team/a", Tag: "../other"}, {Image: "team/a"}} {
		if _, err := c.ReadScan(context.Background(), cfg, "card", "rev", q); err == nil {
			t.Fatalf("unexpected success: %#v", q)
		}
	}
	if requests.Load() != 1 {
		t.Fatalf("unexpected network requests: %d", requests.Load())
	}
}
