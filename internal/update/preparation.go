package update

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"scriptboard/internal/secretredaction"
)

type Preparation struct {
	Phase    string `json:"phase"`
	Version  string `json:"version,omitempty"`
	Received int64  `json:"received"`
	Total    int64  `json:"total"`
	Error    string `json:"error,omitempty"`
}
type preparationFile struct {
	Preparation
	ID, Asset string
	Started   time.Time
}

func (m *Manager) progressPath() string {
	return filepath.Join(operationStorageRoot(m.stateRoot), "preparation.json")
}
func (m *Manager) downloadProgress() Preparation {
	m.progressMu.Lock()
	queued := m.queued
	failure := m.prepareError
	m.progressMu.Unlock()
	var p preparationFile
	b, e := os.ReadFile(m.progressPath())
	if e == nil {
		e = json.Unmarshal(b, &p)
	}
	if failure != "" && !queued {
		return Preparation{Phase: "failed", Error: failure}
	}
	if e == nil && (p.Phase == "downloading" || p.Phase == "verifying") {
		if time.Since(p.Started) > 12*time.Minute {
			return Preparation{Phase: "failed", Version: p.Version, Error: "previous update download was interrupted"}
		}
		if dir, e := OperationDirectory(m.stateRoot, p.ID); e == nil && filepath.Base(p.Asset) == p.Asset {
			if st, e := os.Stat(filepath.Join(dir, p.Asset)); e == nil {
				p.Received = st.Size()
			}
		}
		return p.Preparation
	}
	if queued {
		return Preparation{Phase: "queued"}
	}
	if e == nil {
		return p.Preparation
	}
	return Preparation{}
}
func (m *Manager) QueuePreparation(life context.Context, token string) error {
	if !m.build.ValidRelease() {
		return errors.New("development builds cannot prepare updates")
	}
	snapshot := m.Snapshot()
	if !snapshot.CanApply || !snapshot.UpdateAvailable {
		return errors.New("no applicable managed update")
	}
	m.progressMu.Lock()
	if m.queued {
		m.progressMu.Unlock()
		return nil
	}
	if snapshot.Operation != nil && snapshot.Operation.Phase == PhasePrepared {
		m.progressMu.Unlock()
		return nil
	}
	m.queued = true
	m.prepareError = ""
	m.progressMu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(life, 10*time.Minute)
		defer cancel()
		_, e := m.PrepareForSession(ctx, token)
		m.progressMu.Lock()
		defer m.progressMu.Unlock()
		m.queued = false
		if e != nil {
			m.prepareError = secretredaction.String(e.Error())
		}
	}()
	return nil
}
