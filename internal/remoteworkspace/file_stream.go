package remoteworkspace

import (
	"context"
	"errors"
	"io"
	"time"
)

var ErrCommitUnknown = errors.New("file commit result unavailable")

const FileBlockSize = 64 << 10

// TransferFile moves bytes between previously opened handles. Only file.commit publishes an upload.
func (s *Service) TransferFile(ctx context.Context, owner string, r Request, body io.Reader, out io.Writer, progress func(int64) error) error {
	var src, dst *transfer
	s.mu.Lock()
	switch r.Action {
	case "download":
		src = s.files[r.ID]
	case "upload":
		dst = s.files[r.ID]
	case "copy":
		src = s.files[r.ID]
		dst = s.files[r.To]
	default:
		s.mu.Unlock()
		return errors.New("unknown file stream")
	}
	s.mu.Unlock()
	if r.Action != "upload" && (src == nil || src.upload || src.owner != owner) {
		return errors.New("read handle expired")
	}
	if r.Action != "download" && (dst == nil || !dst.upload || dst.owner != owner) {
		return errors.New("write handle expired")
	}
	if src != nil {
		src.mu.Lock()
		defer src.mu.Unlock()
		if src.file == nil {
			return errors.New("closed source")
		}
		stop := context.AfterFunc(ctx, func() { src.client.Close() })
		defer stop()
		defer func() { src.last = time.Now() }()
		body = io.NewSectionReader(src.file, 0, 1<<63-1)
	}
	if dst != nil {
		dst.mu.Lock()
		defer dst.mu.Unlock()
		if dst.file == nil || dst.offset != 0 || dst.streamIncomplete {
			return errors.New("write handle already used")
		}
		dst.streamIncomplete = true
		stop := context.AfterFunc(ctx, func() { dst.client.Close() })
		defer stop()
		defer func() { dst.last = time.Now() }()
		out = dst.file
	}
	if body == nil || out == nil {
		return errors.New("missing file data channel")
	}
	var count, reported int64
	buf := make([]byte, FileBlockSize)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, err := body.Read(buf)
		if n > 0 {
			written, writeErr := out.Write(buf[:n])
			count += int64(written)
			if dst != nil {
				dst.offset = count
			}
			if writeErr != nil {
				return writeErr
			}
			if written != n {
				return io.ErrShortWrite
			}
			if progress != nil && count-reported >= 256<<10 {
				if e := progress(count); e != nil {
					return e
				}
				reported = count
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	if dst != nil {
		if r.Offset >= 0 && count != r.Offset {
			return errors.New("file stream length changed")
		}
		dst.streamIncomplete = false
	}
	if progress != nil && reported != count {
		return progress(count)
	}
	return nil
}
