package remoteworkspace

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestMonitorSummaryAndCursors(t *testing.T) {
	s := &Service{monitorInstance: "instance", samples: map[string]*monitorState{}}
	for i := 0; i < 32; i++ {
		m := &monitorState{Options: MonitorOptions{Enabled: true}, configRevision: 2}
		for j := 1; j <= 245; j++ {
			m.appendSample(Metric{Time: int64(j), CPU: 42.5})
		}
		s.samples[fmt.Sprint(i)] = m
	}
	raw, err := s.Call(context.Background(), "test", Request{Action: "monitor.summary"})
	if err != nil || len(raw) >= 10000 {
		t.Fatalf("summary %d bytes: %v", len(raw), err)
	}
	var views map[string]MonitorView
	if err = json.Unmarshal(raw, &views); err != nil || len(views) != 32 {
		t.Fatal(err, len(views))
	}
	for _, v := range views {
		if len(v.History) != 1 || v.History[0].Time != 245 {
			t.Fatal(v)
		}
	}
	for _, tc := range []struct {
		version     string
		sequence    uint64
		first, last int64
		reset       bool
	}{
		{"instance", 0, 6, 245, true}, {"instance", 243, 244, 245, false}, {"instance", 245, 0, 0, false}, {"restarted", 244, 6, 245, true}, {"instance", 999, 6, 245, true},
	} {
		delta, err := s.monitorDeltaLocked(Request{Version: tc.version, Cursors: map[string]MonitorCursor{"0": {Sequence: tc.sequence}}})
		v := delta["0"]
		if err != nil || v.Reset != tc.reset || v.Sequence != 245 || v.Config != 2 {
			t.Fatal(tc, v, err)
		}
		if tc.first == 0 {
			if len(v.History) != 0 {
				t.Fatal("duplicate samples")
			}
		} else if v.History[0].Time != tc.first || v.History[len(v.History)-1].Time != tc.last {
			t.Fatal(tc, v)
		}
	}
	sample := s.samples["0"]
	sample.appendSample(Metric{Time: 246, Error: strings.Repeat("<", 8000)})
	delta, _ := s.monitorDeltaLocked(Request{Version: "instance", Cursors: map[string]MonitorCursor{"0": {Sequence: 245}}})
	if len(delta["0"].History[0].Error) > 516 || len(sample.tail(1)[0].Error) != 8000 {
		t.Fatal("chart error bound changed source sample")
	}
	if _, e := s.monitorDeltaLocked(Request{Cursors: map[string]MonitorCursor{"1": {}, "2": {}, "3": {}, "4": {}, "5": {}}}); e == nil {
		t.Fatal("oversized history batch accepted")
	}
}
