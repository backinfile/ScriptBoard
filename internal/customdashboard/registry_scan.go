package customdashboard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"log/slog"
	"slices"
	"strings"
	"time"

	"scriptboard/internal/registrymonitor"
)

// ScanProgress is displayed only while a round is in progress.
type ScanProgress struct {
	Checked int `json:"checked"`
	Total   int `json:"total"`
}
type scanFlight struct {
	done chan struct{}
	card Card
	err  error
}
type scanCursor struct {
	TagError   string
	Retained   bool
	RetryTags  map[string][]string
	Timing     registrymonitor.ScanTiming
	Round      uint64
	Started    time.Time
	Pages      []string
	Catalog    []string
	Page       string
	Listed     bool
	Repos      []string
	Index      int
	Tags       []string
	Details    []registrymonitor.TagResult
	TagIndex   int
	TagPages   []string
	TagPage    string
	Candidates []string
}

var errScanDeferred = errors.New("Registry request budget is occupied")

type cardScan struct {
	m          *Manager
	reader     registrymonitor.ScanReader
	card       Card
	cfg        registrymonitor.Config
	rawCursor  string
	generation string
	due        int64
	didRead    bool
	scanCursor
}

func (m *Manager) registryLoop() {
	defer m.wg.Done()
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.scanWake:
		case <-timer.C:
		}
		timer.Reset(m.startDueRegistryScans())
	}
}
func (m *Manager) wakeRegistry() {
	select {
	case m.scanWake <- struct{}{}:
	default:
	}
}
func (m *Manager) startDueRegistryScans() time.Duration {
	rows, err := m.db.QueryContext(m.ctx, `SELECT c.id, COALESCE(s.due,CASE WHEN c.last_attempt_at=0 THEN 0 ELSE c.last_attempt_at+c.refresh_seconds*1000000000 END) AS due FROM custom_dashboard_cards c LEFT JOIN custom_dashboard_registry_scans s ON s.card_id=c.id WHERE c.type='registry' ORDER BY due,c.last_attempt_at,c.id`)
	if err != nil {
		return 5 * time.Second
	}
	now := m.now()
	delay := time.Minute
	var ids []string
	for rows.Next() {
		var id string
		var due int64
		if err = rows.Scan(&id, &due); err != nil {
			break
		}
		if due > now.UnixNano() {
			delay = min(delay, time.Unix(0, due).Sub(now))
			break
		}
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		m.scanMu.Lock()
		if len(m.scanning) >= 4 {
			m.scanMu.Unlock()
			break
		}
		if m.scanning[id] != nil {
			m.scanMu.Unlock()
			continue
		}
		f := m.newFlight(id)
		m.scanMu.Unlock()
		m.wg.Add(1)
		go func() { defer m.wg.Done(); m.executeScan(m.ctx, id, false, f) }()
	}
	return max(delay, 100*time.Millisecond)
}
func (m *Manager) newFlight(id string) *scanFlight {
	f := &scanFlight{done: make(chan struct{})}
	m.scanning[id] = f
	return f
}
func (m *Manager) joinScan(ctx context.Context, id string, manual bool) (Card, error) {
	m.scanMu.Lock()
	if f := m.scanning[id]; f != nil {
		m.scanMu.Unlock()
		select {
		case <-f.done:
			return f.card, f.err
		case <-ctx.Done():
			return Card{}, ctx.Err()
		}
	}
	f := m.newFlight(id)
	m.scanMu.Unlock()
	m.executeScan(ctx, id, manual, f)
	return f.card, f.err
}
func (m *Manager) executeScan(ctx context.Context, id string, manual bool, f *scanFlight) {
	f.card, f.err = m.advanceScan(ctx, id, manual)
	m.scanMu.Lock()
	delete(m.scanning, id)
	close(f.done)
	m.scanMu.Unlock()
	// Wake the scheduler for a continuation or an available worker slot. An
	// unavailable database is retried by the timer rather than in a tight loop.
	if f.err == nil || f.card.LastError != "" {
		m.wakeRegistry()
	}
}

func (m *Manager) loadScan(ctx context.Context, id string) (*cardScan, error) {
	m.registryMutationMu.Lock()
	defer m.registryMutationMu.Unlock()
	card, err := m.getCard(ctx, id)
	if err != nil {
		return nil, err
	}
	if card.Type != CardRegistry {
		return nil, errors.New("Registry 卡片配置已变更")
	}
	s := &cardScan{m: m, reader: m.registry.(registrymonitor.ScanReader), card: card}
	if err = json.Unmarshal(card.Config, &s.cfg); err != nil {
		return nil, err
	}
	load := func() error {
		return m.db.QueryRowContext(ctx, `SELECT generation,cursor,due FROM custom_dashboard_registry_scans WHERE card_id=?`, id).Scan(&s.generation, &s.rawCursor, &s.due)
	}
	err = load()
	if errors.Is(err, sql.ErrNoRows) {
		if _, err = m.db.ExecContext(ctx, `INSERT OR IGNORE INTO custom_dashboard_registry_scans(card_id,generation) VALUES(?,lower(hex(randomblob(16))))`, id); err != nil {
			return nil, err
		}
		err = load()
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal([]byte(s.rawCursor), &s.scanCursor); err != nil {
		return nil, err
	}
	return s, nil
}
func (m *Manager) advanceScan(ctx context.Context, id string, manual bool) (Card, error) {
	s, err := m.loadScan(ctx, id)
	if err != nil {
		return Card{}, err
	}
	if !manual && s.due > m.now().UnixNano() {
		return s.card, nil
	}
	interval := time.Duration(s.card.RefreshSeconds) * time.Second
	if interval <= 0 {
		interval = time.Minute
	}
	if s.Started.IsZero() {
		s.Round++
		s.Started = m.now()
		if !registrymonitor.UsesCatalog(s.cfg.Images) {
			s.setRepos(append([]string(nil), s.cfg.Images...))
		}
	}
	// Each unit has its own deadline; stop admitting work before an outer 20s
	// call can expire. A completed page, repository, or tag is already durable.
	stop := time.Now().Add(7 * time.Second)
	for {
		now := m.now()
		if s.Listed && s.Index >= len(s.Repos) {
			return s.finishRound(ctx, now, interval, manual)
		}
		if !manual && s.Listed && s.Tags == nil && s.Round > 1 {
			at := s.Started.Add(interval * time.Duration(s.Index) / time.Duration(len(s.Repos)))
			if at.After(now) {
				return s.card, s.save(ctx, at, false)
			}
		}
		unit, cancel := context.WithTimeout(ctx, registrymonitor.ScanUnitTimeout+time.Second)
		beforeIndex, beforeListed := s.Index, s.Listed
		s.didRead = false
		err = s.step(unit)
		cancel()
		if ctx.Err() != nil {
			return s.card, ctx.Err()
		}
		if errors.Is(err, errScanDeferred) {
			s.card.Snapshot.RegistryProgress = &ScanProgress{Checked: s.Index, Total: len(s.Repos)}
			return s.card, s.save(ctx, m.now().Add(time.Second), false)
		}
		if err != nil {
			if !s.Listed {
				// Keep the previous inventory through a failed catalog page and retry the
				// same page. Protocol failures reset pagination without removing images.
				s.card.LastError = safeRegistryError(err.Error())
				if saveErr := s.save(ctx, now.Add(interval), false); saveErr != nil {
					return s.card, saveErr
				}
				return s.card, err
			}
			s.failRepository(err)
		}
		progressChanged := beforeIndex != s.Index || beforeListed != s.Listed || s.card.Snapshot.RegistryProgress == nil
		s.card.Snapshot.RegistryProgress = &ScanProgress{Checked: s.Index, Total: len(s.Repos)}
		if progressChanged {
			err = s.save(ctx, now, false)
		} else if s.didRead {
			// Persist tag and page cursors without rewriting the entire dashboard snapshot.
			err = s.checkpoint(ctx, s.m.db, now)
		}
		if err != nil {
			return s.card, err
		}
		if time.Now().After(stop) && (!s.Listed || s.Index < len(s.Repos)) {
			return s.card, nil
		}
	}
}

func (s *cardScan) finishRound(ctx context.Context, now time.Time, interval time.Duration, manual bool) (Card, error) {
	// Use a stable phase across cards and skip missed intervals after a long scan.
	h := fnv.New64a()
	_, _ = h.Write([]byte(s.card.ID))
	offset := time.Duration(h.Sum64() % uint64(interval))
	next := now.Truncate(interval).Add(offset)
	if !next.After(now) {
		next = next.Add(interval)
	}
	// A quick manual refresh also resets the regular due time.
	if manual && next.Sub(s.Started) < interval/2 {
		next = next.Add(interval)
	}
	timing := s.Timing
	elapsed := now.Sub(s.Started)
	count := len(s.Repos)
	order := make(map[string]int, count)
	for i, repo := range s.Repos {
		order[repo] = i
	}
	slices.SortStableFunc(s.card.Snapshot.Images, func(a, b registrymonitor.ImageResult) int { return order[a.Image] - order[b.Image] })
	s.scanCursor = scanCursor{Round: s.Round, RetryTags: s.RetryTags}
	s.card.Snapshot.RegistryProgress = nil
	if err := s.save(ctx, next, true); err != nil {
		return s.card, err
	}
	phases, _ := json.Marshal(timing.Phases)
	slog.Info("Registry scan completed", "card", s.card.ID, "repositories", count, "elapsed_ms", elapsed.Milliseconds(), "budget_wait_ms", timing.WaitMicros/1000, "http_by_phase", string(phases))
	if s.card.LastError != "" {
		return s.card, errors.New(s.card.LastError)
	}
	return s.card, nil
}

func (s *cardScan) read(ctx context.Context, r registrymonitor.ScanRequest) (registrymonitor.ScanRead, error) {
	s.didRead = true
	part, err := s.reader.ReadScan(ctx, s.card.ID, r)
	s.Timing.Add(part.Timing)
	if part.Deferred {
		return part, errScanDeferred
	}
	return part, err
}

func (s *cardScan) step(ctx context.Context) error {
	if !s.Listed {
		return s.readCatalogPage(ctx)
	}
	image := s.Repos[s.Index]
	if s.Tags == nil {
		return s.readTagPage(ctx, image)
	}
	return s.readNextTag(ctx, image)
}

func (s *cardScan) readCatalogPage(ctx context.Context) error {
	page, err := s.read(ctx, registrymonitor.ScanRequest{Page: s.Page})
	if err != nil {
		// A saved pagination cursor may have disappeared while the process was
		// stopped. Rebuild membership from page one on the next attempt.
		if s.Page != "" && (strings.Contains(err.Error(), "HTTP 400") || strings.Contains(err.Error(), "HTTP 404") || strings.Contains(err.Error(), "HTTP 416")) {
			s.Page = ""
			s.Pages = nil
			s.Catalog = nil
		}
		return err
	}
	if len(s.Pages) >= registrymonitor.CatalogPageLimit || (page.Next != "" && (page.Next == s.Page || slices.Contains(s.Pages, page.Next))) {
		s.Pages = nil
		s.Catalog = nil
		s.Page = ""
		return errors.New("Registry 仓库目录分页重复或超过上限")
	}
	for _, name := range page.Names {
		if !slices.Contains(s.Catalog, name) {
			s.Catalog = append(s.Catalog, name)
		}
	}
	if len(s.Catalog) > registrymonitor.CatalogRepositoryLimit {
		s.Pages = nil
		s.Catalog = nil
		s.Page = ""
		return errors.New("Registry 仓库目录超过上限")
	}
	s.Pages = append(s.Pages, s.Page)
	s.Page = page.Next
	if page.Next == "" {
		repos, err := registrymonitor.ExpandRepositories(ctx, s.cfg.Images, s.Catalog)
		if err != nil {
			return err
		}
		s.setRepos(repos)
		s.Pages = nil
		s.Catalog = nil
	}
	return nil
}

func (s *cardScan) readTagPage(ctx context.Context, image string) error {
	data, err := s.read(ctx, registrymonitor.ScanRequest{Image: image, Page: s.TagPage})
	if err != nil {
		return err
	}
	s.Candidates = registrymonitor.MergeDisplayTags(s.Candidates, data.Names)
	if data.Next != "" {
		if len(s.TagPages) >= registrymonitor.CatalogPageLimit || s.TagPage == data.Next || slices.Contains(s.TagPages, data.Next) {
			return errors.New("Registry 标签分页重复或超过上限")
		}
		s.TagPages = append(s.TagPages, s.TagPage)
		s.TagPage = data.Next
		return nil
	}
	s.Tags = s.Candidates
	if retry := s.RetryTags[image]; len(retry) > 0 {
		s.RetryTags[image] = slices.DeleteFunc(retry, func(t string) bool { return !slices.Contains(s.Tags, t) })
	}
	if len(s.Tags) == 0 {
		s.remove(image)
		s.nextRepo()
		return nil
	}
	s.Details = make([]registrymonitor.TagResult, len(s.Tags))
	return nil
}

func (s *cardScan) readNextTag(ctx context.Context, image string) error {
	pos := s.TagIndex
	tag := s.Tags[pos]
	previous := s.previousTag(image, tag)
	// Rotate one of the five historical positions per round. Newly displayed
	// tags always need details even if their historical slot is not due.
	h := fnv.New32a()
	_, _ = h.Write([]byte(image))
	due := slices.Contains(s.RetryTags[image], tag) || s.cfg.FullScan || pos == 0 || previous.Tag == "" || (s.Round+uint64(h.Sum32()))%5 == uint64(pos-1)
	if due {
		part, err := s.read(ctx, registrymonitor.ScanRequest{Image: image, Tag: tag})
		if err != nil {
			if errors.Is(err, errScanDeferred) || ctx.Err() == context.Canceled {
				return err
			}
			s.TagError = safeRegistryError(err.Error())
			if s.RetryTags == nil {
				s.RetryTags = map[string][]string{}
			}
			if !slices.Contains(s.RetryTags[image], tag) {
				s.RetryTags[image] = append(s.RetryTags[image], tag)
			}
			if previous.Tag != "" {
				s.Retained = true
			}
			previous.Tag = tag
			s.Details[pos] = previous
		} else {
			s.Details[pos] = part.Detail
			if retry := s.RetryTags[image]; len(retry) > 0 {
				s.RetryTags[image] = slices.DeleteFunc(retry, func(v string) bool { return v == tag })
				if len(s.RetryTags[image]) == 0 {
					delete(s.RetryTags, image)
				}
			}
		}
	} else {
		s.Details[pos] = previous
	}
	s.TagIndex++
	if s.TagIndex == len(s.Tags) {
		top := s.Details[0]
		item := registrymonitor.ImageResult{Image: image, Tag: top.Tag, Tags: s.Details, CompressedSizeMinBytes: top.CompressedSizeMinBytes, CompressedSizeMaxBytes: top.CompressedSizeMaxBytes, CompressedSizeAvailable: top.CompressedSizeAvailable, PushedAt: top.PushedAt, PushTimeAvailable: top.PushTimeAvailable, TimeSource: top.TimeSource}
		if len(item.Tags) > 5 {
			item.EarliestTag = &s.Details[5]
			item.Tags = item.Tags[:5]
		}
		item.Error = s.TagError
		item.Stale = s.Retained
		s.replace(item)
		if s.TagError == "" {
			s.card.LastSuccessAt = s.m.now().UTC()
		}
		s.nextRepo()
	}
	return nil
}
func (s *cardScan) setRepos(repos []string) {
	s.Listed = true
	s.Repos = repos
	for name := range s.RetryTags {
		if !slices.Contains(repos, name) {
			delete(s.RetryTags, name)
		}
	}
	// Membership is authoritative only after the final catalog page.
	s.card.Snapshot.Images = slices.DeleteFunc(s.card.Snapshot.Images, func(v registrymonitor.ImageResult) bool { return !slices.Contains(repos, v.Image) })
}
func (s *cardScan) previousTag(image, tag string) registrymonitor.TagResult {
	for _, v := range s.card.Snapshot.Images {
		if v.Image == image {
			for _, t := range v.Tags {
				if t.Tag == tag {
					return t
				}
			}
			if v.EarliestTag != nil && v.EarliestTag.Tag == tag {
				return *v.EarliestTag
			}
		}
	}
	return registrymonitor.TagResult{}
}
func (s *cardScan) failRepository(err error) {
	name := s.Repos[s.Index]
	item := registrymonitor.ImageResult{Image: name}
	for _, v := range s.card.Snapshot.Images {
		if v.Image == name {
			item = v
			break
		}
	}
	item.Error = safeRegistryError(err.Error())
	item.Stale = item.Tag != ""
	s.replace(item)
	s.nextRepo()
}
func (s *cardScan) nextRepo() {
	s.Index++
	s.TagIndex = 0
	s.TagError = ""
	s.Retained = false
	s.Candidates = nil
	s.TagPages = nil
	s.TagPage = ""
	s.Tags = nil
	s.Details = nil
}
func (s *cardScan) replace(item registrymonitor.ImageResult) {
	for i, v := range s.card.Snapshot.Images {
		if v.Image == item.Image {
			s.card.Snapshot.Images[i] = item
			return
		}
	}
	s.card.Snapshot.Images = append(s.card.Snapshot.Images, item)
}
func (s *cardScan) remove(image string) {
	s.card.Snapshot.Images = slices.DeleteFunc(s.card.Snapshot.Images, func(v registrymonitor.ImageResult) bool { return v.Image == image })
}
func (s *cardScan) save(ctx context.Context, next time.Time, complete bool) error {
	now := s.m.now().UTC()
	s.card.LastAttemptAt = now
	if s.Listed || complete {
		failures := 0
		for _, v := range s.card.Snapshot.Images {
			if v.Error != "" {
				failures++
			}
		}
		s.card.LastError = ""
		if failures > 0 {
			s.card.LastError = fmt.Sprintf("%d 个镜像刷新失败", failures)
		}
	}
	s.card.Stale = s.card.LastError != "" && !s.card.LastSuccessAt.IsZero()
	s.card.Snapshot.Diagnostic = nil
	if s.card.LastError != "" {
		s.card.Snapshot.Diagnostic = &RequestDiagnostic{Code: DiagnosticRegistryManifest, Stage: "registry_scan", Summary: s.card.LastError, URL: redactRequestURL(s.cfg.Endpoint), AttemptedAt: now}
	}
	if complete && len(s.card.Snapshot.Images) == 0 {
		s.card.LastSuccessAt = now
	}
	snapshot, err := json.Marshal(s.card.Snapshot)
	if err != nil {
		return err
	}
	tx, err := s.m.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// A concurrent edit deletes this generation. Its old result must not
	// overwrite the new connection or resurrect a deleted card.
	if err = s.checkpoint(ctx, tx, next); err != nil {
		return err
	}
	var success int64
	if !s.card.LastSuccessAt.IsZero() {
		success = s.card.LastSuccessAt.UnixNano()
	}
	_, err = tx.ExecContext(ctx, `UPDATE custom_dashboard_cards SET snapshot_json=?,last_error=?,last_attempt_at=?,last_success_at=?,updated_at=? WHERE id=?`, string(snapshot), s.card.LastError, now.UnixNano(), success, now.UnixNano(), s.card.ID)
	if err != nil {
		return err
	}
	return tx.Commit()
}

type scanWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func (s *cardScan) checkpoint(ctx context.Context, w scanWriter, next time.Time) error {
	cursor, err := json.Marshal(s.scanCursor)
	if err != nil {
		return err
	}
	// Guard the cursor as well as the binding generation if two processes overlap.
	result, err := w.ExecContext(ctx, `UPDATE custom_dashboard_registry_scans SET cursor=?,due=? WHERE card_id=? AND generation=? AND cursor=? AND due=?`, string(cursor), next.UnixNano(), s.card.ID, s.generation, s.rawCursor, s.due)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n != 1 {
		return sql.ErrNoRows
	}
	s.rawCursor = string(cursor)
	s.due = next.UnixNano()
	return nil
}
