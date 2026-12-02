package customdashboard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/crypto/bcrypt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"scriptboard/internal/registrymonitor"
)

type scanFixture struct {
	RegistryConnections
	read func(context.Context, registrymonitor.ScanRequest) (registrymonitor.ScanRead, error)
}

func (f scanFixture) ReadScan(ctx context.Context, _ string, q registrymonitor.ScanRequest) (registrymonitor.ScanRead, error) {
	return f.read(ctx, q)
}

func createScanCard(t testing.TB, m *Manager, endpoint string, images []string, full bool) Card {
	t.Helper()
	ctx := context.Background()
	dash, err := m.CreateDashboard(ctx, DashboardInput{Name: "Registry", Slug: "scan"})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := json.Marshal(registrymonitor.Config{Endpoint: endpoint, Images: images, FullScan: full})
	if err != nil {
		t.Fatal(err)
	}
	card, err := m.CreateCard(ctx, dash.ID, CardInput{Name: "Scan", Type: CardRegistry, Config: cfg, RefreshSeconds: 60})
	if err != nil {
		t.Fatal(err)
	}
	return card
}

func TestScanRoundHistoricalBudget(t *testing.T) {
	for _, full := range []bool{false, true} {
		t.Run(fmt.Sprint("full=", full), func(t *testing.T) {
			m := testManager(t)
			m.Close()
			repos := make([]string, 8)
			for i := range repos {
				repos[i] = fmt.Sprintf("team/image-%d", i)
			}
			card := createScanCard(t, m, "http://registry.test", repos, full)
			calls := 0
			rewritten := ""
			m.registry = scanFixture{m.registry, func(_ context.Context, q registrymonitor.ScanRequest) (registrymonitor.ScanRead, error) {
				calls++
				if q.Tag == "" {
					return registrymonitor.ScanRead{Names: []string{"6", "5", "4", "3", "2", "1"}}, nil
				}
				n := int64(1)
				if q.Tag == rewritten {
					n = 2
				}
				return registrymonitor.ScanRead{Detail: registrymonitor.TagResult{Tag: q.Tag, CompressedSizeAvailable: true, CompressedSizeMinBytes: n}}, nil
			}}
			ctx := context.Background()
			check := func() Card {
				c, err := m.RefreshCard(ctx, card.ID)
				if err != nil {
					t.Fatal(err)
				}
				if len(c.Snapshot.Images) != 8 || c.Snapshot.RegistryProgress != nil {
					t.Fatalf("incomplete round: %#v", c.Snapshot)
				}
				return c
			}
			check()
			if calls != 56 {
				t.Fatalf("cold logical reads %d", calls)
			}
			calls = 0
			rewritten = "6"
			c := check()
			if c.Snapshot.Images[0].CompressedSizeMinBytes != 2 {
				t.Fatal("leading retag missed")
			}
			rewritten = "1"
			for i := 0; i < 4; i++ {
				check()
			}
			if full && calls != 280 || !full && calls != 120 {
				t.Fatalf("five rounds: %d", calls)
			}
			for i := 0; i < 5; i++ {
				c = check()
			}
			if c.Snapshot.Images[0].EarliestTag.CompressedSizeMinBytes != 2 {
				t.Fatal("old retag missed")
			}
		})
	}
}
func TestScanResumesCatalogAndTagAfterRestart(t *testing.T) {
	m := testManager(t)
	m.Close()
	ctx := context.Background()
	card := createScanCard(t, m, "http://registry.test", []string{"*"}, false)
	var seen []registrymonitor.ScanRequest
	f := scanFixture{m.registry, func(_ context.Context, q registrymonitor.ScanRequest) (registrymonitor.ScanRead, error) {
		seen = append(seen, q)
		switch {
		case q.Image == "" && q.Page == "":
			return registrymonitor.ScanRead{Names: []string{"a"}, Next: "last=a"}, nil
		case q.Image == "":
			return registrymonitor.ScanRead{Names: []string{"slow", "z"}}, nil
		case q.Image == "slow":
			return registrymonitor.ScanRead{}, errors.New("registry timeout")
		case q.Tag == "" && q.Page == "":
			return registrymonitor.ScanRead{Names: []string{"1"}, Next: "last=1"}, nil
		case q.Tag == "":
			return registrymonitor.ScanRead{Names: []string{"2"}}, nil
		default:
			return registrymonitor.ScanRead{Detail: registrymonitor.TagResult{Tag: q.Tag}}, nil
		}
	}}
	m.registry = f
	s, err := m.loadScan(ctx, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	s.Started = time.Now()
	s.Round = 1
	s.card.Snapshot.Images = []registrymonitor.ImageResult{{Image: "gone", Tag: "old"}}
	checkpoint := func() {
		t.Helper()
		if err = s.step(ctx); err != nil {
			t.Fatal(err)
		}
		if err = s.save(ctx, time.Now(), false); err != nil {
			t.Fatal(err)
		}
	}
	checkpoint()
	saved, err := m.getCard(ctx, card.ID)
	if err != nil || saved.Snapshot.Images[0].Image != "gone" {
		t.Fatal("partial catalog pruned last snapshot", err)
	}
	restart := func() {
		fresh, e := New(Options{DB: m.db, SecretStore: m.vault, RegistryConnections: f, Paused: true})
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(fresh.Close)
		m = fresh
		s, e = m.loadScan(ctx, card.ID)
		if e != nil {
			t.Fatal(e)
		}
	}
	restart()
	checkpoint()
	checkpoint()
	restart()
	checkpoint()
	checkpoint()
	restart()
	c, err := m.RefreshCard(ctx, card.ID)
	if err == nil || len(c.Snapshot.Images) != 3 || c.Snapshot.RegistryProgress != nil {
		t.Fatalf("round did not complete with one failure: %#v %v", c.Snapshot, err)
	}
	if c.Snapshot.Images[0].Tag != "2" || c.Snapshot.Images[1].Error == "" || c.Snapshot.Images[2].Image != "z" {
		t.Fatalf("results: %#v", c.Snapshot.Images)
	}
	for i, q := range seen {
		if slices.Contains(seen[:i], q) {
			t.Fatalf("repeated work after restart: %#v", q)
		}
	}
}
func TestScanSharesManualAndScheduledRead(t *testing.T) {
	m := testManager(t)
	m.Close()
	card := createScanCard(t, m, "http://registry.test", []string{"a"}, false)
	entered, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	m.registry = scanFixture{m.registry, func(ctx context.Context, _ registrymonitor.ScanRequest) (registrymonitor.ScanRead, error) {
		if calls.Add(1) == 1 {
			close(entered)
		}
		select {
		case <-release:
		case <-ctx.Done():
			return registrymonitor.ScanRead{}, ctx.Err()
		}
		return registrymonitor.ScanRead{}, nil
	}}
	ctx := context.Background()
	done := make(chan error, 1)
	go func() { _, err := m.joinScan(ctx, card.ID, false); done <- err }()
	<-entered
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := m.RefreshCard(cancelled, card.ID); err == nil {
		t.Fatal("expected caller cancellation")
	}
	waiting := &waitSignal{Context: ctx, entered: make(chan struct{})}
	joined := make(chan error, 1)
	go func() { _, err := m.joinScan(waiting, card.ID, true); joined <- err }()
	<-waiting.entered
	close(release)
	if err := <-joined; err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil || calls.Load() != 1 {
		t.Fatalf("calls=%d error=%v", calls.Load(), err)
	}
}

// This opt-in benchmark exercises actual paced HTTP and durable batch boundaries.
func BenchmarkRegistryWildcardRound(b *testing.B) {
	m := testManager(b)
	m.Close()
	server, requests := countedRegistry(nil)
	defer server.Close()
	card := createScanCard(b, m, server.URL, []string{"*"}, true)
	for i := 0; i < b.N; i++ {
		for _, stage := range []string{"initial", "repeat"} {
			requests.Store(0)
			start := time.Now()
			parts := 0
			for {
				c, err := m.RefreshCard(context.Background(), card.ID)
				if err != nil {
					b.Fatal(err)
				}
				parts++
				if c.Snapshot.RegistryProgress == nil {
					if len(c.Snapshot.Images) != 8 {
						b.Fatal("incomplete catalog")
					}
					break
				}
			}
			b.Logf("stage=%s requests=%d batches=%d elapsed=%v", stage, requests.Load(), parts, time.Since(start))
		}
	}
}

func countedRegistry(before func(*http.Request)) (*httptest.Server, *atomic.Int32) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if before != nil {
			before(r)
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "/_catalog"):
			fmt.Fprint(w, `{"repositories":["team/a","team/b","team/c","team/d","team/e","team/f","team/g","team/h"]}`)
		case strings.HasSuffix(r.URL.Path, "/tags/list"):
			fmt.Fprint(w, `{"tags":["1","2","3","4","5","6"]}`)
		case strings.Contains(r.URL.Path, "/manifests/"):
			tag := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
			digest := "sha256:" + strings.Repeat(tag, 64)
			etag := fmt.Sprintf("%q", digest)
			w.Header().Set("ETag", etag)
			if r.Header.Get("If-None-Match") == etag {
				w.WriteHeader(304)
				return
			}
			fmt.Fprintf(w, `{"config":{"size":12,"digest":%q},"layers":[{"size":5}]}`, digest)
		case strings.Contains(r.URL.Path, "/blobs/"):
			fmt.Fprint(w, `{"created":"2026-01-01T00:00:00Z"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	return server, &requests
}

// Run explicitly when comparing service time against the original 20s inspection.
func BenchmarkRegistryInspectionCosts(b *testing.B) {
	for _, scenario := range []string{"local", "bcrypt12", "latency350ms"} {
		b.Run(scenario, func(b *testing.B) {
			m := testManager(b)
			m.Close()
			const password = "fixture"
			hash, err := bcrypt.GenerateFromPassword([]byte(password), 12)
			if err != nil {
				b.Fatal(err)
			}
			var serviceNS atomic.Int64
			server, requests := countedRegistry(func(r *http.Request) {
				start := time.Now()
				switch scenario {
				case "bcrypt12":
					_, secret, _ := r.BasicAuth()
					_ = bcrypt.CompareHashAndPassword(hash, []byte(secret))
				case "latency350ms":
					time.Sleep(350 * time.Millisecond)
				}
				serviceNS.Add(int64(time.Since(start)))
			})
			defer server.Close()
			ctx := context.Background()
			cfg := registrymonitor.Config{Endpoint: server.URL, Images: []string{"*"}, AuthMode: "basic", Username: "monitor"}
			if err = m.registry.Prepare(ctx, "op", "bench", cfg, password, false); err != nil {
				b.Fatal(err)
			}
			if err = m.registry.Commit(ctx, "op"); err != nil {
				b.Fatal(err)
			}
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				for _, stage := range []string{"cold", "repeat"} {
					requests.Store(0)
					serviceNS.Store(0)
					start := time.Now()
					images, err := m.registry.Inspect(ctx, "bench")
					if err != nil {
						b.Fatal(err)
					}
					complete := 0
					for _, im := range images {
						if im.Error == "" && len(im.Tags) == 5 && im.EarliestTag != nil && im.EarliestTag.PushTimeAvailable {
							complete++
						}
					}
					b.Logf("%s: %d requests, %d/8 repositories with historical metadata, elapsed=%s cumulative fixture service=%s", stage, requests.Load(), complete, time.Since(start).Round(time.Millisecond), time.Duration(serviceNS.Load()).Round(time.Millisecond))
				}
			}
		})
	}
}

type waitSignal struct {
	context.Context
	entered chan struct{}
	once    sync.Once
}

func (s *waitSignal) Done() <-chan struct{} {
	s.once.Do(func() { close(s.entered) })
	return s.Context.Done()
}

func TestScanRejectsCheckpointAfterReconfiguration(t *testing.T) {
	m := testManager(t)
	m.Close()
	ctx := context.Background()
	card := createScanCard(t, m, "http://registry.test", []string{"a"}, false)
	old, err := m.loadScan(ctx, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = m.UpdateCard(ctx, card.ID, CardInput{Name: "renamed", Type: CardRegistry, Config: card.Config, RefreshSeconds: 300})
	if err != nil {
		t.Fatal(err)
	}
	old.card.Snapshot.Images = []registrymonitor.ImageResult{{Image: "obsolete", Tag: "v1"}}
	if err = old.save(ctx, time.Now(), false); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("obsolete scan wrote facts: %v", err)
	}
	got, err := m.getCard(ctx, card.ID)
	if err != nil || len(got.Snapshot.Images) != 0 {
		t.Fatalf("obsolete facts: %#v %v", got, err)
	}
}
func TestScanDefersCapacityAndRetriesFailedHistoricalTag(t *testing.T) {
	m := testManager(t)
	m.Close()
	ctx := context.Background()
	card := createScanCard(t, m, "http://registry.test", []string{"a"}, false)
	deferOnce := true
	failOnce := true
	historyReads := 0
	m.registry = scanFixture{m.registry, func(_ context.Context, q registrymonitor.ScanRequest) (registrymonitor.ScanRead, error) {
		if q.Tag == "" {
			return registrymonitor.ScanRead{Names: []string{"3", "2", "1"}}, nil
		}
		if deferOnce {
			deferOnce = false
			return registrymonitor.ScanRead{Deferred: true}, nil
		}
		if q.Tag == "2" {
			historyReads++
			if failOnce {
				failOnce = false
				return registrymonitor.ScanRead{}, errors.New("HTTP 503")
			}
		}
		return registrymonitor.ScanRead{Detail: registrymonitor.TagResult{Tag: q.Tag}}, nil
	}}
	c, err := m.RefreshCard(ctx, card.ID)
	if err != nil || c.LastError != "" || c.Snapshot.RegistryProgress == nil {
		t.Fatalf("budget treated as failure: %#v %v", c, err)
	}
	c, err = m.RefreshCard(ctx, card.ID)
	if err == nil || c.Snapshot.RegistryProgress != nil || c.Snapshot.Images[0].Tags[2].Tag != "1" {
		t.Fatalf("historical failure blocked later tags: %#v %v", c, err)
	}
	c, err = m.RefreshCard(ctx, card.ID)
	if err != nil || c.LastError != "" || historyReads != 2 {
		t.Fatalf("historical retry: %d %v", historyReads, err)
	}
}
