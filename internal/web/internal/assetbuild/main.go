// Command assetbuild produces the assets embedded by a plain go build.
package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

var styles = strings.Fields("app.css file-jump.css registries.css resource-workspace.css git-projects.css kubernetes-monitor.css remote-workspace.css")
var scripts = strings.Fields("fullscreen.js kubernetes-topology.js file-jump.js app.js registries.js registry-card-tree.js git-projects.js remote-loader.js remote-update.js")

func bundle(root string, names []string) ([]byte, error) {
	var parts [][]byte
	for _, name := range names {
		data, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			return nil, err
		}
		parts = append(parts, bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n")))
	}
	return bytes.Join(parts, []byte("\n")), nil
}

func outputs(root string) (map[string][]byte, error) {
	css, err := bundle(root, styles)
	if err != nil {
		return nil, err
	}
	js, err := bundle(root, scripts)
	if err != nil {
		return nil, err
	}
	// Keep the public asset version compatible with the bytes served by the eight routes.
	h := sha256.New()
	h.Write(css)
	h.Write([]byte{0})
	h.Write(js)
	for _, name := range strings.Fields("workbench.js markdown-it.min.js purify.min.js highlight.min.js highlight-powershell.min.js highlight-dos.min.js") {
		data, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			return nil, err
		}
		h.Write([]byte{0})
		h.Write(data)
	}
	return map[string][]byte{"app.css": css, "app.js": js, "version": []byte(fmt.Sprintf("%x", h.Sum(nil)[:6]))}, nil
}

func generate() error {
	files, err := outputs("ui/assets")
	if err != nil {
		return err
	}
	if err = os.MkdirAll("bundles", 0755); err != nil {
		return err
	}
	for name, data := range files {
		if err = os.WriteFile(filepath.Join("bundles", name), data, 0644); err != nil {
			return err
		}
	}
	return nil
}

func main() {
	if err := generate(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
