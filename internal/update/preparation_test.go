package update

import (
	"context"
	"errors"
	"testing"
	"time"
)

type pendingPrepare struct {
	started chan struct{}
	finish  chan struct{}
}

func (*pendingPrepare) Verify(context.Context) error { return nil }
func (p *pendingPrepare) Prepare(ctx context.Context, _ string) (Operation, error) {
	select {
	case p.started <- struct{}{}:
	case <-ctx.Done():
		return Operation{}, ctx.Err()
	}
	select {
	case <-p.finish:
		return Operation{}, errors.New("test download interrupted")
	case <-ctx.Done():
		return Operation{}, ctx.Err()
	}
}
func (*pendingPrepare) Handoff(context.Context, string, string) (Operation, error) {
	return Operation{}, errors.New("unexpected handoff")
}
func checkSharedPreparation(t *testing.T, m *Manager) {
	t.Helper()
	stub := &pendingPrepare{make(chan struct{}, 2), make(chan struct{})}
	m.managedService = stub
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := m.QueuePreparation(ctx, "session"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-stub.started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if err := m.QueuePreparation(ctx, "session"); err != nil {
		t.Fatal(err)
	}
	if p := m.Snapshot().Preparation; p.Phase != "queued" {
		t.Fatalf("preparation %+v", p)
	}
	close(stub.finish)
	for {
		p := m.Snapshot().Preparation
		if p.Phase == "failed" {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("background error not visible")
		case <-time.After(time.Millisecond):
		}
	}
	select {
	case <-stub.started:
		t.Fatal("duplicate download")
	default:
	}
}
