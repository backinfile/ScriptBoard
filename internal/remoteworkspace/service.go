package remoteworkspace

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

type Request struct {
	Action, ID, HostID, Name, Value, Path, To, Version string
	Host                                               Host
	Identity                                           Identity
	Credential                                         Credential
	Rule                                               Rule
	Monitor                                            MonitorOptions
	Database                                           Database
	Data                                               []byte
	Offset                                             int64
	Cols, Rows                                         int
	Cursors                                            map[string]MonitorCursor `json:",omitempty"`
	Replace                                            bool
}

func (s *Service) Do(ctx context.Context, owner string, r Request) (any, error) {
	switch r.Action {
	case "file.upload", "file.mkdir", "file.move", "file.delete", "file.commit", "db.save", "db.link", "db.delete":
		release, e := s.Writes.Begin()
		if e != nil {
			return nil, e
		}
		defer release()
	}
	switch r.Action {
	case "host.import-preview", "host.import":
		return s.importConfig(ctx, r)
	case "activity":
		return s.activity(), nil
	case "catalog":
		return s.catalog(ctx, owner)
	case "host.save":
		return s.saveHost(ctx, r.Host)
	case "host.delete":
		return nil, s.removeHost(ctx, r.HostID)
	case "identity.save", "identity.replace":
		return s.saveIdentity(ctx, r.Identity, r.Credential, r.Action == "identity.replace")
	case "identity.rename":
		name := strings.TrimSpace(r.Identity.Name)
		if name == "" {
			return nil, errors.New("identity name is required")
		}
		// A rename only changes metadata, keeping the sealed credential and its live sessions.
		return nil, existingIdentity(s.db.ExecContext(ctx, "UPDATE remote_identities SET name=? WHERE id=?", name, r.Identity.ID))
	case "identity.delete":
		_, err := s.db.ExecContext(ctx, "DELETE FROM remote_identities WHERE id=?", r.ID)
		return nil, err
	case "host.fingerprint", "host.test":
		c, fp, e := s.connect(ctx, r.HostID, r.Action == "host.fingerprint")
		if c != nil {
			defer c.Close()
			s.used(ctx, r.HostID)
		}
		return fp, e
	case "preference":
		return nil, s.prefer(ctx, owner, r.Name, r.Value)
	case "terminal.open":
		return s.openTerminal(ctx, owner, r.HostID, r.Cols, r.Rows)
	case "terminal.read", "terminal.input", "terminal.resize", "terminal.close":
		return s.terminalAction(ctx, owner, r)
	case "rule.save":
		return s.saveRule(ctx, r.Rule)
	case "rule.start":
		return s.startRule(ctx, r.ID)
	case "rule.stop":
		s.edit.Lock()
		defer s.edit.Unlock()
		s.stopRule(r.ID)
		return nil, nil
	case "rule.delete":
		s.edit.Lock()
		defer s.edit.Unlock()
		_, e := s.db.ExecContext(ctx, "DELETE FROM remote_rules WHERE id=?", r.ID)
		if e == nil {
			s.stopRule(r.ID)
		}
		return nil, e
	case "monitor.summary", "monitor.index", "monitor.delta", "monitor.config", "monitor.configure", "monitor.get", "monitor.options", "monitor.detail", "monitor.control":
		return s.monitor(ctx, r)
	case "db.list", "db.link", "db.save", "db.delete", "db.query", "db.objects":
		return s.database(ctx, r)
	}
	if strings.HasPrefix(r.Action, "file.") {
		return s.fileAction(ctx, owner, r)
	}
	return nil, errors.New("unrecognized workspace operation")
}
func (s *Service) Call(ctx context.Context, owner string, r Request) (json.RawMessage, error) {
	v, err := s.Do(ctx, owner, r)
	if err != nil {
		return nil, err
	}
	return json.Marshal(v)
}
