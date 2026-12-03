package privilegebroker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"scriptboard/internal/remoteworkspace"
	"scriptboard/internal/update"
)

const workspaceOperation = "remote_workspace"
const workspaceStream = "remote_forward_stream"

func workspaceRequest(token string, r remoteworkspace.Request) (wireRequest, error) {
	id, e := update.NewOperationID()
	if e != nil {
		return wireRequest{}, e
	}
	return wireRequest{Version: ProtocolVersion, RequestID: id, SessionToken: token, Operation: workspaceOperation, Workspace: &r}, nil
}
func (c *Client) Workspace(ctx context.Context, token string, r remoteworkspace.Request) (json.RawMessage, error) {
	w, e := workspaceRequest(token, r)
	if e != nil {
		return nil, e
	}
	result, e := c.call(ctx, w)
	if r.Action == "file.commit" && e != nil && result.Status == "" {
		return nil, fmt.Errorf("%w: %v", remoteworkspace.ErrCommitUnknown, e)
	}
	if result.ErrorCode == "commit_unknown" {
		return nil, remoteworkspace.ErrCommitUnknown
	}
	if result.ErrorCode == "file_changed" {
		return nil, remoteworkspace.ErrFileChanged
	}
	if result.ErrorCode == "workspace_failed" && result.Message != "" {
		return nil, errors.New(result.Message)
	}
	return result.Workspace, e
}
func (c *Client) OpenWorkspaceRule(ctx context.Context, token, key, runID string) (net.Conn, error) {
	return c.workspacePipe(ctx, token, key, "forward", runID)
}
func (c *Client) HoldWorkspaceMaintenance(ctx context.Context, token string) (net.Conn, error) {
	return c.workspacePipe(ctx, token, "", "update-maintenance", "")
}
func (c *Client) workspacePipe(ctx context.Context, token, key, action, runID string) (net.Conn, error) {
	w, e := workspaceRequest(token, remoteworkspace.Request{ID: key, Action: action, Version: runID})
	if e != nil {
		return nil, e
	}
	w.Operation = workspaceStream
	conn, e := c.dial(ctx)
	if e != nil {
		return nil, e
	}
	_ = conn.SetDeadline(time.Now().Add(25 * time.Second))
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if e = json.NewEncoder(conn).Encode(w); e == nil {
		var reply wireResponse
		reply, e = readWireResponse(conn)
		if e == nil && reply.Status != statusOK {
			e = errors.New(reply.Message)
		}
	}
	// Acknowledge the response before the Broker starts sending raw stream bytes.
	if e == nil {
		_, e = conn.Write([]byte{1})
	}
	if e != nil {
		conn.Close()
		return nil, e
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}
func (s *Server) handleWorkspace(conn net.Conn, w wireRequest) {
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	fail := func(err error) {
		code := "workspace_failed"
		if errors.Is(err, remoteworkspace.ErrCommitUnknown) {
			code = "commit_unknown"
		} else if errors.Is(err, remoteworkspace.ErrFileChanged) {
			code = "file_changed"
		}
		writeWireResponse(conn, wireResponse{Status: statusError, Message: redactedErrorCause(err), ErrorCode: code})
	}
	mode := domainAuthorizationCurrentPrivileged
	if w.Workspace.Action == "db.link" || w.Workspace.Action == "db.save" || w.Workspace.Action == "db.delete" {
		mode = domainAuthorizationRecentPrivileged
	}
	actor, e := s.authorizeActor(ctx, AuthorizationRequest{SessionToken: w.SessionToken, RequestID: w.RequestID}, mode)
	if e == nil && actor.Role != "administrator" && actor.Role != "maintainer" {
		e = errors.New("role cannot manage remote hosts")
	}
	if e != nil {
		fail(e)
		return
	}
	if s.workspace == nil {
		fail(errors.New("workspace not available"))
		return
	}
	if w.Operation == workspaceFileOperation {
		s.serveFileStream(conn, actor.UserID, *w.Workspace)
		return
	}
	if w.Operation == workspaceStream {
		done := make(chan struct{})
		defer close(done)
		go func() {
			select {
			case <-s.done:
				conn.Close()
			case <-done:
			}
		}()
		if w.Workspace.Action == "update-maintenance" {
			release, err := s.workspace.Maintenance(ctx)
			if err != nil {
				fail(err)
				return
			}
			defer release()
			writeWireResponse(conn, wireResponse{Status: statusOK})
			_ = conn.SetDeadline(time.Time{})
			_, _ = io.Copy(io.Discard, conn)
			return
		}
		target, e := s.workspace.OpenRule(ctx, w.Workspace.ID, w.Workspace.Version)
		if e != nil {
			fail(e)
			return
		}
		defer target.Close()
		writeWireResponse(conn, wireResponse{Status: statusOK})
		var ack [1]byte
		if _, e = io.ReadFull(conn, ack[:]); e != nil || ack[0] != 1 {
			return
		}
		_ = conn.SetDeadline(time.Time{})
		remoteworkspace.Relay(target, conn)
		return
	}
	// Closing the request pipe cancels long-running queries and file operations.
	go func() { var b [1]byte; _, _ = conn.Read(b[:]); cancel() }()
	raw, e := s.workspace.Call(ctx, actor.UserID, *w.Workspace)
	if e != nil {
		fail(e)
		return
	}
	if len(raw) > MaxResponseBytes-2048 {
		fail(fmt.Errorf("workspace result exceeds %d bytes", MaxResponseBytes))
		return
	}
	writeWireResponse(conn, wireResponse{Status: statusOK, Workspace: raw})
}
