// Package remoteworkspace owns registered SSH hosts and their live Broker channels.
package remoteworkspace

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"scriptboard/internal/secretstore"
)

var SchemaStatements = []string{
	`CREATE TABLE IF NOT EXISTS remote_database_links (engine TEXT NOT NULL,instance_id TEXT NOT NULL,host_id TEXT NOT NULL REFERENCES remote_hosts(id) ON DELETE RESTRICT,PRIMARY KEY(engine,instance_id))`,
	`CREATE TABLE IF NOT EXISTS remote_postgres (id TEXT PRIMARY KEY,name TEXT NOT NULL,host_id TEXT REFERENCES remote_hosts(id) ON DELETE RESTRICT,config TEXT NOT NULL,secret BLOB)`,
	`CREATE TABLE IF NOT EXISTS remote_identities (id TEXT PRIMARY KEY, name TEXT NOT NULL, secret BLOB NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS remote_hosts (id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, port INTEGER NOT NULL, login TEXT NOT NULL, identity_id TEXT REFERENCES remote_identities(id), jump_id TEXT REFERENCES remote_hosts(id) ON DELETE SET NULL, fingerprint TEXT NOT NULL, folder TEXT NOT NULL, tags TEXT NOT NULL, favorite INTEGER NOT NULL, disabled INTEGER NOT NULL, platform TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0)`,
	`CREATE TABLE IF NOT EXISTS remote_rules (id TEXT PRIMARY KEY, host_id TEXT NOT NULL REFERENCES remote_hosts(id) ON DELETE CASCADE, config TEXT NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS remote_preferences (owner TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(owner,name))`,
}

type Host struct {
	ID, Name, Address, Login, Identity, Jump, Fingerprint, Folder, Tags, Platform string
	Port                                                                          int
	Favorite, Disabled                                                            bool
	Seen                                                                          int64
}
type Credential struct{ Password, PrivateKey, Passphrase string }
type Identity struct{ ID, Name string }
type Catalog struct {
	Hosts       []Host
	Identities  []Identity
	Rules       []Rule
	Preferences map[string]string
}
type Service struct {
	Notify          func(hostID, state string)
	poolMu          sync.Mutex
	pool            map[string]*pooled
	Writes          WriteGate
	db              *sql.DB
	vault           *secretstore.Store
	mu              sync.Mutex
	edit            sync.Mutex
	sessions        map[string]*terminal
	running         map[string]*forward
	files           map[string]*transfer
	monitorInstance string
	monitorRevision uint64
	monitorActive   int
	samples         map[string]*monitorState
	life            context.Context
	started         bool
	monitorWorkers  sync.WaitGroup
	cancel          context.CancelFunc
}

func New(db *sql.DB, vault *secretstore.Store) *Service {
	ctx, cancel := context.WithCancel(context.Background())
	s := &Service{monitorInstance: id(), db: db, vault: vault, sessions: make(map[string]*terminal), running: make(map[string]*forward), files: make(map[string]*transfer), samples: make(map[string]*monitorState), life: ctx, cancel: cancel}

	return s
}
func (s *Service) Start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.started || s.life.Err() != nil {
		return
	}
	s.started = true
	s.monitorWorkers.Go(func() { s.maintain(s.life) })
}
func id() string { return rand.Text() }

type scanner interface{ Scan(...any) error }

const hostSelect = "SELECT id,name,address,port,login,COALESCE(identity_id,''),COALESCE(jump_id,''),fingerprint,folder,tags,favorite,disabled,platform,seen FROM remote_hosts"

func scanHost(r scanner) (Host, error) {
	var h Host
	err := r.Scan(&h.ID, &h.Name, &h.Address, &h.Port, &h.Login, &h.Identity, &h.Jump, &h.Fingerprint, &h.Folder, &h.Tags, &h.Favorite, &h.Disabled, &h.Platform, &h.Seen)
	return h, err
}
func (s *Service) host(ctx context.Context, id string) (Host, error) {
	return scanHost(s.db.QueryRowContext(ctx, hostSelect+" WHERE id=?", id))
}
func (s *Service) catalog(ctx context.Context, owner string) (Catalog, error) {
	c := Catalog{Hosts: []Host{}, Identities: []Identity{}, Rules: []Rule{}, Preferences: map[string]string{}}
	rows, err := s.db.QueryContext(ctx, hostSelect+" ORDER BY favorite DESC,folder,name")
	if err != nil {
		return c, err
	}
	for rows.Next() {
		h, e := scanHost(rows)
		if e != nil {
			rows.Close()
			return c, e
		}
		c.Hosts = append(c.Hosts, h)
	}
	if err = rows.Close(); err != nil {
		return c, err
	}
	rows, err = s.db.QueryContext(ctx, "SELECT id,name FROM remote_identities ORDER BY name")
	if err != nil {
		return c, err
	}
	for rows.Next() {
		var v Identity
		if e := rows.Scan(&v.ID, &v.Name); e != nil {
			rows.Close()
			return c, e
		}
		c.Identities = append(c.Identities, v)
	}
	if err = rows.Close(); err != nil {
		return c, err
	}
	rows, err = s.db.QueryContext(ctx, "SELECT id,host_id,config FROM remote_rules ORDER BY rowid")
	if err != nil {
		return c, err
	}
	for rows.Next() {
		r, e := readRule(rows)
		if e != nil {
			rows.Close()
			return c, e
		}
		s.ruleStatus(&r)
		c.Rules = append(c.Rules, r)
	}
	if err = rows.Close(); err != nil {
		return c, err
	}
	rows, err = s.db.QueryContext(ctx, "SELECT name,value FROM remote_preferences WHERE owner=?", owner)
	if err != nil {
		return c, err
	}
	defer rows.Close()
	for rows.Next() {
		var k, v string
		if err = rows.Scan(&k, &v); err != nil {
			return c, err
		}
		c.Preferences[k] = v
	}
	return c, rows.Err()
}
func existingIdentity(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return errors.New("identity not found")
	}
	return err
}

func (s *Service) saveIdentity(ctx context.Context, i Identity, c Credential, replace bool) (string, error) {
	s.edit.Lock()
	defer s.edit.Unlock()
	if (!replace && strings.TrimSpace(i.Name) == "") || c.PrivateKey == "" && c.Password == "" {
		return "", errors.New("identity needs a name and password or private key")
	}
	if i.ID == "" && !replace {
		i.ID = id()
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	defer clear(raw)
	sealed, err := s.vault.Seal("remote-ssh:"+i.ID, raw)
	if err != nil {
		return "", err
	}
	if replace {
		err = existingIdentity(s.db.ExecContext(ctx, "UPDATE remote_identities SET secret=? WHERE id=?", sealed, i.ID))
	} else {
		_, err = s.db.ExecContext(ctx, "INSERT INTO remote_identities(id,name,secret) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,secret=excluded.secret", i.ID, i.Name, sealed)
	}
	if err == nil {
		rows, e := s.db.QueryContext(ctx, "SELECT id FROM remote_hosts WHERE identity_id=?", i.ID)
		if e != nil {
			return "", e
		}
		var affected []string
		for rows.Next() {
			var k string
			if e = rows.Scan(&k); e != nil {
				rows.Close()
				return "", e
			}
			affected = append(affected, k)
		}
		if e = rows.Close(); e != nil {
			return "", e
		}
		for _, k := range affected {
			s.invalidate(k)
		}
	}
	return i.ID, err
}
func (s *Service) saveHost(ctx context.Context, h Host) (string, error) {
	s.edit.Lock()
	defer s.edit.Unlock()
	h.Address = strings.TrimSpace(h.Address)
	h.Name = strings.TrimSpace(h.Name)
	h.Login = strings.TrimSpace(h.Login)
	if h.Name == "" || h.Address == "" || h.Login == "" || strings.ContainsAny(h.Address, " /\\\r\n\t") || h.Port < 1 || h.Port > 65535 {
		return "", errors.New("invalid SSH host name, address, login or port")
	}
	if h.Platform != "windows" {
		h.Platform = "linux"
	}
	if h.ID == "" {
		h.ID = id()
	}
	seen := map[string]bool{h.ID: true}
	for j := h.Jump; j != ""; {
		if seen[j] || len(seen) > 8 {
			return "", errors.New("invalid jump chain")
		}
		seen[j] = true
		parent, err := s.host(ctx, j)
		if err != nil {
			return "", err
		}
		j = parent.Jump
	}
	old, readErr := s.host(ctx, h.ID)
	if readErr != nil && !errors.Is(readErr, sql.ErrNoRows) {
		return "", readErr
	}
	err := writeHost(ctx, s.db, h)
	if err == nil && readErr == nil && (old.Address != h.Address || old.Port != h.Port || old.Login != h.Login || old.Identity != h.Identity || old.Jump != h.Jump || old.Disabled != h.Disabled || old.Fingerprint != h.Fingerprint) {
		s.invalidate(h.ID)
	}
	return h.ID, err
}
func (s *Service) removeHost(ctx context.Context, key string) error {
	s.edit.Lock()
	defer s.edit.Unlock()
	var uses int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM remote_hosts WHERE jump_id=?", key).Scan(&uses); err != nil {
		return err
	}
	if uses > 0 {
		return fmt.Errorf("used as a jump host by %d host(s)", uses)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = tx.QueryRowContext(ctx, "SELECT (SELECT COUNT(*) FROM remote_database_links WHERE host_id=?)+(SELECT COUNT(*) FROM remote_postgres WHERE host_id=?)", key, key).Scan(&uses); err != nil {
		return err
	}
	if uses > 0 {
		return fmt.Errorf("detach %d database connection(s) before deleting this host", uses)
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM remote_hosts WHERE id=?", key); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM remote_preferences WHERE owner='@monitor' AND name=?", key); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.invalidate(key)
	s.mu.Lock()
	delete(s.samples, key)
	s.mu.Unlock()
	return nil
}
func (s *Service) prefer(ctx context.Context, user, name, value string) error {
	if len(name) == 0 || len(name) > 128 || len(value) > 512*1024 {
		return errors.New("preference exceeds limit")
	}
	_, err := s.db.ExecContext(ctx, "INSERT INTO remote_preferences(owner,name,value) VALUES(?,?,?) ON CONFLICT(owner,name) DO UPDATE SET value=excluded.value", user, name, value)
	return err
}
func address(h Host) string {
	return net.JoinHostPort(strings.Trim(h.Address, "[]"), strconv.Itoa(h.Port))
}
func (s *Service) used(ctx context.Context, key string) {
	_, _ = s.db.ExecContext(ctx, "UPDATE remote_hosts SET seen=? WHERE id=?", time.Now().Unix(), key)
}

func writeHost(ctx context.Context, w hostWriter, h Host) error {
	_, err := w.ExecContext(ctx, `INSERT INTO remote_hosts(id,name,address,port,login,identity_id,jump_id,fingerprint,folder,tags,favorite,disabled,platform) VALUES(?,?,?,?,?,NULLIF(?,''),NULLIF(?,''),?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,address=excluded.address,port=excluded.port,login=excluded.login,identity_id=excluded.identity_id,jump_id=excluded.jump_id,fingerprint=excluded.fingerprint,folder=excluded.folder,tags=excluded.tags,favorite=excluded.favorite,disabled=excluded.disabled,platform=excluded.platform`, h.ID, h.Name, h.Address, h.Port, h.Login, h.Identity, h.Jump, h.Fingerprint, h.Folder, h.Tags, h.Favorite, h.Disabled, h.Platform)
	return err
}
