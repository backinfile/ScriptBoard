package remoteworkspace

import (
	"bytes"
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
	"scriptboard/internal/secretstore"
)

func TestIdentityRenamePreservesCredentials(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "workspace.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, stmt := range SchemaStatements {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	vault, err := secretstore.New(filepath.Join(t.TempDir(), "state"))
	if err != nil {
		t.Fatal(err)
	}
	s := New(db, vault)
	defer s.Close()
	ctx := t.Context()
	id, err := s.Do(ctx, "test", Request{Action: "identity.save", Identity: Identity{Name: "First"}, Credential: Credential{Password: "initial"}})
	if err != nil {
		t.Fatal(err)
	}
	row := func() (string, []byte) {
		t.Helper()
		var name string
		var sealed []byte
		if err := db.QueryRow("SELECT name,secret FROM remote_identities WHERE id=?", id).Scan(&name, &sealed); err != nil {
			t.Fatal(err)
		}
		return name, sealed
	}
	_, initial := row()
	item := Identity{ID: id.(string), Name: "Renamed"}
	if _, err := s.Do(ctx, "test", Request{Action: "identity.rename", Identity: item}); err != nil {
		t.Fatal(err)
	}
	if name, sealed := row(); name != "Renamed" || !bytes.Equal(sealed, initial) {
		t.Fatal("rename must preserve the sealed credential")
	}
	item.Name = "Stale name"
	replace := Request{Action: "identity.replace", Identity: item, Credential: Credential{Password: "replacement"}}
	if _, err := s.Do(ctx, "test", replace); err != nil {
		t.Fatal(err)
	}
	if name, sealed := row(); name != "Renamed" || bytes.Equal(sealed, initial) {
		t.Fatal("credential replacement must preserve the current name")
	}
	if _, err := s.Do(ctx, "test", Request{Action: "identity.delete", ID: item.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Do(ctx, "test", replace); err == nil {
		t.Fatal("stale credential replacement recreated a deleted identity")
	}
}
