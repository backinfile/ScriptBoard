package remoteworkspace

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"path"
	"strconv"
	"strings"
)

type sshBlock struct {
	patterns []string
	fields   map[string]string
}
type ImportRow struct {
	Name, Address, Jump string
	Existing            bool
}

func matchPatterns(patterns []string, name string) bool {
	ok := false
	for _, p := range patterns {
		negative := strings.HasPrefix(p, "!")
		p = strings.TrimPrefix(p, "!")
		match, _ := path.Match(strings.ToLower(p), strings.ToLower(name))
		if match && negative {
			return false
		}
		if match {
			ok = true
		}
	}
	return ok
}
func parseConfig(text string) ([]sshBlock, []string, error) {
	if len(text) > 512<<10 {
		return nil, nil, errors.New("SSH config exceeds 512 KiB")
	}
	blocks := []sshBlock{{[]string{"*"}, map[string]string{}}}
	var names []string
	seen := map[string]bool{}
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(strings.SplitN(line, "#", 2)[0])
		if line == "" {
			continue
		}
		i := strings.IndexAny(line, " \t=")
		if i < 0 {
			continue
		}
		k := strings.ToLower(line[:i])
		v := strings.Trim(strings.TrimSpace(strings.TrimLeft(line[i:], " \t=")), "\"")
		if k == "host" || k == "match" {
			p := strings.Fields(v)
			if k == "match" {
				p = nil
			}
			blocks = append(blocks, sshBlock{p, map[string]string{}})
			for _, n := range p {
				if !strings.ContainsAny(n, "*?![]") && !seen[n] {
					names = append(names, n)
					seen[n] = true
				}
			}
			continue
		}
		b := blocks[len(blocks)-1]
		if _, ok := b.fields[k]; !ok {
			b.fields[k] = v
		}
	}
	if len(names) == 0 || len(names) > 1000 {
		return nil, nil, errors.New("config must contain 1–1000 named hosts")
	}
	return blocks, names, nil
}
func (s *Service) importConfig(ctx context.Context, r Request) (any, error) {
	blocks, names, e := parseConfig(r.Value)
	if e != nil {
		return nil, e
	}
	s.edit.Lock()
	defer s.edit.Unlock()
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	rows, e := tx.QueryContext(ctx, hostSelect)
	if e != nil {
		return nil, e
	}
	saved := map[string]Host{}
	known := map[string]string{}
	for rows.Next() {
		h, e := scanHost(rows)
		if e != nil {
			rows.Close()
			return nil, e
		}
		if _, dup := saved[h.Name]; dup {
			saved[h.Name] = Host{}
		} else {
			saved[h.Name] = h
		}
		known[h.ID] = h.Jump
	}
	if e = rows.Close(); e != nil {
		return nil, e
	}
	planned := map[string]Host{}
	busy := map[string]bool{}
	var order []Host
	var preview []ImportRow
	var resolve func(string, string, int) (Host, error)
	resolve = func(alias, parent string, depth int) (Host, error) {
		if depth > 8 {
			return Host{}, errors.New("jump chain exceeds eight hosts")
		}
		label := alias
		if parent != "" {
			label += " via " + parent
		}
		if busy[label] {
			return Host{}, fmt.Errorf("cyclic jump chain: %s", alias)
		}
		if h, ok := planned[label]; ok {
			return h, nil
		}
		busy[label] = true
		defer delete(busy, label)
		h, existing := saved[label]
		if existing && h.ID == "" {
			return h, fmt.Errorf("ambiguous existing host: %s", label)
		}
		user, remote := "", alias
		if i := strings.LastIndex(alias, "@"); i >= 0 {
			user, remote = alias[:i], alias[i+1:]
		}
		addr, portString, split := net.SplitHostPort(remote)
		if split == nil {
			remote = addr
		}
		opts := map[string]string{}
		for _, b := range blocks {
			if matchPatterns(b.patterns, remote) {
				for k, v := range b.fields {
					if _, ok := opts[k]; !ok {
						opts[k] = v
					}
				}
			}
		}
		if !existing {
			h = Host{ID: id(), Platform: "linux", Port: 22, Login: r.Name, Address: remote, Name: label}
		}
		if v := opts["hostname"]; v != "" {
			h.Address = strings.ReplaceAll(v, "%h", remote)
		}
		if v := opts["user"]; v != "" {
			h.Login = v
		}
		if user != "" {
			h.Login = user
		}
		if h.Login == "" {
			return h, fmt.Errorf("missing login: %s", alias)
		}
		if portString == "" {
			portString = opts["port"]
		}
		if portString != "" {
			h.Port, e = strconv.Atoi(portString)
			if e != nil || h.Port < 1 || h.Port > 65535 {
				return h, fmt.Errorf("invalid port: %s", alias)
			}
		}
		if parent != "" {
			h.Jump = planned[parent].ID
		} else if jump, ok := opts["proxyjump"]; ok {
			h.Jump = ""
			if jump != "none" {
				last := ""
				for _, hop := range strings.Split(jump, ",") {
					p, err := resolve(hop, last, depth+1)
					if err != nil {
						return h, err
					}
					last = p.Name
					h.Jump = p.ID
				}
			}
		}
		if strings.ContainsAny(h.Address, " \r\n\t/\\") || h.Address == "" {
			return h, fmt.Errorf("invalid address: %s", alias)
		}
		planned[label] = h
		known[h.ID] = h.Jump
		order = append(order, h)
		preview = append(preview, ImportRow{label, h.Address, opts["proxyjump"], existing})
		return h, nil
	}
	for _, n := range names {
		if _, e = resolve(n, "", 0); e != nil {
			return nil, e
		}
	}
	for _, h := range order {
		seen := map[string]bool{}
		for i := h.ID; i != ""; i = known[i] {
			if seen[i] || len(seen) > 8 {
				return nil, fmt.Errorf("invalid jump chain: %s", h.Name)
			}
			seen[i] = true
		}
	}
	if r.Action == "host.import-preview" {
		return preview, nil
	}
	for _, h := range order {
		if e = writeHost(ctx, tx, h); e != nil {
			return nil, e
		}
	}
	if e = tx.Commit(); e != nil {
		return nil, e
	}
	for _, h := range order {
		s.invalidate(h.ID)
	}
	return preview, nil
}

type hostWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}
