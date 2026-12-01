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
		harbor          bool
		pingStatus      int
	}{
		{name: "1_repository", repositoryCount: 1},
		{name: "8_repositories", repositoryCount: 8},
		{name: "verified_TLS", repositoryCount: 1, tls: true},
		{name: "skip_TLS_verification", repositoryCount: 1, tls: true, skipTLSVerify: true},
		{name: "Harbor", repositoryCount: 1, harbor: true, pingStatus: http.StatusOK, tls: true, skipTLSVerify: true},
		{name: "Harbor_ping_hidden", repositoryCount: 1, harbor: true, pingStatus: http.StatusNotFound},
		{name: "ambiguous_probe", repositoryCount: 1, harbor: true, pingStatus: http.StatusForbidden},
	}
	for _, scenario := range scenarios {
		t.Run(scenario.name, func(t *testing.T) {
			repositoryCount := scenario.repositoryCount
			var requests, active, peak atomic.Int32
			var retagged atomic.Bool
			var pingRequests, harborRequests atomic.Int32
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
				case r.URL.Path == "/api/v2.0/ping":
					pingRequests.Add(1)
					switch scenario.pingStatus {
					case http.StatusOK:
						fmt.Fprint(w, "Pong")
					case http.StatusForbidden:
						w.WriteHeader(http.StatusForbidden)
					default:
						http.NotFound(w, r)
					}
				case strings.HasPrefix(r.URL.Path, "/api/v2.0/projects/"):
					harborRequests.Add(1)
					if scenario.harbor {
						if strings.HasSuffix(r.URL.Path, "/artifacts/5.0") {
							fmt.Fprint(w, `{"push_time":"2026-03-01T00:00:00Z"}`)
							return
						}
						w.Header().Set("Content-Type", "application/json")
						http.Error(w, `{"errors":[{"code":"NOT_FOUND"}]}`, http.StatusNotFound)
						return
					}
					http.NotFound(w, r)
				default:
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
			expectedWarm, expectedPings, expectedHarbor := 7*repositoryCount, 1, 1
			if scenario.harbor {
				expectedWarm, expectedHarbor = 13*repositoryCount, 18*repositoryCount
				if scenario.pingStatus != http.StatusOK {
					expectedPings = 3
					expectedWarm++
				}
				if scenario.pingStatus == http.StatusNotFound {
					expectedHarbor += expectedPings
					expectedWarm++
				}
				if tag := moved[0].Tags[1]; tag.TimeSource != registrymonitor.ImageTimePushed || tag.PushedAt.Month() != time.March {
					t.Fatalf("Harbor push time was lost: %#v", tag)
				}
			}
			if coldPeak > 2 || warmPeak > 2 || warmRequests != expectedWarm || changedRequests != expectedWarm+1 {
				t.Fatalf("refresh exceeded request budget: cold concurrency %d, unchanged concurrency %d, unchanged requests %d, retagged requests %d", coldPeak, warmPeak, warmRequests, changedRequests)
			}
			if pingRequests.Load() != int32(expectedPings) || harborRequests.Load() != int32(expectedHarbor) {
				t.Fatalf("received %d pings and %d Harbor artifact requests; want %d and %d", pingRequests.Load(), harborRequests.Load(), expectedPings, expectedHarbor)
			}
		})
	}
}
