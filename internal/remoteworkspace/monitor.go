package remoteworkspace

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sync"
	"time"
	"unicode/utf16"
)

const (
	defaultSampleInterval = 15
	minSampleInterval     = 5
	maxSampleInterval     = 3600
	maxConcurrentSamples  = 8
)

type MonitorOptions struct {
	Enabled         bool
	CPU, Memory     float64
	Consecutive     int
	MutedUntil      int64
	IntervalSeconds int
}

func (o *MonitorOptions) normalizeInterval() error {
	if o.IntervalSeconds == 0 {
		o.IntervalSeconds = defaultSampleInterval
	}
	if o.IntervalSeconds < minSampleInterval || o.IntervalSeconds > maxSampleInterval {
		return fmt.Errorf("sampling interval must be between %d and %d seconds", minSampleInterval, maxSampleInterval)
	}
	return nil
}

type Metric struct {
	Time              int64
	CPU, Memory, Disk float64
	RX, TX            int64
	Error             string
}
type monitorState struct {
	Options        MonitorOptions
	History        []Metric
	head           int
	sequence       uint64
	configRevision uint64
	Failures       int
	Alert          string
	Next           time.Time
	conn           *connection
	cancelSample   context.CancelFunc
}
type MonitorView struct {
	Options MonitorOptions
	History []Metric
	Alert   string
}

const linuxMetrics = `LC_ALL=C; export LC_ALL
ticks() { awk '/^cpu /{printf "%.0f %.0f\n", $2+$3+$4+$7+$8+$9, $5+$6; exit}' /proc/stat; }
set -- $(ticks); b=$1; i=$2; sleep 1; set -- $(ticks)
awk -v b="$(($1-b))" -v i="$(($2-i))" 'BEGIN{printf "%.2f ",((b+i)>0?100*b/(b+i):0)}'
awk '/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{printf "%.2f ",100*(t-a)/t}' /proc/meminfo
df -P / | awk 'END{gsub(/%/,"",$5);printf "%s ",$5}'
awk '{gsub(/:/," ")} NF==17 && $1!="lo"{rx+=$2;tx+=$10}END{printf "%.0f %.0f\n",rx,tx}' /proc/net/dev`
const windowsMetrics = `$o=Get-CimInstance Win32_OperatingSystem; $d=Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'|Select-Object -First 1; $c=(Get-CimInstance Win32_Processor|Measure-Object LoadPercentage -Average).Average; $n=Get-NetAdapterStatistics; [Console]::WriteLine(('{0} {1} {2} {3} {4}' -f $c,[int](100*(1-$o.FreePhysicalMemory/$o.TotalVisibleMemorySize)),[int](100*(1-$d.FreeSpace/$d.Size)),($n|Measure-Object ReceivedBytes -Sum).Sum,($n|Measure-Object SentBytes -Sum).Sum))`

func windowsCommand(script string) string {
	words := utf16.Encode([]rune("$ProgressPreference='SilentlyContinue'; " + script))
	data := make([]byte, len(words)*2)
	for i, v := range words {
		binary.LittleEndian.PutUint16(data[i*2:], v)
	}
	return "powershell.exe -NoProfile -NonInteractive -EncodedCommand " + base64.StdEncoding.EncodeToString(data)
}

type limitedOutput struct {
	buf bytes.Buffer
	mu  sync.Mutex
}

func (b *limitedOutput) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.buf.Len()+len(p) > 256<<10 {
		return 0, errors.New("remote output exceeds limit")
	}
	return b.buf.Write(p)
}
func (s *Service) command(ctx context.Context, key, command string) (string, error) {
	c, _, e := s.connect(ctx, key, false)
	if e != nil {
		return "", e
	}
	defer c.Close()
	return runSSHCommand(ctx, c, command)
}

func runSSHCommand(ctx context.Context, c *connection, command string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	stop := context.AfterFunc(ctx, c.Close)
	defer stop()
	session, e := c.NewSession()
	if e != nil {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		return "", e
	}
	defer session.Close()
	// PowerShell can write progress records to stderr before numeric telemetry.
	var out, diagnostic limitedOutput
	session.Stdout = &out
	session.Stderr = &diagnostic
	e = session.Run(command)
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if e != nil && diagnostic.buf.Len() > 0 {
		return "", fmt.Errorf("%w: %s", e, diagnostic.buf.String())
	}
	return out.buf.String(), e
}

var errMonitorRouteChanged = errors.New("SSH route changed while connecting")

// Background samples own a transport so a stalled exec can be interrupted
// without closing unrelated terminal, file, or database channels.
func (s *Service) monitorConnection(ctx context.Context, key string, v *monitorState) (*connection, error) {
	s.mu.Lock()
	c, revision := v.conn, s.monitorRevision
	s.mu.Unlock()
	if c != nil {
		return c, nil
	}

	c, _, err := s.connect(ctx, key, false)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	err = ctx.Err()
	if err == nil && revision != s.monitorRevision {
		err = errMonitorRouteChanged
	}
	if err == nil {
		v.conn = c
	}
	s.mu.Unlock()
	if err != nil {
		c.Close()
		return nil, err
	}
	go func() {
		_ = c.Wait()
		s.mu.Lock()
		if v.conn == c {
			v.conn = nil
		}
		s.mu.Unlock()
		c.Close()
	}()
	return c, nil
}

func (s *Service) sample(parent context.Context, key string, v *monitorState, started time.Time) {
	ctx, cancel := context.WithTimeout(parent, 18*time.Second)
	defer cancel()
	m := Metric{Time: started.Unix()}
	h, err := s.host(ctx, key)
	skip := err != nil || h.Disabled
	if !skip {
		cmd := linuxMetrics
		if h.Platform == "windows" {
			cmd = windowsCommand(windowsMetrics)
		}
		var c *connection
		c, err = s.monitorConnection(ctx, key, v)
		if err == nil {
			var out string
			out, err = runSSHCommand(ctx, c, cmd)
			if err == nil {
				_, err = fmt.Sscan(out, &m.CPU, &m.Memory, &m.Disk, &m.RX, &m.TX)
			}
		}
		if err != nil {
			m.Error = err.Error()
		}
	}
	s.mu.Lock()
	s.monitorActive--
	v.cancelSample = nil
	if parent.Err() != nil || errors.Is(err, errMonitorRouteChanged) {
		s.mu.Unlock()
		return
	}
	if skip {
		v.Next = time.Now().Add(time.Minute)
		s.mu.Unlock()
		return
	}
	old := v.Alert
	v.appendSample(m)
	abnormal := m.Error != "" || v.Options.CPU > 0 && m.CPU >= v.Options.CPU || v.Options.Memory > 0 && m.Memory >= v.Options.Memory
	if abnormal {
		v.Failures++
	} else {
		v.Failures = 0
	}
	v.Alert = ""
	muted := v.Options.MutedUntil > m.Time
	if v.Failures >= max(1, v.Options.Consecutive) && !muted {
		v.Alert = "threshold"
		if m.Error != "" {
			v.Alert = "offline"
		}
	}
	interval := time.Duration(v.Options.IntervalSeconds) * time.Second
	v.Next = started.Add(interval)
	if m.Error != "" {
		v.Next = time.Now().Add(interval * time.Duration(min(8, max(1, v.Failures))))
	}
	next := v.Alert
	s.mu.Unlock()
	if old != next && !muted && s.Notify != nil {
		if next == "" {
			next = "recovered"
		}
		s.Notify(key, next)
	}
}
func (s *Service) monitor(ctx context.Context, r Request) (any, error) {
	if r.Action == "monitor.index" {
		return s.monitorIndex(ctx, r.Version)
	}
	if r.Action == "monitor.options" || r.Action == "monitor.configure" {
		if err := s.configureMonitor(ctx, r.HostID, r.Monitor); err != nil {
			return nil, err
		}
	}
	if r.Action == "monitor.detail" || r.Action == "monitor.control" {
		h, e := s.host(ctx, r.HostID)
		if e != nil {
			return nil, e
		}
		commands := map[string]string{"logs": "journalctl -n 120 --no-pager", "processes": "ps -eo pid,pcpu,pmem,comm --sort=-pcpu | head -80", "services": "systemctl --no-pager --plain list-units --type=service --all", "containers": "docker ps -a --format '{{.Names}}\t{{.Status}}'"}
		if h.Platform == "windows" {
			commands = map[string]string{"logs": `powershell -NoProfile -Command "Get-WinEvent -LogName System -MaxEvents 60 | Format-List TimeCreated,Id,Message"`, "processes": `powershell -NoProfile -Command "Get-Process | Sort-Object CPU -Descending | Select-Object -First 60 Name,Id,CPU,WorkingSet"`, "services": `powershell -NoProfile -Command "Get-Service | Format-Table Status,Name"`}
		}
		cmd := commands[r.Name]
		if cmd == "" {
			return nil, errors.New("unsupported detail")
		}
		if r.Action == "monitor.control" {
			if h.Platform == "windows" || (r.Name != "services" && r.Name != "containers") || !unitName.MatchString(r.Value) || (r.To != "start" && r.To != "stop") {
				return nil, errors.New("unsupported service operation")
			}
			program := "systemctl"
			if r.Name == "containers" {
				program = "docker"
			}
			cmd = program + " " + r.To + " " + r.Value
		}
		short, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		return s.command(short, r.HostID, cmd)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch r.Action {
	case "monitor.config", "monitor.configure":
		if v := s.samples[r.HostID]; v != nil {
			return v.Options, nil
		}
		return nil, nil
	case "monitor.delta":
		return s.monitorDeltaLocked(r)
	}
	result := map[string]MonitorView{}
	for key, v := range s.samples {
		n := len(v.History)
		if r.Action == "monitor.summary" {
			if !v.Options.Enabled {
				continue
			}
			result[key] = MonitorView{v.Options, chartSamples(v, min(n, 1)), v.Alert}
			continue
		}
		result[key] = MonitorView{v.Options, v.tail(n), v.Alert}
	}
	return result, nil
}

func (s *Service) configureMonitor(ctx context.Context, key string, opt MonitorOptions) error {
	if err := opt.normalizeInterval(); err != nil {
		return err
	}
	s.edit.Lock()
	defer s.edit.Unlock()
	if _, err := s.host(ctx, key); err != nil {
		return err
	}
	raw, err := json.Marshal(opt)
	if err != nil {
		return err
	}
	if err := s.prefer(ctx, "@monitor", key, string(raw)); err != nil {
		return err
	}

	s.mu.Lock()
	v := s.samples[key]
	if v == nil {
		v = &monitorState{}
		s.samples[key] = v
	}
	v.Options = opt
	v.configRevision++
	v.Next = time.Time{}
	var c *connection
	if !opt.Enabled {
		c = v.stopSampling()
	}
	s.mu.Unlock()
	if c != nil {
		c.Close()
	}
	return nil
}

// stopSampling requires the service mutex. The running sample releases its own slot.
func (v *monitorState) stopSampling() *connection {
	if v.cancelSample != nil {
		v.cancelSample()
	}
	c := v.conn
	v.conn = nil
	return c
}

func (s *Service) scheduleSamples(ctx context.Context, now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.life.Err() != nil {
		return
	}
	for key, v := range s.samples {
		if s.monitorActive >= maxConcurrentSamples {
			break
		}
		if !v.Options.Enabled || v.cancelSample != nil || v.Next.After(now) {
			continue
		}
		run, cancel := context.WithCancel(ctx)
		v.cancelSample = cancel
		s.monitorActive++
		s.monitorWorkers.Go(func() {
			defer cancel()
			s.sample(run, key, v, now)
		})
	}
}

var unitName = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,180}$")

func (s *Service) maintain(ctx context.Context) {
	rows, e := s.db.QueryContext(ctx, "SELECT name,value FROM remote_preferences WHERE owner='@monitor'")
	if e == nil {
		for rows.Next() {
			var k, raw string
			var opt MonitorOptions
			if rows.Scan(&k, &raw) == nil && json.Unmarshal([]byte(raw), &opt) == nil && opt.normalizeInterval() == nil {
				s.mu.Lock()
				if s.samples[k] == nil {
					s.samples[k] = &monitorState{Options: opt}
				}
				s.mu.Unlock()
			}
		}
		rows.Close()
	}
	sampling := time.NewTicker(time.Second)
	defer sampling.Stop()
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-sampling.C:
			s.scheduleSamples(ctx, now)
		case now := <-tick.C:
			var stale []*transfer
			s.mu.Lock()
			for k, t := range s.sessions {
				t.mu.Lock()
				idle := now.Sub(t.last)
				ended := t.ended
				t.mu.Unlock()
				if idle > 30*time.Minute || ended && idle > 2*time.Minute {
					delete(s.sessions, k)
					t.conn.Close()
				}
			}
			for _, t := range s.files {
				stale = append(stale, t)
			}
			s.mu.Unlock()
			for _, t := range stale {
				// An active stream owns this handle. Keep sampling other hosts while it runs.
				if !t.mu.TryLock() {
					continue
				}
				expired := now.Sub(t.last) > 10*time.Minute
				if expired {
					t.cleanup()
				}
				t.mu.Unlock()
				if expired {
					s.mu.Lock()
					for k, v := range s.files {
						if v == t {
							delete(s.files, k)
						}
					}
					s.mu.Unlock()
				}
			}
		}
	}
}
func (s *Service) invalidate(key string) {
	s.mu.Lock()
	// A pending dial might still be authenticating through a changed jump host.
	s.monitorRevision++
	var monitorConnections []*connection
	for id, v := range s.samples {
		if key == "" || id == key || v.conn != nil && v.conn.hosts[key] {
			if c := v.stopSampling(); c != nil {
				monitorConnections = append(monitorConnections, c)
			}
			v.Next = time.Time{}
		}
	}
	s.mu.Unlock()
	for _, c := range monitorConnections {
		c.Close()
	}

	s.invalidatePool(key)
	s.mu.Lock()
	var rules []string
	var transfers []*transfer
	for k, v := range s.sessions {
		if key == "" || v.conn.hosts[key] {
			delete(s.sessions, k)
			v.conn.Close()
		}
	}
	for k, v := range s.running {
		v.mu.Lock()
		matches := key == "" || v.rule.HostID == key || v.conn != nil && v.conn.hosts[key]
		v.mu.Unlock()
		if matches {
			rules = append(rules, k)
		}
	}
	for k, v := range s.files {
		if key == "" || v.conn.hosts[key] {
			delete(s.files, k)
			transfers = append(transfers, v)
		}
	}
	s.mu.Unlock()
	for _, k := range rules {
		s.stopRule(k)
	}
	for _, v := range transfers {
		v.close()
	}
}
func (s *Service) Close() {
	s.cancel()
	s.invalidate("")
	// Finish canceled catalog reads and samplers before the owner closes SQLite.
	s.monitorWorkers.Wait()
}
