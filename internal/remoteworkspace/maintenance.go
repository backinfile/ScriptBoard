package remoteworkspace

import (
	"context"
	"errors"
	"fmt"
	"sync"
)

type WriteGate struct {
	mu     sync.Mutex
	writes int
	paused bool
}

func (g *WriteGate) Begin() (func(), error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.paused {
		return nil, errors.New("update maintenance is active")
	}
	g.writes++
	return func() { g.mu.Lock(); g.writes--; g.mu.Unlock() }, nil
}
func (g *WriteGate) Pause() (func(), error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.paused || g.writes != 0 {
		return nil, fmt.Errorf("maintenance unavailable: %d active writes", g.writes)
	}
	g.paused = true
	return func() { g.mu.Lock(); g.paused = false; g.mu.Unlock() }, nil
}
func (s *Service) Maintenance(ctx context.Context) (func(), error) {
	release, e := s.Writes.Pause()
	if e != nil {
		return nil, e
	}
	s.mu.Lock()
	uploads := 0
	for _, f := range s.files {
		if f.upload {
			uploads++
		}
	}
	s.mu.Unlock()
	var jobs int
	e = s.db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM mysql_operations WHERE phase NOT IN ('completed','cancelled','failed','rolled_back','needs_attention','skipped_overlap'))+(SELECT COUNT(*) FROM file_operations WHERE phase NOT IN ('completed','rolled_back','cancelled','failed'))`).Scan(&jobs)
	if e != nil {
		release()
		return nil, e
	}
	if uploads+jobs != 0 {
		release()
		return nil, fmt.Errorf("%d active file transfers or database jobs", uploads+jobs)
	}
	return release, nil
}

type Activity struct{ Terminals, Forwards, Uploads int }

func (s *Service) activity() Activity {
	s.mu.Lock()
	defer s.mu.Unlock()
	var a Activity
	for _, v := range s.sessions {
		v.mu.Lock()
		if !v.ended {
			a.Terminals++
		}
		v.mu.Unlock()
	}
	for _, v := range s.running {
		v.mu.Lock()
		if v.rule.State == "running" {
			a.Forwards++
		}
		v.mu.Unlock()
	}
	for _, v := range s.files {
		if v.upload {
			a.Uploads++
		}
	}
	return a
}
