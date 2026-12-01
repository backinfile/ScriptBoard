package registryconnection

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"scriptboard/internal/registrymonitor"
)

func TestRegistryMonitorRefreshLoad(t *testing.T) {
	scenarios := []struct {
		name            string
		repositoryCount int
		tls             bool
		skipTLSVerify   bool
	}{
		{name: "1_repository", repositoryCount: 1},
		{name: "8_repositories", repositoryCount: 8},
		{name: "verified_TLS", repositoryCount: 1, tls: true},
		{name: "skip_TLS_verification", repositoryCount: 1, tls: true, skipTLSVerify: true},
	}
	for _, scenario := range scenarios {
		t.Run(scenario.name, func(t *testing.T) {
			repositoryCount := scenario.repositoryCount
			var requests, active, peak atomic.Int32
			var retagged atomic.Bool
			var harborRequests atomic.Int32
			registry := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				switch {
				case strings.HasSuffix(r.URL.Path, "/tags/list"):
					_ = json.NewEncoder(w).Encode(map[string][]string{"tags": {"1.0", "2.0", "3.0", "4.0", "5.0", "6.0"}})
				case strings.Contains(r.URL.Path, "/manifests/"):
					inFlight := active.Add(1)
					defer active.Add(-1)
					for previous := peak.Load(); inFlight > previous && !peak.CompareAndSwap(previous, inFlight); previous = peak.Load() {
					}
					time.Sleep(10 * time.Millisecond)
					replacement := retagged.Load() && strings.HasSuffix(r.URL.Path, "/team/image-0/manifests/6.0")
					digit, size := "a", 10
					if replacement {
						digit, size = "b", 20
					}
					digest := "sha256:" + strings.Repeat(digit, 64)
					etag := fmt.Sprintf("%q", digest)
					w.Header().Set("ETag", etag)
					w.Header().Set("Docker-Content-Digest", digest)
					if r.Header.Get("If-None-Match") == etag {
						w.WriteHeader(http.StatusNotModified)
						return
					}
					fmt.Fprintf(w, `{"config":{"digest":%q,"size":1},"layers":[{"size":%d}]}`, digest, size)
				case strings.Contains(r.URL.Path, "/blobs/"):
					created := "2026-01-01T00:00:00Z"
					if strings.HasSuffix(r.URL.Path, strings.Repeat("b", 64)) {
						created = "2026-02-01T00:00:00Z"
					}
					fmt.Fprintf(w, `{"created":%q}`, created)
				default:
					if strings.HasPrefix(r.URL.Path, "/api/v2.0/") {
						harborRequests.Add(1)
					}
					http.NotFound(w, r)
				}
			}))
			options := Options{StateRoot: t.TempDir()}
			if scenario.tls {
				registry.StartTLS()
				if !scenario.skipTLSVerify {
					options.Client = registry.Client()
				}
			} else {
				registry.Start()
			}
			defer registry.Close()

			images := make([]string, repositoryCount)
			for i := range images {
				images[i] = fmt.Sprintf("team/image-%d", i)
			}
			service, err := New(options)
			if err != nil {
				t.Fatal(err)
			}
			ctx := context.Background()
			config := registrymonitor.Config{Endpoint: registry.URL, Images: images, SkipTLSVerify: scenario.skipTLSVerify}
			if err := service.Prepare(ctx, "create", "card", config, "", false); err != nil {
				t.Fatal(err)
			}
			if err := service.Commit(ctx, "create"); err != nil {
				t.Fatal(err)
			}

			refresh := func(stage string) ([]registrymonitor.ImageResult, int, int) {
				t.Helper()
				requests.Store(0)
				peak.Store(0)
				start := time.Now()
				results, err := service.Inspect(ctx, "card")
				if err != nil || len(results) != repositoryCount {
					t.Fatalf("refresh %s returned %d images, error: %v", stage, len(results), err)
				}
				count, concurrency := int(requests.Load()), int(peak.Load())
				t.Logf("%s: %d requests, %d peak concurrent manifests, %v elapsed", stage, count, concurrency, time.Since(start))
				return results, count, concurrency
			}
			first, _, coldPeak := refresh("cold")
			next, warmRequests, warmPeak := refresh("unchanged")
			if !reflect.DeepEqual(next, first) || next[0].Tag != "6.0" || len(next[0].Tags) != 5 ||
				next[0].EarliestTag == nil || next[0].EarliestTag.Tag != "1.0" ||
				!next[0].PushTimeAvailable || next[0].CompressedSizeMinBytes != 11 {
				t.Fatalf("unchanged refresh lost tag details: %#v", next)
			}
			retagged.Store(true)
			moved, changedRequests, _ := refresh("retagged")
			if moved[0].Tag != "6.0" || moved[0].CompressedSizeMinBytes != 21 ||
				!moved[0].PushTimeAvailable || moved[0].PushedAt.Month() != time.February {
				t.Fatalf("retagged image retained old metadata: %#v", moved[0])
			}
			if coldPeak > 2 || warmPeak > 2 || warmRequests > 13*repositoryCount || changedRequests > 13*repositoryCount+1 {
				t.Fatalf("refresh exceeded request budget: cold concurrency %d, unchanged concurrency %d, unchanged requests %d, retagged requests %d", coldPeak, warmPeak, warmRequests, changedRequests)
			}
			if count := harborRequests.Load(); count != int32(3*6*repositoryCount) {
				t.Fatalf("received %d Harbor requests, want %d", count, 3*6*repositoryCount)
			}
		})
	}
}
