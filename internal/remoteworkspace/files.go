package remoteworkspace

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path"
	"sort"
	"sync"
	"time"

	"github.com/pkg/sftp"
)

var ErrFileChanged = errors.New("file changed since opening")

type Entry struct {
	Name, Path      string
	Size, Modified  int64
	Directory, Link bool
}
type transfer struct {
	upload                        bool
	streamIncomplete              bool
	mu                            sync.Mutex
	commit                        *sync.Mutex
	host                          string
	owner, target, temp, expected string
	conn                          *connection
	client                        *sftp.Client
	file                          *sftp.File
	offset                        int64
	last                          time.Time
}

func (t *transfer) close() { t.mu.Lock(); defer t.mu.Unlock(); t.cleanup() }
func (t *transfer) cleanup() {
	if t.file != nil {
		t.file.Close()
		t.file = nil
	}
	if t.temp != "" {
		if err := t.client.Remove(t.temp); err != nil && !os.IsNotExist(err) {
			// Cancellation closes the SFTP subsystem. Remove its temporary file over the same SSH connection.
			if cleanup, openErr := sftp.NewClient(t.conn.Client); openErr == nil {
				_ = cleanup.Remove(t.temp)
				cleanup.Close()
			}
		}
		t.temp = ""
	}
	t.client.Close()
	t.conn.Close()
}
func (s *Service) sftp(ctx context.Context, h string) (*connection, *sftp.Client, error) {
	c, err := s.borrow(ctx, h)
	if err != nil {
		return nil, nil, err
	}
	f, err := sftp.NewClient(c.Client)
	if err != nil {
		c.Close()
		return nil, nil, err
	}
	return c, f, nil
}
func fileVersion(c *sftp.Client, name string) (string, error) {
	f, err := c.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	sum := sha256.New()
	n, err := io.Copy(sum, io.LimitReader(f, (2<<20)+1))
	if err != nil {
		return "", err
	}
	if n > 2<<20 {
		return "", errors.New("text editing limit is 2 MiB")
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}
func (s *Service) fileAction(ctx context.Context, user string, r Request) (any, error) {
	switch r.Action {
	case "file.chunk", "file.commit", "file.cancel", "file.read":
		s.mu.Lock()
		t := s.files[r.ID]
		s.mu.Unlock()
		if t == nil || t.owner != user {
			return nil, errors.New("transfer expired")
		}
		t.mu.Lock()
		defer t.mu.Unlock()
		stop := context.AfterFunc(ctx, func() { t.client.Close() })
		defer stop()
		t.last = time.Now()
		finish := func() { s.mu.Lock(); delete(s.files, r.ID); s.mu.Unlock(); t.cleanup() }
		if r.Action == "file.cancel" {
			finish()
			return nil, nil
		}
		if t.file == nil {
			return nil, errors.New("closed transfer")
		}
		if r.Action == "file.read" {
			if t.temp != "" || r.Offset < 0 {
				return nil, errors.New("invalid read")
			}
			p := make([]byte, 96<<10)
			n, e := t.file.ReadAt(p, r.Offset)
			if e != nil && e != io.EOF {
				return nil, e
			}
			return Output{p[:n], r.Offset, r.Offset + int64(n), e == io.EOF}, nil
		}
		if t.temp == "" {
			return nil, errors.New("read-only transfer")
		}
		if r.Action == "file.chunk" {
			if r.Offset != t.offset {
				return nil, errors.New("transfer offset changed")
			}
			n, e := t.file.Write(r.Data)
			t.offset += int64(n)
			return t.offset, e
		}
		defer finish()
		if t.streamIncomplete {
			return nil, errors.New("incomplete file stream")
		}
		if err := t.file.Close(); err != nil {
			return nil, err
		}
		t.file = nil
		// Compare and replace together so concurrent editor saves cannot both accept the same version.
		t.commit.Lock()
		defer t.commit.Unlock()
		if t.expected != "" {
			v, e := fileVersion(t.client, t.target)
			if e != nil && !os.IsNotExist(e) {
				return nil, e
			}
			if e != nil || v != t.expected {
				return nil, ErrFileChanged
			}
		}
		_, e := t.client.Lstat(t.target)
		if e == nil {
			if !r.Replace {
				return nil, os.ErrExist
			}
			if _, ok := t.client.HasExtension("posix-rename@openssh.com"); !ok {
				return nil, errors.New("server does not support atomic replacement")
			}
			e = t.client.PosixRename(t.temp, t.target)
		} else if os.IsNotExist(e) {
			e = t.client.Rename(t.temp, t.target)
		}
		if errors.Is(e, sftp.ErrSSHFxConnectionLost) {
			// A disconnect after rename can hide a successful commit from the editor.
			return nil, ErrCommitUnknown
		}
		if e == nil {
			t.temp = ""
		}
		return nil, e
	}
	c, f, err := s.sftp(ctx, r.HostID)
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { f.Close() })
	defer stop()
	keep := false
	defer func() {
		if !keep {
			f.Close()
			c.Close()
		}
	}()
	name := path.Clean(r.Path)
	switch r.Action {
	case "file.list":
		if name == "." {
			name, err = f.Getwd()
			if err != nil {
				return nil, err
			}
		}
		infos, e := f.ReadDirContext(ctx, name)
		if e != nil {
			return nil, e
		}
		entries := make([]Entry, 0, len(infos))
		for _, v := range infos {
			entries = append(entries, Entry{v.Name(), path.Join(name, v.Name()), v.Size(), v.ModTime().Unix(), v.IsDir(), v.Mode()&os.ModeSymlink != 0})
		}
		sort.SliceStable(entries, func(i, j int) bool {
			if entries[i].Directory != entries[j].Directory {
				return entries[i].Directory
			}
			return entries[i].Name < entries[j].Name
		})
		return struct {
			Path    string
			Entries []Entry
		}{name, entries}, nil
	case "file.mkdir":
		return nil, f.MkdirAll(name)
	case "file.move":
		return nil, f.Rename(name, r.To)
	case "file.delete":
		info, e := f.Lstat(name)
		if e != nil {
			return nil, e
		}
		if info.IsDir() {
			return nil, f.RemoveDirectory(name)
		}
		return nil, f.Remove(name)
	case "file.open", "file.upload":
		t := &transfer{upload: r.Action == "file.upload", owner: user, target: name, conn: c, client: f, last: time.Now(), expected: r.Version}
		if r.Action == "file.open" {
			t.file, err = f.Open(name)
		} else {
			t.temp = path.Join(path.Dir(name), ".scriptboard-"+id())
			t.file, err = f.OpenFile(t.temp, os.O_CREATE|os.O_WRONLY|os.O_EXCL)
		}
		if err != nil {
			return nil, err
		}
		key := id()
		s.mu.Lock()
		if t.upload {
			t.host = r.HostID
			t.commit = new(sync.Mutex)
			for _, pending := range s.files {
				if pending.upload && pending.host == t.host && pending.target == t.target {
					t.commit = pending.commit
					break
				}
			}
		}
		s.files[key] = t
		s.mu.Unlock()
		keep = true
		return key, nil
	case "file.text":
		handle, e := f.Open(name)
		if e != nil {
			return nil, e
		}
		defer handle.Close()
		data, e := io.ReadAll(io.LimitReader(handle, (2<<20)+1))
		if e != nil {
			return nil, e
		}
		if len(data) > 2<<20 {
			return nil, errors.New("text editing limit is 2 MiB")
		}
		hash := sha256.Sum256(data)
		return struct {
			Data    []byte
			Version string
		}{data, hex.EncodeToString(hash[:])}, nil
	}
	return nil, errors.New("unknown file action")
}
