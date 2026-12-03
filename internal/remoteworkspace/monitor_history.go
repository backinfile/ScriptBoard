package remoteworkspace

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const monitorWindow = 240
const monitorBatch = 4

type MonitorCursor struct{ Sequence, Config uint64 }
type monitorMember struct {
	ID, Name string
	MonitorCursor
}
type monitorIndex struct {
	Version, Instance string
	Members           []monitorMember `json:",omitempty"`
	Changed           bool
}
type monitorDelta struct {
	MonitorView
	MonitorCursor
	Reset bool
}

func (v *monitorState) cursor() MonitorCursor { return MonitorCursor{v.sequence, v.configRevision} }
func (v *monitorState) appendSample(m Metric) {
	v.sequence++
	if len(v.History) < monitorWindow {
		v.History = append(v.History, m)
		return
	}
	v.History[v.head] = m
	v.head = (v.head + 1) % monitorWindow
}
func (v *monitorState) tail(n int) []Metric {
	if n == 0 {
		return nil
	}
	start := (v.head + len(v.History) - n) % len(v.History)
	items := make([]Metric, n)
	copied := copy(items, v.History[start:])
	copy(items[copied:], v.History[:n-copied])
	return items
}

// The index also detects host renames and removals while a wallboard stays open.
func (s *Service) monitorIndex(ctx context.Context, previous string) (monitorIndex, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id,name FROM remote_hosts WHERE disabled=0 ORDER BY name,id")
	if err != nil {
		return monitorIndex{}, err
	}
	defer rows.Close()
	var candidates []monitorMember
	for rows.Next() {
		var m monitorMember
		if err := rows.Scan(&m.ID, &m.Name); err != nil {
			return monitorIndex{}, err
		}
		candidates = append(candidates, m)
	}
	if err := rows.Err(); err != nil {
		return monitorIndex{}, err
	}
	members := candidates[:0]
	s.mu.Lock()
	for _, m := range candidates {
		if v := s.samples[m.ID]; v != nil && v.Options.Enabled {
			m.MonitorCursor = v.cursor()
			members = append(members, m)
		}
	}
	s.mu.Unlock()
	hash := sha256.New()
	hash.Write([]byte(s.monitorInstance))
	if err := json.NewEncoder(hash).Encode(members); err != nil {
		return monitorIndex{}, err
	}
	version := fmt.Sprintf("%x", hash.Sum(nil))
	result := monitorIndex{Version: version, Instance: s.monitorInstance, Changed: version != previous}
	if result.Changed {
		result.Members = members
	}
	return result, nil
}
func chartSamples(v *monitorState, n int) []Metric {
	samples := v.tail(n)
	for i := range samples {
		// Bound diagnostics in summaries and chart batches without changing the stored sample.
		if len(samples[i].Error) > 512 {
			samples[i].Error = strings.ToValidUTF8(samples[i].Error[:512], "") + "…"
		}
	}
	return samples
}

func (s *Service) monitorDeltaLocked(r Request) (map[string]monitorDelta, error) {
	if len(r.Cursors) > monitorBatch {
		return nil, errors.New("too many monitor histories requested")
	}
	result := make(map[string]monitorDelta, len(r.Cursors))
	for key, c := range r.Cursors {
		v := s.samples[key]
		if v == nil || !v.Options.Enabled {
			continue
		}
		reset := r.Version != s.monitorInstance || c.Sequence > v.sequence || v.sequence-c.Sequence > uint64(len(v.History))
		n := len(v.History)
		if !reset {
			n = int(v.sequence - c.Sequence)
		}
		samples := chartSamples(v, n)
		result[key] = monitorDelta{MonitorView{v.Options, samples, v.Alert}, v.cursor(), reset}
	}
	return result, nil
}
