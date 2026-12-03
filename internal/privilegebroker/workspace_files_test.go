package privilegebroker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	rw "scriptboard/internal/remoteworkspace"
	"testing"
	"time"
)

func TestFileStreamHandshakeAndTruncation(t *testing.T) {
	for _, mode := range []string{"upload", "download", "legacy", "truncated"} {
		t.Run(mode, func(t *testing.T) {
			transport, err := Listen(developmentTransportOptions(t))
			if err != nil {
				t.Fatal(err)
			}
			defer transport.Close()
			payload := bytes.Repeat([]byte("file data"), 22000)
			src := bytes.NewReader(payload)
			var dst bytes.Buffer
			serverErr := make(chan error, 1)
			go func() {
				err := func() error {
					conn, e := transport.Listener.Accept()
					if e != nil {
						return e
					}
					defer conn.Close()
					var req wireRequest
					if e = json.NewDecoder(conn).Decode(&req); e != nil {
						return e
					}
					if req.Operation != workspaceFileOperation {
						return errors.New("wrong operation")
					}
					if mode == "legacy" {
						writeWireResponse(conn, wireResponse{Status: statusError, ErrorCode: "request_invalid", Message: "invalid workspace request"})
						return nil
					}
					writeWireResponse(conn, wireResponse{Status: statusOK})
					var ack [1]byte
					if _, e = io.ReadFull(conn, ack[:]); e != nil || ack[0] != 1 {
						return errors.New("missing stream ack")
					}
					if mode == "upload" {
						b, e := io.ReadAll(&fileFrameReader{source: conn})
						if e != nil || !bytes.Equal(b, payload) {
							return errors.New("incorrect upload body")
						}
					} else {
						if _, e = (fileFrameWriter{conn}).Write(payload); e != nil {
							return e
						}
						if mode == "truncated" {
							return nil
						}
					}
					return fileFrame(conn, fileEnd, nil)
				}()
				serverErr <- err
			}()
			action := "download"
			if mode == "legacy" || mode == "upload" {
				action = "upload"
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			client := NewClient(ClientOptions{Dial: Dial(transport.Endpoint)})
			err = client.TransferFile(ctx, "session-token-fixture-0123456789", rw.Request{Action: action}, src, &dst, nil)
			if e := <-serverErr; e != nil {
				t.Fatal(e)
			}
			switch mode {
			case "legacy":
				if !errors.Is(err, errors.ErrUnsupported) || src.Len() != len(payload) {
					t.Fatal(err, src.Len())
				}
			case "truncated":
				if !errors.Is(err, io.ErrUnexpectedEOF) {
					t.Fatalf("truncated transfer: %v", err)
				}
			default:
				if err != nil || (mode == "download" && !bytes.Equal(dst.Bytes(), payload)) {
					t.Fatal(mode, err)
				}
			}
		})
	}
	for _, input := range [][]byte{{fileData, 0}, {fileData, 0, 0, 0, 3, 1}, {fileEnd, 0, 0}} {
		if _, err := io.ReadAll(&fileFrameReader{source: bytes.NewReader(input)}); !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Fatal(input, err)
		}
	}
}
