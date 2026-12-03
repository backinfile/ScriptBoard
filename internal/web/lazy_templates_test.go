package web

import (
	"embed"
	"errors"
	"html/template"
	"io"
	"path"
	"strings"
	"sync"
	"testing"
)

//go:embed ui/assets/* ui/templates/*
var webFiles embed.FS

func TestAllPageTemplatesParse(t *testing.T) {
	entries, err := webFiles.ReadDir("ui/templates")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		name := strings.TrimSuffix(entry.Name(), path.Ext(entry.Name()))
		switch name {
		case "settings-navigation", "deferred-region", "database-shared", "mcp-connection-options":
			continue
		}
		t.Run(name, func(t *testing.T) {
			page := parseWebTemplate(name)
			// Contextual escaping resolves every reachable reference before evaluating page data.
			var escapeErr *template.Error
			if err := page.Execute(io.Discard, nil); errors.As(err, &escapeErr) {
				t.Fatal(err)
			}
			if page.Lookup(name) == nil {
				t.Fatal("missing page template")
			}
		})
	}
}

func TestPageTemplateConcurrentFirstUse(t *testing.T) {
	page := mustWebTemplate("remote-workspace")
	var wg sync.WaitGroup
	results := make([]*template.Template, 16)
	for i := range results {
		wg.Go(func() { results[i] = page.load() })
	}
	wg.Wait()
	for _, tpl := range results {
		if tpl != results[0] {
			t.Fatal("concurrent requests parsed the same template twice")
		}
	}
}
