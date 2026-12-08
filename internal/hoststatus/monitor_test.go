package hoststatus

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

type sequenceProbe struct {
	mu      sync.Mutex
	samples []RawSample
	next    int
}

func (p *sequenceProbe) Facts(context.Context) (Facts, error) {
	return Facts{Hostname: "test-host", LogicalCores: 4, TotalMemoryBytes: 1000}, nil
}

func (p *sequenceProbe) Sample(context.Context) RawSample {
	p.mu.Lock()
	defer p.mu.Unlock()
	index := p.next
	if index >= len(p.samples) {
		index = len(p.samples) - 1
	} else {
		p.next++
	}
	return p.samples[index]
}

func openMonitorDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "monitor.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE host_metric_minutes (
		bucket_at INTEGER PRIMARY KEY,
		sample_count INTEGER NOT NULL,
		average_json TEXT NOT NULL,
		maximum_json TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestMonitorDerivesRatesFromConsecutiveSamples(t *testing.T) {
	base := time.Unix(1_700_000_000, 0).UTC()
	probe := &sequenceProbe{samples: []RawSample{
		{
			At:       base,
			CPU:      &CPUCounters{TotalSeconds: 100, IdleSeconds: 60, UserSeconds: 20, SystemSeconds: 10, IOWaitSeconds: 2, IOWaitAvailable: true},
			Disks:    map[string]DiskCounters{"disk0": {ReadBytes: 100, WriteBytes: 200, Reads: 10, Writes: 20, ReadTimeMS: 100, WriteTimeMS: 200}},
			Networks: map[string]NetworkCounters{"eth0": {ReceivedBytes: 1000, SentBytes: 500, ReceivedErrors: 1, SentErrors: 2, ReceivedDrops: 3, SentDrops: 4}},
		},
		{
			At:       base.Add(5 * time.Second),
			CPU:      &CPUCounters{TotalSeconds: 110, IdleSeconds: 65, UserSeconds: 23, SystemSeconds: 11, IOWaitSeconds: 3, IOWaitAvailable: true},
			Load:     &[3]float64{1.25, 0.75, 0.5},
			Disks:    map[string]DiskCounters{"disk0": {ReadBytes: 600, WriteBytes: 1200, Reads: 20, Writes: 30, ReadTimeMS: 150, WriteTimeMS: 280}},
			Networks: map[string]NetworkCounters{"eth0": {ReceivedBytes: 1500, SentBytes: 1000, ReceivedErrors: 5, SentErrors: 6, ReceivedDrops: 7, SentDrops: 8}},
		},
	}}
	monitor, err := New(openMonitorDB(t), probe, Options{Interval: time.Hour, Retention: 24 * time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)

	monitor.Collect(context.Background())
	first, err := monitor.Overview(context.Background(), Range15Minutes)
	if err != nil {
		t.Fatal(err)
	}
	if first.Current.CPU != nil || first.Current.Disk != nil || first.Current.Network != nil {
		t.Fatalf("first cumulative sample must not invent rates: %#v", first.Current)
	}

	monitor.Collect(context.Background())
	overview, err := monitor.Overview(context.Background(), Range15Minutes)
	if err != nil {
		t.Fatal(err)
	}
	if overview.Current.CPU == nil || overview.Current.CPU.UsedPercent != 50 {
		t.Fatalf("CPU = %#v, want 50%%", overview.Current.CPU)
	}
	if overview.Current.CPU.UserPercent != 30 || overview.Current.CPU.SystemPercent != 10 || overview.Current.CPU.IOWaitPercent != 10 || !overview.Current.CPU.IOWaitAvailable {
		t.Fatalf("CPU composition = %#v", overview.Current.CPU)
	}
	if overview.Current.CPU.Load1 == nil || *overview.Current.CPU.Load1 != 1.25 || overview.Current.CPU.Load5 == nil || *overview.Current.CPU.Load5 != 0.75 || overview.Current.CPU.Load15 == nil || *overview.Current.CPU.Load15 != 0.5 {
		t.Fatalf("CPU load = %#v", overview.Current.CPU)
	}
	if overview.Current.Disk == nil || overview.Current.Disk.ReadBytesPerSecond != 100 || overview.Current.Disk.WriteBytesPerSecond != 200 {
		t.Fatalf("disk = %#v", overview.Current.Disk)
	}
	if len(overview.Current.Disks) != 1 || overview.Current.Disks[0].ReadOperationsPerSecond != 2 || overview.Current.Disks[0].WriteOperationsPerSecond != 2 || overview.Current.Disks[0].ReadLatencyMS == nil || *overview.Current.Disks[0].ReadLatencyMS != 5 || overview.Current.Disks[0].WriteLatencyMS == nil || *overview.Current.Disks[0].WriteLatencyMS != 8 {
		t.Fatalf("disk device = %#v", overview.Current.Disks)
	}
	if overview.Current.Network == nil || overview.Current.Network.ReceivedBytesPerSecond != 100 || overview.Current.Network.SentBytesPerSecond != 100 {
		t.Fatalf("network = %#v", overview.Current.Network)
	}
	if len(overview.Current.Interfaces) != 1 || overview.Current.Interfaces[0].ReceivedErrors != 5 || overview.Current.Interfaces[0].SentErrors != 6 || overview.Current.Interfaces[0].ReceivedDrops != 7 || overview.Current.Interfaces[0].SentDrops != 8 {
		t.Fatalf("network interface = %#v", overview.Current.Interfaces)
	}
}

func TestSampleMetricsIncludesDetailedValuesOnlyWhenAvailable(t *testing.T) {
	readLatency, writeLatency := 3.5, 7.25
	load1, load5, load15 := 1.5, 1.25, 1.0
	values := sampleMetrics(Sample{
		CPU:    &CPU{UsedPercent: 60, UserPercent: 35, SystemPercent: 20, IOWaitPercent: 5, IOWaitAvailable: true, Load1: &load1, Load5: &load5, Load15: &load15},
		Memory: &Memory{UsedPercent: 70, UsedBytes: 700, SwapAvailable: true, SwapUsedBytes: 120, SwapUsedPercent: 12, CommittedAvailable: true, CommittedBytes: 800, CommitLimitBytes: 1200},
		Disk:   &DiskSummary{ReadBytesPerSecond: 100, WriteBytesPerSecond: 200, ReadOperationsPerSecond: 3, WriteOperationsPerSecond: 4},
		Disks:  []Disk{{ID: "disk0", ReadBytesPerSecond: 100, WriteBytesPerSecond: 200, ReadOperationsPerSecond: 3, WriteOperationsPerSecond: 4, ReadLatencyMS: &readLatency, WriteLatencyMS: &writeLatency}},
	})
	for key, want := range map[string]float64{
		"cpu.userPercent": 35, "cpu.systemPercent": 20, "cpu.ioWaitPercent": 5,
		"cpu.load1": 1.5, "cpu.load5": 1.25, "cpu.load15": 1,
		"memory.swapUsedBytes": 120, "memory.swapUsedPercent": 12,
		"memory.committedBytes": 800, "memory.commitLimitBytes": 1200,
		"disk.readOperationsPerSecond": 3, "disk.writeOperationsPerSecond": 4,
	} {
		if got := values.Values[key]; got != want {
			t.Errorf("%s = %v, want %v", key, got, want)
		}
	}
	for key, want := range map[string]float64{"readOperationsPerSecond": 3, "writeOperationsPerSecond": 4, "readLatencyMS": 3.5, "writeLatencyMS": 7.25} {
		if got := values.Disks["disk0"][key]; got != want {
			t.Errorf("disk %s = %v, want %v", key, got, want)
		}
	}

	withoutOptional := sampleMetrics(Sample{CPU: &CPU{}, Memory: &Memory{}, Disks: []Disk{{ID: "idle"}}})
	for _, key := range []string{"cpu.ioWaitPercent", "cpu.load1", "memory.swapUsedBytes", "memory.committedBytes"} {
		if _, found := withoutOptional.Values[key]; found {
			t.Errorf("unavailable metric %s was persisted", key)
		}
	}
	if _, found := withoutOptional.Disks["idle"]["readLatencyMS"]; found {
		t.Fatal("unavailable disk latency was persisted")
	}
}

func TestCapabilitiesFollowCollectedAvailabilityInsteadOfPlatformAssumptions(t *testing.T) {
	load := floatPointer(1)
	sample := Sample{
		CPU:     &CPU{IOWaitAvailable: true, Load1: load, Load5: load, Load15: load},
		Memory:  &Memory{SwapAvailable: true, CommittedAvailable: true},
		Process: &Process{OpenFilesAvailable: true},
		Disks:   []Disk{{ReadLatencyMS: floatPointer(1)}},
	}
	got := capabilities(sample)
	for _, key := range []string{"loadAverage", "cpuIOWait", "swapMemory", "committedMemory", "diskLatency", "processOpenFiles"} {
		if !got[key] {
			t.Errorf("capability %s = false", key)
		}
	}
	if got["processHandles"] {
		t.Fatal("handles capability was inferred without collected data")
	}
}

func TestMonitorPersistsMinuteAverageAndPeak(t *testing.T) {
	base := time.Unix(1_700_000_040, 0).UTC()
	now := base.Add(70 * time.Second)
	probe := &sequenceProbe{samples: []RawSample{
		{At: base, Memory: &Memory{TotalBytes: 1000, UsedBytes: 100, AvailableBytes: 900, UsedPercent: 10}},
		{At: base.Add(5 * time.Second), Memory: &Memory{TotalBytes: 1000, UsedBytes: 900, AvailableBytes: 100, UsedPercent: 90}},
		{At: base.Add(65 * time.Second), Memory: &Memory{TotalBytes: 1000, UsedBytes: 500, AvailableBytes: 500, UsedPercent: 50}},
	}}
	monitor, err := New(openMonitorDB(t), probe, Options{Interval: time.Hour, Retention: 24 * time.Hour, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)
	monitor.Collect(context.Background())
	monitor.Collect(context.Background())
	monitor.Collect(context.Background())

	overview, err := monitor.Overview(context.Background(), Range1Hour)
	if err != nil {
		t.Fatal(err)
	}
	if len(overview.Series) != 1 {
		t.Fatalf("series count = %d, want 1", len(overview.Series))
	}
	point := overview.Series[0]
	if got := point.Average.Values["memory.usedPercent"]; got != 50 {
		t.Fatalf("average = %v", got)
	}
	if got := point.Maximum.Values["memory.usedPercent"]; got != 90 {
		t.Fatalf("maximum = %v", got)
	}
}

func TestMonitorPersistsAndSerializesDuplexDiskAndNetworkHistory(t *testing.T) {
	base := time.Unix(1_700_000_040, 0).UTC()
	now := base.Add(70 * time.Second)
	probe := &sequenceProbe{samples: []RawSample{
		{At: base, Disks: map[string]DiskCounters{"disk0": {ReadBytes: 100, WriteBytes: 200}}, Networks: map[string]NetworkCounters{"eth0": {ReceivedBytes: 300, SentBytes: 400}}},
		{At: base.Add(5 * time.Second), Disks: map[string]DiskCounters{"disk0": {ReadBytes: 600, WriteBytes: 1200}}, Networks: map[string]NetworkCounters{"eth0": {ReceivedBytes: 1800, SentBytes: 2400}}},
		{At: base.Add(65 * time.Second), Disks: map[string]DiskCounters{"disk0": {ReadBytes: 700, WriteBytes: 1300}}, Networks: map[string]NetworkCounters{"eth0": {ReceivedBytes: 1900, SentBytes: 2500}}},
	}}
	monitor, err := New(openMonitorDB(t), probe, Options{Interval: time.Hour, Retention: 24 * time.Hour, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)
	monitor.Collect(context.Background())
	monitor.Collect(context.Background())
	monitor.Collect(context.Background())

	overview, err := monitor.Overview(context.Background(), Range1Hour)
	if err != nil {
		t.Fatal(err)
	}
	if len(overview.Series) != 1 {
		t.Fatalf("series count = %d, want 1", len(overview.Series))
	}
	values := overview.Series[0].Average.Values
	for key, want := range map[string]float64{
		"disk.readBytesPerSecond": 100, "disk.writeBytesPerSecond": 200,
		"network.receivedBytesPerSecond": 300, "network.sentBytesPerSecond": 400,
	} {
		if got := values[key]; got != want {
			t.Errorf("%s = %v, want %v", key, got, want)
		}
	}
	payload, err := json.Marshal(overview)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"disk.readBytesPerSecond", "disk.writeBytesPerSecond", "network.receivedBytesPerSecond", "network.sentBytesPerSecond"} {
		if !strings.Contains(string(payload), key) {
			t.Errorf("overview JSON missing %q: %s", key, payload)
		}
	}
}

func TestOverviewHistoryUsesRangeSpecificBoundedSummarySeries(t *testing.T) {
	base := time.Unix(1_700_000_000, 0).UTC().Truncate(time.Minute)
	now := base.Add(24 * time.Hour)
	db := openMonitorDB(t)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	statement, err := tx.Prepare(`INSERT INTO host_metric_minutes(bucket_at, sample_count, average_json, maximum_json) VALUES (?, ?, ?, ?)`)
	if err != nil {
		t.Fatal(err)
	}
	for minute := range 24 * 60 {
		average, err := json.Marshal(MetricValues{
			Values:      map[string]float64{"memory.usedPercent": float64((minute % 5) * 10), "process.cpuPercent": 25},
			Filesystems: map[string]map[string]float64{"fs0": {"usedPercent": 70}},
			Disks:       map[string]map[string]float64{"disk0": {"readBytesPerSecond": 100}},
			Networks:    map[string]map[string]float64{"eth0": {"receivedBytesPerSecond": 200}},
		})
		if err != nil {
			t.Fatal(err)
		}
		maximum, err := json.Marshal(MetricValues{
			Values:      map[string]float64{"memory.usedPercent": float64(100 + minute%5), "process.cpuPercent": 50},
			Filesystems: map[string]map[string]float64{"fs0": {"usedPercent": 90}},
			Disks:       map[string]map[string]float64{"disk0": {"readBytesPerSecond": 500}},
			Networks:    map[string]map[string]float64{"eth0": {"receivedBytesPerSecond": 600}},
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := statement.Exec(base.Add(time.Duration(minute)*time.Minute).Unix(), minute%5+1, average, maximum); err != nil {
			t.Fatal(err)
		}
	}
	if err := statement.Close(); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	monitor, err := New(db, &sequenceProbe{samples: []RawSample{{At: now}}}, Options{
		Interval: time.Hour, Retention: 24 * time.Hour, Now: func() time.Time { return now }, SkipInitialCleanup: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)
	var overview Overview
	for selectedRange, wantPoints := range map[string]int{
		Range1Hour: 60, Range6Hours: 180, Range24Hours: 288,
	} {
		selected, err := monitor.Overview(context.Background(), selectedRange)
		if err != nil {
			t.Fatal(err)
		}
		if len(selected.Series) != wantPoints {
			t.Fatalf("%s series points = %d, want %d", selectedRange, len(selected.Series), wantPoints)
		}
		if selectedRange == Range24Hours {
			overview = selected
		}
	}
	payload, err := json.Marshal(overview.Series)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("24h series: %d points, %d bytes", len(overview.Series), len(payload))
	if len(payload) > 100*1024 {
		t.Fatalf("24h series payload = %d bytes, want at most 100 KiB", len(payload))
	}
	first := overview.Series[0]
	if got, want := first.Average.Values["memory.usedPercent"], 400.0/15.0; got != want {
		t.Fatalf("weighted five-minute average = %v, want %v", got, want)
	}
	if got := first.Maximum.Values["memory.usedPercent"]; got != 104 {
		t.Fatalf("five-minute peak = %v, want 104", got)
	}
	if len(first.Average.Filesystems)+len(first.Average.Disks)+len(first.Average.Networks) != 0 {
		t.Fatalf("overview history leaked unused device details: %#v", first.Average)
	}
	if _, ok := first.Average.Values["process.cpuPercent"]; ok {
		t.Fatalf("overview history leaked an unused summary metric: %#v", first.Average.Values)
	}
}

func TestOverviewHistoryWeightsEachMetricByItsAvailableSamples(t *testing.T) {
	base := time.Unix(1_700_000_040, 0).UTC().Truncate(2 * time.Minute)
	now := base.Add(6 * time.Hour)
	samples := make([]RawSample, 0, 21)
	for second := range 10 {
		sample := RawSample{At: base.Add(time.Duration(second) * time.Second)}
		if second == 0 {
			sample.Memory = &Memory{UsedPercent: 100}
		}
		samples = append(samples, sample)
	}
	for second := range 10 {
		samples = append(samples, RawSample{
			At:     base.Add(time.Minute + time.Duration(second)*time.Second),
			Memory: &Memory{UsedPercent: 0},
		})
	}
	samples = append(samples, RawSample{At: base.Add(2 * time.Minute)})

	monitor, err := New(openMonitorDB(t), &sequenceProbe{samples: samples}, Options{
		Interval: time.Hour, Retention: 24 * time.Hour, Now: func() time.Time { return now }, SkipInitialCleanup: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)
	for range samples {
		monitor.Collect(context.Background())
	}

	overview, err := monitor.Overview(context.Background(), Range6Hours)
	if err != nil {
		t.Fatal(err)
	}
	if len(overview.Series) != 1 {
		t.Fatalf("series points = %d, want 1", len(overview.Series))
	}
	if got := overview.Series[0].Average.Values["memory.usedPercent"]; got < 9.09 || got > 9.10 {
		t.Fatalf("memory average = %v, want 100/11 available samples", got)
	}
}

func TestMonitorMarksDataStaleAfterFifteenSeconds(t *testing.T) {
	base := time.Unix(1_700_000_000, 0).UTC()
	now := base
	probe := &sequenceProbe{samples: []RawSample{{At: base, Memory: &Memory{TotalBytes: 100, AvailableBytes: 50, UsedBytes: 50, UsedPercent: 50}}}}
	monitor, err := New(openMonitorDB(t), probe, Options{Interval: time.Hour, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)
	monitor.Collect(context.Background())
	current, _ := monitor.Overview(context.Background(), Range15Minutes)
	if current.Stale {
		t.Fatal("fresh sample marked stale")
	}
	now = base.Add(16 * time.Second)
	stale, _ := monitor.Overview(context.Background(), Range15Minutes)
	if !stale.Stale {
		t.Fatal("old sample not marked stale")
	}
}

func TestCurrentOverviewDoesNotReadHistoricalSeries(t *testing.T) {
	base := time.Unix(1_700_000_000, 0).UTC()
	db := openMonitorDB(t)
	probe := &sequenceProbe{samples: []RawSample{{At: base, Memory: &Memory{TotalBytes: 100, AvailableBytes: 50, UsedBytes: 50, UsedPercent: 50}}}}
	monitor, err := New(db, probe, Options{Interval: time.Hour, Now: func() time.Time { return base }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)
	monitor.Collect(context.Background())
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	current := monitor.Current()
	if current.Current.Memory == nil || current.Current.Memory.UsedPercent != 50 {
		t.Fatalf("current memory = %#v", current.Current.Memory)
	}
	if len(current.Series) != 0 {
		t.Fatalf("current snapshot unexpectedly contains %d historical points", len(current.Series))
	}
}

func TestMonitorKeepsPartialDataAggregatesStorageAndReportsMostConstrainedRelevantVolume(t *testing.T) {
	base := time.Now().UTC()
	probe := &sequenceProbe{samples: []RawSample{{At: base,
		Memory: &Memory{TotalBytes: 1000, AvailableBytes: 400, UsedBytes: 600, UsedPercent: 60},
		Filesystems: []Filesystem{
			{ID: "install", Device: "disk-install", Mountpoint: "/opt/scriptboard", TotalBytes: 1000, UsedBytes: 700, UsedPercent: 70, AvailableBytes: 300, Roles: []string{"install"}, Online: true},
			{ID: "state", Device: "disk-state", Mountpoint: "/state", TotalBytes: 1000, UsedBytes: 920, UsedPercent: 92, AvailableBytes: 80, Roles: []string{"state"}, Online: true},
			{ID: "archive", Device: "disk-archive", Mountpoint: "/archive", TotalBytes: 8000, UsedBytes: 2380, UsedPercent: 29.75, AvailableBytes: 5620, Online: true},
			{ID: "archive-bind", Device: "disk-archive", Mountpoint: "/mnt/archive", TotalBytes: 8000, UsedBytes: 2380, UsedPercent: 29.75, AvailableBytes: 5620, Online: true},
		}, Errors: map[string]string{"cpu": "permission denied"},
	}}}
	monitor, err := New(openMonitorDB(t), probe, Options{Interval: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(monitor.Close)
	monitor.Collect(context.Background())
	overview, err := monitor.Overview(context.Background(), Range15Minutes)
	if err != nil {
		t.Fatal(err)
	}
	if overview.Current.Memory == nil || overview.Current.Memory.UsedPercent != 60 {
		t.Fatalf("memory lost after CPU failure: %#v", overview.Current)
	}
	if overview.Current.Storage == nil || overview.Current.Storage.TotalBytes != 10000 || overview.Current.Storage.UsedBytes != 4000 || overview.Current.Storage.AvailableBytes != 6000 || overview.Current.Storage.UsedPercent != 40 {
		t.Fatalf("storage summary = %#v", overview.Current.Storage)
	}
	if overview.Current.CriticalStorage == nil || overview.Current.CriticalStorage.ID != "state" {
		t.Fatalf("critical storage = %#v", overview.Current.CriticalStorage)
	}
	if overview.Errors["cpu"] == "" {
		t.Fatalf("errors = %#v", overview.Errors)
	}
	if overview.Errors["storage"] == "" {
		t.Fatalf("low critical volume was not reported: %#v", overview.Errors)
	}
}

func TestSampleWindowWrapAndExpiry(t *testing.T) {
	var w sampleWindow
	start := time.Unix(1800000000, 0).UTC()
	for i := range 44 {
		w.add(Sample{At: start.Add(time.Duration(i) * time.Minute), Process: &Process{}}, time.Minute)
	}
	snapshot := w.snapshot()
	if len(snapshot) != 16 || snapshot[0].At != start.Add(28*time.Minute) || snapshot[15].At != start.Add(43*time.Minute) {
		t.Fatalf("wrong live window: %v", snapshot)
	}
	w.add(Sample{At: start.Add(2 * time.Hour)}, time.Minute)
	if len(w.snapshot()) != 1 || snapshot[0].Process == nil {
		t.Fatal("expiry affected the returned snapshot")
	}
	for _, entry := range w.slots {
		if entry.Process != nil {
			t.Fatal("expired process retained")
		}
	}
}

func TestChartProjectionSkipsBadMinutesAndPreservesZero(t *testing.T) {
	db := openMonitorDB(t)
	now := time.Unix(1800000000, 0).UTC()
	for i, value := range []string{"{", "[]", `{"values":[]}`, `{"counts":false}`, `{"values":{"memory.usedPercent":true}}`, `{"values":{"memory.usedPercent":"2"}}`, `{"values":{"memory.usedPercent":0}}`, `{"values":{"cpu.usedPercent":null}}`} {
		if _, err := db.Exec("INSERT INTO host_metric_minutes VALUES(?,2,?,?)", now.Add(time.Duration(i-8)*time.Minute).Unix(), value, value); err != nil {
			t.Fatal(err)
		}
	}
	m, err := New(db, &sequenceProbe{}, Options{Now: func() time.Time { return now }, SkipInitialCleanup: true})
	if err != nil {
		t.Fatal(err)
	}
	got, err := m.Overview(context.Background(), Range1Hour)
	if err != nil || len(got.Series) != 2 {
		t.Fatalf("series=%v err=%v", got.Series, err)
	}
	for i, k := range []string{"memory.usedPercent", "cpu.usedPercent"} {
		v, ok := got.Series[i].Average.Values[k]
		if !ok || v != 0 || len(got.Series[i].Average.Values) != 1 {
			t.Fatal(got.Series[i])
		}
	}
}

func TestLiveChartMatchesFullSamplesAndOmitsDeviceHistory(t *testing.T) {
	now := time.Now().UTC()
	m := &Monitor{options: Options{Now: func() time.Time { return now }}}
	m.live.add(Sample{At: now.Add(-5 * time.Second), Memory: &Memory{}}, 5*time.Second)
	m.live.add(Sample{At: now, CPU: &CPU{UsedPercent: 1}, Memory: &Memory{UsedPercent: 2},
		Storage: &StorageSummary{UsedPercent: 3}, Disk: &DiskSummary{ReadBytesPerSecond: 4, WriteBytesPerSecond: 5},
		Network: &NetworkSummary{ReceivedBytesPerSecond: 6, SentBytesPerSecond: 7},
		Disks:   []Disk{{ID: "disk0"}}, Interfaces: []NetworkInterface{{ID: "eth0"}},
	}, 5*time.Second)
	full, err := m.Overview(t.Context(), Range15Minutes)
	live := m.LiveChart()
	if err != nil || len(live) != 2 || len(full.Series) != len(live) || len(full.Series[1].Average.Disks) == 0 {
		t.Fatalf("full and chart sample count: %d / %d, %v", len(full.Series), len(live), err)
	}
	for i, p := range live {
		if !p.At.Equal(full.Series[i].At) || len(p.Average.Disks)+len(p.Average.Networks)+len(p.Average.Filesystems) != 0 {
			t.Fatalf("unexpected chart point: %+v", p)
		}
		for _, key := range chartMetricNames {
			want, present := full.Series[i].Average.Values[key]
			got, ok := p.Average.Values[key]
			peak, hasPeak := p.Maximum.Values[key]
			if ok != present || hasPeak != present || got != want || peak != want {
				t.Fatalf("point %d, metric %s: average=%v, peak=%v, want=%v", i, key, got, peak, want)
			}
		}
	}
}
