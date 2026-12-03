package remoteworkspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/lib/pq"
)

type Database struct {
	CAPath                                                            string
	ID, Name, Engine, HostID, Address, Login, Database, Password, TLS string
	Port                                                              int
}
type SQLResult struct {
	Columns []string
	Rows    [][]any
	More    bool
}
type databaseConn struct {
	net.Conn
	closeStream func()
}

func (c *databaseConn) Close() error { err := c.Conn.Close(); c.closeStream(); return err }
func (s *Service) DialHost(ctx context.Context, host, target string) (net.Conn, error) {
	if host == "" {
		return (&net.Dialer{}).DialContext(ctx, "tcp", target)
	}
	c, err := s.borrow(ctx, host)
	if err != nil {
		return nil, err
	}
	stream, err := c.DialContext(ctx, "tcp", target)
	if err != nil {
		c.Close()
		return nil, err
	}
	local, relay := net.Pipe()
	go func() { defer relay.Close(); defer c.Close(); Relay(relay, stream) }()
	return &databaseConn{local, func() { stream.Close(); c.Close() }}, nil
}
func (s *Service) DatabaseHost(ctx context.Context, engine, key string) (string, error) {
	var host string
	err := s.db.QueryRowContext(ctx, "SELECT host_id FROM remote_database_links WHERE engine=? AND instance_id=?", engine, key).Scan(&host)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return host, err
}

// SaveDatabaseConfig commits the instance metadata and its SSH route together.
// A nil host preserves the route for callers that only update instance settings.
// The previous route is returned when changed so credential failures can undo both.
func SaveDatabaseConfig(ctx context.Context, db *sql.DB, engine, id string, host *string, save func(*sql.Tx, bool) error) (*string, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var prior *string
	if host != nil {
		var current string
		err := tx.QueryRowContext(ctx, "SELECT host_id FROM remote_database_links WHERE engine=? AND instance_id=?", engine, id).Scan(&current)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if current != *host {
			prior = &current
			if *host == "" {
				_, err = tx.ExecContext(ctx, "DELETE FROM remote_database_links WHERE engine=? AND instance_id=?", engine, id)
			} else {
				_, err = tx.ExecContext(ctx, "INSERT INTO remote_database_links(engine,instance_id,host_id) VALUES(?,?,?) ON CONFLICT(engine,instance_id) DO UPDATE SET host_id=excluded.host_id", engine, id, *host)
			}
			if err != nil {
				return nil, err
			}
		}
	}
	if err := save(tx, prior != nil); err != nil {
		return nil, err
	}
	return prior, tx.Commit()
}

func (s *Service) DialDatabase(ctx context.Context, engine, key, target string) (net.Conn, error) {
	host, e := s.DatabaseHost(ctx, engine, key)
	if e != nil {
		return nil, e
	}
	return s.DialHost(ctx, host, target)
}

type pgDialer struct {
	s    *Service
	host string
}

func (d pgDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.s.DialHost(ctx, d.host, addr)
}
func (d pgDialer) Dial(n, a string) (net.Conn, error) { return d.DialTimeout(n, a, 15*time.Second) }
func (d pgDialer) DialTimeout(n, a string, t time.Duration) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(context.Background(), t)
	defer cancel()
	return d.DialContext(ctx, n, a)
}
func (s *Service) database(ctx context.Context, r Request) (any, error) {
	d := r.Database
	switch r.Action {
	case "db.list":
		result := []Database{}
		rows, e := s.db.QueryContext(ctx, `SELECT 'mysql',id,name,host,port FROM mysql_instances UNION ALL SELECT 'redis',id,name,host,port FROM redis_instances`)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var item Database
			if e = rows.Scan(&item.Engine, &item.ID, &item.Name, &item.Address, &item.Port); e != nil {
				rows.Close()
				return nil, e
			}
			result = append(result, item)
		}
		if e = rows.Close(); e != nil {
			return nil, e
		}
		for i := range result {
			result[i].HostID, e = s.DatabaseHost(ctx, result[i].Engine, result[i].ID)
			if e != nil {
				return nil, e
			}
		}
		rows, e = s.db.QueryContext(ctx, "SELECT id,config,COALESCE(host_id,'') FROM remote_postgres ORDER BY name")
		if e != nil {
			return nil, e
		}
		defer rows.Close()
		for rows.Next() {
			var key, raw, host string
			if e = rows.Scan(&key, &raw, &host); e != nil {
				return nil, e
			}
			var pg Database
			if e = json.Unmarshal([]byte(raw), &pg); e != nil {
				return nil, e
			}
			pg.ID = key
			pg.HostID = host
			result = append(result, pg)
		}
		return result, rows.Err()
	case "db.link":
		table := map[string]string{"mysql": "mysql_instances", "redis": "redis_instances"}[d.Engine]
		if table == "" {
			return nil, errors.New("unknown database engine")
		}
		_, err := SaveDatabaseConfig(ctx, s.db, d.Engine, d.ID, &d.HostID, func(tx *sql.Tx, changed bool) error {
			var exists int
			if err := tx.QueryRowContext(ctx, "SELECT 1 FROM "+table+" WHERE id=?", d.ID).Scan(&exists); err != nil || !changed {
				return err
			}
			_, err := tx.ExecContext(ctx, "UPDATE "+table+" SET connection_state='untried',updated_at=? WHERE id=?", time.Now().UnixNano(), d.ID)
			return err
		})
		return nil, err
	case "db.save":
		if d.Engine != "postgres" || strings.TrimSpace(d.Name) == "" || !validEndpoint(net.JoinHostPort(d.Address, strconv.Itoa(d.Port)), false) {
			return nil, errors.New("invalid PostgreSQL connection")
		}
		if d.TLS != "disable" && d.TLS != "require" && d.TLS != "verify-full" {
			return nil, errors.New("invalid TLS mode")
		}
		fresh := d.ID == ""
		if fresh {
			d.ID = id()
		}
		var secret []byte
		var e error
		if d.Password != "" || fresh {
			secret, e = s.vault.Seal("postgres:"+d.ID, []byte(d.Password))
			if e != nil {
				return nil, e
			}
		}
		d.Password = ""
		b, _ := json.Marshal(d)
		_, e = s.db.ExecContext(ctx, `INSERT INTO remote_postgres(id,name,host_id,config,secret) VALUES(?,?,NULLIF(?,''),?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,host_id=excluded.host_id,config=excluded.config,secret=COALESCE(excluded.secret,remote_postgres.secret)`, d.ID, d.Name, d.HostID, string(b), secret)
		return d.ID, e
	case "db.delete":
		_, e := s.db.ExecContext(ctx, "DELETE FROM remote_postgres WHERE id=?", r.ID)
		return nil, e
	}
	var raw, host string
	var secret []byte
	if err := s.db.QueryRowContext(ctx, "SELECT config,COALESCE(host_id,''),secret FROM remote_postgres WHERE id=?", r.ID).Scan(&raw, &host, &secret); err != nil {
		return nil, err
	}
	if e := json.Unmarshal([]byte(raw), &d); e != nil {
		return nil, e
	}
	pass, e := s.vault.Unseal("postgres:"+r.ID, secret)
	if e != nil {
		return nil, e
	}
	defer clear(pass)
	u := url.URL{Scheme: "postgres", User: url.UserPassword(d.Login, string(pass)), Host: net.JoinHostPort(d.Address, strconv.Itoa(d.Port)), Path: "/" + d.Database}
	q := url.Values{"sslmode": {d.TLS}, "connect_timeout": {"12"}}
	if d.TLS == "verify-full" && d.CAPath != "" {
		q.Set("sslrootcert", d.CAPath)
	}
	u.RawQuery = q.Encode()
	connector, e := pq.NewConnector(u.String())
	if e != nil {
		return nil, e
	}
	connector.Dialer(pgDialer{s, host})
	db := sql.OpenDB(connector)
	defer db.Close()
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	tx, e := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	query := strings.TrimSpace(r.Value)
	if r.Action == "db.objects" {
		query = "SELECT table_schema, table_name, table_type FROM information_schema.tables ORDER BY 1,2"
	}
	// PostgreSQL parses one cursor query via the extended protocol, including quoted semicolons and comments.
	cursor, e := tx.PrepareContext(ctx, "DECLARE scriptboard_result NO SCROLL CURSOR FOR "+query)
	if e != nil {
		return nil, e
	}
	defer cursor.Close()
	if _, e = cursor.ExecContext(ctx); e != nil {
		return nil, e
	}
	rows, e := tx.QueryContext(ctx, "FETCH FORWARD 501 FROM scriptboard_result")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	cols, e := rows.Columns()
	if e != nil {
		return nil, e
	}
	result := SQLResult{Columns: cols, Rows: [][]any{}}
	size := 0
	for rows.Next() {
		if len(result.Rows) == 500 {
			result.More = true
			break
		}
		v := make([]any, len(cols))
		p := make([]any, len(cols))
		for i := range v {
			p[i] = &v[i]
		}
		if e = rows.Scan(p...); e != nil {
			return nil, e
		}
		for i, x := range v {
			if b, ok := x.([]byte); ok {
				v[i] = string(b)
			}
			size += len(fmt.Sprint(v[i]))
		}
		if size > 1<<20 {
			result.More = true
			break
		}
		result.Rows = append(result.Rows, v)
	}
	return result, rows.Err()
}
