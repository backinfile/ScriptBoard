package web

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"scriptboard/internal/mcpaccess"
)

func TestHostTransferExpiryAndCleanup(t *testing.T) {
	root := filepath.Join(t.TempDir(), "transfers")
	store := newHostTransferStore(root)
	t.Cleanup(store.close)
	actor := mcpaccess.Principal{UserID: "user", ClientID: "client", FamilyID: "family"}
	id, _, err := store.stage(actor, "", 2, 0, []byte("a"))
	if err != nil {
		t.Fatal(err)
	}
	store.mu.Lock()
	store.transfers[id].lastUsed = time.Now().Add(-hostTransferIdle - time.Second)
	store.mu.Unlock()

	if _, _, err := store.stage(actor, id, 2, 1, []byte("b")); !errors.Is(err, errHostTransferMissing) {
		t.Fatalf("expired upload returned %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, hostTransferPrefix+id)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expired upload remains on disk: %v", err)
	}

	id, _, err = store.stage(actor, "", 1, 0, []byte("a"))
	if err != nil {
		t.Fatal(err)
	}
	anotherFamily := actor
	anotherFamily.FamilyID = "different-family"
	if _, _, err := store.upload(anotherFamily, id); !errors.Is(err, errHostTransferMissing) {
		t.Fatalf("another token family acquired an upload: %v", err)
	}

	_, release, err := store.upload(actor, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.upload(actor, id); err == nil {
		t.Fatal("the same upload was acquired concurrently")
	}
	store.close()
	release(false)
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
		t.Fatalf("transfer data remains after close: %v, %v", entries, err)
	}
}
