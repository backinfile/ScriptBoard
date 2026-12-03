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

type MonitorOptions struct {
	Enabled     bool
	CPU, Memory float64
	Consecutive int
	MutedUntil  int64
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
	Busy           bool
	Next           time.Time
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
	stop := context.AfterFunc(ctx, c.Close)
	defer stop()
	session, e := c.NewSession()
	if e != nil {
		return "", e
	}
	defer session.Close()
	// PowerShell can write progress records to stderr before numeric telemetry.
	var out, diagnostic limitedOutput
	session.Stdout = &out
	session.Stderr = &diagnostic
	e = session.Run(command)
	if e != nil && diagnostic.buf.Len() > 0 {
		return "", fmt.Errorf("%w: %s", e, diagnostic.buf.String())
	}
	return out.buf.String(), e
}
func (s *Service) sample(ctx context.Context, h Host) {
	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	m := Metric{Time: time.Now().Unix()}
	cmd := linuxMetrics
	if h.Platform == "windows" {
		cmd = windowsCommand(windowsMetrics)
	}
	out, e := s.command(ctx, h.ID, cmd)
	if e == nil {
		_, e = fmt.Sscan(out, &m.CPU, &m.Memory, &m.Disk, &m.RX, &m.TX)
	}
	if e != nil {
		m.Error = e.Error()
	}
	s.mu.Lock()
	v := s.samples[h.ID]
	if v == nil {
		s.mu.Unlock()
		return
	}
	old := v.Alert
	v.Busy = false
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
	interval := 15 * time.Second
	if m.Error != "" {
		interval *= time.Duration(min(8, max(1, v.Failures)))
	}
	v.Next = time.Now().Add(interval)
	next := v.Alert
	s.mu.Unlock()
	if old != next && !muted && s.Notify != nil {
		if next == "" {
			next = "recovered"
		}
		s.Notify(h.ID, next)
	}
}
func (s *Service) monitor(ctx context.Context, r Request) (any, error) {
	if r.Action == "monitor.index" {
		return s.monitorIndex(ctx, r.Version)
	}
	if r.Action == "monitor.options" || r.Action == "monitor.configure" {
		if _, e := s.host(ctx, r.HostID); e != nil {
			return nil, e
		}
		b, _ := json.Marshal(r.Monitor)
		if e := s.prefer(ctx, "@monitor", r.HostID, string(b)); e != nil {
			return nil, e
		}
		s.mu.Lock()
		if s.samples[r.HostID] == nil {
			s.samples[r.HostID] = &monitorState{}
		}
		s.samples[r.HostID].Options = r.Monitor
		s.samples[r.HostID].configRevision++
		s.samples[r.HostID].Next = time.Time{}
		s.mu.Unlock()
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

var unitName = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,180}$")

func (s *Service) maintain(ctx context.Context) {
	rows, e := s.db.QueryContext(ctx, "SELECT name,value FROM remote_preferences WHERE owner='@monitor'")
	if e == nil {
		for rows.Next() {
			var k, raw string
			var opt MonitorOptions
			if rows.Scan(&k, &raw) == nil && json.Unmarshal([]byte(raw), &opt) == nil {
				s.mu.Lock()
				if s.samples[k] == nil {
					s.samples[k] = &monitorState{Options: opt}
				}
				s.mu.Unlock()
			}
		}
		rows.Close()
	}
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick.C:
			var targets []string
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
			for k, v := range s.samples {
				if v.Options.Enabled && !v.Busy && !v.Next.After(now) {
					targets = append(targets, k)
					v.Busy = true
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
			for _, key := range targets {
				h, e := s.host(ctx, key)
				if e == nil && !h.Disabled {
					go s.sample(ctx, h)
				} else {
					s.mu.Lock()
					if v := s.samples[key]; v != nil {
						v.Busy = false
						v.Next = now.Add(time.Minute)
					}
					s.mu.Unlock()
				}
			}
		}
	}
}
func (s *Service) invalidate(key string) {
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
func (s *Service) Close() { s.cancel(); s.invalidate("") }
