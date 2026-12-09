package web

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"scriptboard/internal/mcpaccess"
	"scriptboard/internal/privatepath"
)

const (
	hostUploadChunkBytes = 600 << 10
	hostUploadFileBytes  = 1 << 30
	hostArchiveBytes     = 2 << 30
	hostArchiveChunk     = 512 << 10
	hostTransferBytes    = 4 << 30
	hostTransferCount    = 128
	hostTransferIdle     = 30 * time.Minute
	hostTransferPrefix   = "transfer-"
)

var errHostTransferMissing = errors.New("file transfer is unavailable or expired")

type hostTransferOwner struct{ user, client, family string }

func transferOwner(p mcpaccess.Principal) hostTransferOwner {
	return hostTransferOwner{p.UserID, p.ClientID, p.FamilyID}
}

type hostTransfer struct {
	file        *os.File
	owner       hostTransferOwner
	size, limit int64
	lastUsed    time.Time
	archive     bool
	busy        bool
}

// hostTransferStore keeps short-lived files in the instance's protected runtime
// directory. Offsets and ownership are checked across stateless MCP calls.
type hostTransferStore struct {
	mu        sync.Mutex
	root      string
	ready     bool
	closed    bool
	transfers map[string]*hostTransfer
	bytes     int64
	sweep     *time.Timer
}

func newHostTransferStore(root string) *hostTransferStore {
	return &hostTransferStore{root: root, transfers: make(map[string]*hostTransfer)}
}

func (s *hostTransferStore) prepareLocked() error {
	if err := os.MkdirAll(s.root, 0o700); err != nil {
		return err
	}
	if err := privatepath.ProtectDirectory(s.root); err != nil {
		return err
	}
	entries, err := os.ReadDir(s.root)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Type().IsRegular() && strings.HasPrefix(entry.Name(), hostTransferPrefix) {
			if err := os.Remove(filepath.Join(s.root, entry.Name())); err != nil {
				return err
			}
		}
	}
	s.ready = true
	return nil
}

func (s *hostTransferStore) createLocked(p mcpaccess.Principal, limit int64, archive bool) (string, *hostTransfer, error) {
	if s.closed {
		return "", nil, errHostTransferMissing
	}
	if len(s.transfers) >= hostTransferCount {
		return "", nil, errors.New("too many active host file transfers")
	}
	if !s.ready {
		if err := s.prepareLocked(); err != nil {
			return "", nil, err
		}
	}
	id, err := randomToken(24)
	if err != nil {
		return "", nil, err
	}
	file, err := os.OpenFile(filepath.Join(s.root, hostTransferPrefix+id), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		return "", nil, err
	}
	part := &hostTransfer{file: file, owner: transferOwner(p), limit: limit, archive: archive, busy: archive, lastUsed: time.Now()}
	s.transfers[id] = part
	if s.sweep == nil {
		s.sweep = time.AfterFunc(time.Minute, s.prune)
	}
	return id, part, nil
}

func (s *hostTransferStore) removeLocked(id string, part *hostTransfer) {
	delete(s.transfers, id)
	s.bytes -= part.size
	_ = part.file.Close()
	_ = os.Remove(part.file.Name())
}

func (s *hostTransferStore) prune() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweep = nil
	now := time.Now()
	for id, part := range s.transfers {
		if !part.busy && now.Sub(part.lastUsed) >= hostTransferIdle {
			s.removeLocked(id, part)
		}
	}
	if !s.closed && len(s.transfers) != 0 {
		s.sweep = time.AfterFunc(time.Minute, s.prune)
	}
}

func (s *hostTransferStore) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	if s.sweep != nil {
		s.sweep.Stop()
		s.sweep = nil
	}
	for id, part := range s.transfers {
		if !part.busy {
			s.removeLocked(id, part)
		}
	}
}

func (s *hostTransferStore) getLocked(p mcpaccess.Principal, id string, archive bool) (*hostTransfer, error) {
	part := s.transfers[id]
	if s.closed || part == nil || part.owner != transferOwner(p) || part.archive != archive {
		return nil, errHostTransferMissing
	}
	if part.busy {
		return nil, errors.New("file transfer is in use")
	}
	if time.Since(part.lastUsed) >= hostTransferIdle {
		s.removeLocked(id, part)
		return nil, errHostTransferMissing
	}
	return part, nil
}

func (s *hostTransferStore) appendLocked(part *hostTransfer, data []byte) (int, error) {
	length := int64(len(data))
	if length > part.limit-part.size || length > hostTransferBytes-s.bytes {
		return 0, errors.New("file transfer exceeds the storage limit")
	}
	if _, err := part.file.WriteAt(data, part.size); err != nil {
		return 0, errors.Join(err, part.file.Truncate(part.size))
	}
	part.size += length
	s.bytes += length
	part.lastUsed = time.Now()
	return len(data), nil
}

func (s *hostTransferStore) stage(p mcpaccess.Principal, id string, size, offset int64, data []byte) (string, int64, error) {
	if size < 0 || size > hostUploadFileBytes || offset < 0 || offset > size || int64(len(data)) > size-offset ||
		(size > 0 && len(data) == 0) {
		return "", 0, errors.New("invalid upload size, offset or chunk length")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if id == "" {
		if offset != 0 {
			return "", 0, errors.New("the first chunk must start at byte zero")
		}
		id, part, err := s.createLocked(p, size, false)
		if err != nil {
			return "", 0, err
		}
		if _, err := s.appendLocked(part, data); err != nil {
			s.removeLocked(id, part)
			return "", 0, err
		}
		return id, part.size, nil
	}
	part, err := s.getLocked(p, id, false)
	if err != nil {
		return "", 0, err
	}
	if size != part.limit || offset > part.size {
		return "", 0, errors.New("upload size or offset does not match the staged file")
	}
	if offset < part.size {
		// An exact replay is safe when a previous response was lost.
		existing := make([]byte, min(int64(len(data)), part.size-offset))
		if _, err := part.file.ReadAt(existing, offset); err != nil {
			return "", 0, err
		}
		if !bytes.Equal(existing, data) {
			return "", 0, errors.New("upload chunk conflicts with staged bytes")
		}
		part.lastUsed = time.Now()
		return id, part.size, nil
	}
	if _, err := s.appendLocked(part, data); err != nil {
		return "", 0, err
	}
	return id, part.size, nil
}

func (s *hostTransferStore) upload(p mcpaccess.Principal, id string) (*io.SectionReader, func(bool), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	part, err := s.getLocked(p, id, false)
	if err != nil {
		return nil, nil, err
	}
	if part.size != part.limit {
		return nil, nil, errors.New("staged upload is incomplete")
	}
	part.busy = true
	return io.NewSectionReader(part.file, 0, part.size), func(committed bool) {
		s.finish(id, part, committed)
	}, nil
}

func (s *hostTransferStore) finish(id string, part *hostTransfer, remove bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	part.busy = false
	part.lastUsed = time.Now()
	if remove || s.closed {
		s.removeLocked(id, part)
	}
}

type hostArchiveWriter struct {
	context context.Context
	store   *hostTransferStore
	part    *hostTransfer
}

func (w hostArchiveWriter) Write(data []byte) (int, error) {
	if err := w.context.Err(); err != nil {
		return 0, err
	}
	w.store.mu.Lock()
	defer w.store.mu.Unlock()
	if w.store.closed {
		return 0, errHostTransferMissing
	}
	return w.store.appendLocked(w.part, data)
}

func (s *hostTransferStore) archive(ctx context.Context, p mcpaccess.Principal, build func(io.Writer) error) (string, error) {
	s.mu.Lock()
	id, part, err := s.createLocked(p, hostArchiveBytes, true)
	s.mu.Unlock()
	if err != nil {
		return "", err
	}
	err = build(hostArchiveWriter{context: ctx, store: s, part: part})
	s.finish(id, part, err != nil)
	return id, err
}

func (s *hostTransferStore) archiveChunk(p mcpaccess.Principal, id string, offset, limit int64) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	part, err := s.getLocked(p, id, true)
	if err != nil {
		return nil, err
	}
	if offset > part.size {
		return nil, errors.New("offset exceeds archive size")
	}
	chunk := make([]byte, min(limit, part.size-offset))
	if _, err := part.file.ReadAt(chunk, offset); err != nil {
		return nil, err
	}
	part.lastUsed = time.Now()
	next := offset + int64(len(chunk))
	return map[string]any{
		"archive_id": id, "name": "scriptboard-files.zip", "size": part.size,
		"content_base64": base64.StdEncoding.EncodeToString(chunk), "next_offset": next, "eof": next == part.size,
	}, nil
}
