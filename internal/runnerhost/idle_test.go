package runnerhost

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"scriptboard/internal/runmanager"
)

func TestIdleRunnerDrainsAcceptedHandshake(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(ServerOptions{Listener: listener, IdleTimeout: 100 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	server.Start()
	t.Cleanup(func() { _ = server.Close(context.Background()) })
	conn, err := net.Dial("tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	if err = json.NewEncoder(conn).Encode(launchEnvelope{Prepare: true}); err != nil {
		t.Fatal(err)
	}
	var response launchResponse
	if err = readJSONLine(bufio.NewReader(conn), &response); err != nil || !response.OK {
		t.Fatalf("readiness %v: %+v", err, response)
	}
	select {
	case <-server.Drained():
		t.Fatal("retired mid-handshake")
	case <-time.After(200 * time.Millisecond):
	}
	conn.Close()
	select {
	case <-server.Drained():
	case <-time.After(3 * time.Second):
		t.Fatal("idle Runner stayed active")
	}
}

func TestRunnerRetriesOnlyBeforeSubmission(t *testing.T) {
	var dials, submitted atomic.Int32
	launcher := NewClientLauncher(func(ctx context.Context) (net.Conn, error) {
		if dials.Add(1) > 2 {
			return nil, errors.New("unexpected third dial")
		}
		client, peer := net.Pipe()
		attempt := dials.Load()
		go func() {
			defer peer.Close()
			reader := bufio.NewReader(peer)
			var probe launchEnvelope
			if readJSONLine(reader, &probe) != nil || !probe.Prepare {
				return
			}
			// The service retired while this client was connecting.
			if attempt == 1 {
				return
			}
			if json.NewEncoder(peer).Encode(launchResponse{OK: true}) != nil {
				return
			}
			var request launchEnvelope
			if readJSONLine(reader, &request) == nil && request.Key == "once" {
				submitted.Add(1)
			}
			// Lose the acknowledgement after accepting the task.
		}()
		return client, nil
	})
	_, _, err := launcher.Launch(context.Background(), runmanager.LaunchRequest{RunID: "once"})
	if err == nil || dials.Load() != 2 || submitted.Load() != 1 {
		t.Fatalf("err=%v dials=%d submissions=%d", err, dials.Load(), submitted.Load())
	}
}
