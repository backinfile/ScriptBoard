package registrymonitor

import (
	"context"
	"net/http"
	"strings"
	"time"
)

type PhaseTiming struct {
	Requests     int   `json:"requests"`
	HTTPMicros   int64 `json:"http_us"`
	NotModified  int   `json:"not_modified,omitempty"`
	Unauthorized int   `json:"unauthorized,omitempty"`
}
type ScanTiming struct {
	Phases     map[string]PhaseTiming `json:"phases,omitempty"`
	WaitMicros int64                  `json:"budget_wait_us,omitempty"`
}

func (s *ScanTiming) Add(part ScanTiming) {
	s.WaitMicros += part.WaitMicros
	if len(part.Phases) > 0 && s.Phases == nil {
		s.Phases = map[string]PhaseTiming{}
	}
	for k, v := range part.Phases {
		p := s.Phases[k]
		p.Requests += v.Requests
		p.HTTPMicros += v.HTTPMicros
		p.NotModified += v.NotModified
		p.Unauthorized += v.Unauthorized
		s.Phases[k] = p
	}
}

type traceKey struct{}
type tokenRequestKey struct{}
type scanTrace struct {
	ScanTiming
	readErr       error
	budgetBlocked bool
}

func phaseFor(r *http.Request) string {
	p := r.URL.Path
	if r.Context().Value(tokenRequestKey{}) != nil {
		return "token"
	}
	switch {
	case strings.HasSuffix(p, "/v2/_catalog"):
		return "catalog"
	case strings.HasSuffix(p, "/tags/list"):
		return "tags"
	case strings.Contains(p, "/manifests/"):
		_, ref, _ := strings.Cut(p, "/manifests/")
		if digestPattern.MatchString(ref) {
			return "platform_manifest"
		}
		return "tag_manifest"
	case strings.Contains(p, "/blobs/"):
		return "config"
	default:
		return "harbor"
	}
}
func (t *scanTrace) observe(phase string, status int, start time.Time) {
	v := t.Phases[phase]
	v.Requests++
	v.HTTPMicros += time.Since(start).Microseconds()
	if status == 304 {
		v.NotModified++
	}
	if status == 401 {
		v.Unauthorized++
	}
	t.Phases[phase] = v
}
func rememberReadError(ctx context.Context, err error) {
	if tr, ok := ctx.Value(traceKey{}).(*scanTrace); ok && tr.readErr == nil {
		tr.readErr = err
	}
}
