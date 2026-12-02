package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestEmbeddedBundlesAreCurrent(t *testing.T) {
	web := filepath.Join("..", "..")
	files, err := outputs(filepath.Join(web, "ui", "assets"))
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range files {
		got, err := os.ReadFile(filepath.Join(web, "bundles", name))
		if err != nil || !bytes.Equal(got, want) {
			t.Errorf("stale %s: run go generate ./internal/web", name)
		}
	}
}
