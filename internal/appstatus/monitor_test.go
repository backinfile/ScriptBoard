package appstatus_test

import (
	"context"
	"database/sql"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"scriptboard/internal/appstatus"
	"scriptboard/internal/logstream"
)

type snapshotProbe struct {
	snapshots []appstatus.RawSnapshot
	index     int
}

type detailSnapshotProbe struct {
	snapshot appstatus.RawSnapshot
	detail   appstatus.RuntimeDetail
	request  appstatus.DetailRequest
}

type logSnapshotProbe struct {
	snapshot appstatus.RawSnapshot
	request  appstatus.LogRequest
	source   logstream.Source
}

func (p *logSnapshotProbe) Snapshot(context.Context) appstatus.RawSnapshot {
	return p.snapshot
}

func (p *logSnapshotProbe) LogSource(_ context.Context, request appstatus.LogRequest) (logstream.Source, error) {
	p.request = request
	return p.source, nil
}

type inertLogSource struct{}

func (inertLogSource) Metadata() logstream.Metadata {
	return logstream.Metadata{Kind: "docker", Name: "api"}
}

func (inertLogSource) History(context.Context, string) (logstream.Page, error) {
	return logstream.Page{}, nil
}

func (inertLogSource) Follow(context.Context, string, func(logstream.Event) error) error {
	return nil
}

func (p *detailSnapshotProbe) Snapshot(context.Context) appstatus.RawSnapshot {
	return p.snapshot
}

func (p *detailSnapshotProbe) RuntimeDetail(_ context.Context, request appstatus.DetailRequest) appstatus.RuntimeDetail {
	p.request = request
	return p.detail
}

func (p *snapshotProbe) Snapshot(context.Context) appstatus.RawSnapshot {
	if p.index >= len(p.snapshots) {
		return p.snapshots[len(p.snapshots)-1]
	}
	value := p.snapshots[p.index]
	p.index++
	return value
}

func TestViewAggregatesMatchingWindowsExecutablesAndDerivesRates(t *testing.T) {
	t.Parallel()

	started := time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{
		{
			CollectedAt:      started,
			LogicalCores:     4,
			TotalMemoryBytes: 1_000,
			Processes: []appstatus.RawProcess{
				{PID: 101, CreatedAt: started.Add(-time.Hour), Name: "worker", ExecutablePath: `C:\Apps\Worker.exe`, CPUSeconds: 10, ResidentMemoryBytes: 100, Threads: 2, ReadBytes: 100, WriteBytes: 200},
				{PID: 102, CreatedAt: started.Add(-time.Hour), Name: "worker", ExecutablePath: `c:\apps\worker.exe`, CPUSeconds: 5, ResidentMemoryBytes: 150, Threads: 3, ReadBytes: 50, WriteBytes: 100},
			},
		},
		{
			CollectedAt:      started.Add(5 * time.Second),
			LogicalCores:     4,
			TotalMemoryBytes: 1_000,
			Processes: []appstatus.RawProcess{
				{PID: 101, CreatedAt: started.Add(-time.Hour), Name: "worker", ExecutablePath: `C:\Apps\Worker.exe`, CPUSeconds: 12, ResidentMemoryBytes: 120, Threads: 4, ReadBytes: 300, WriteBytes: 500},
				{PID: 102, CreatedAt: started.Add(-time.Hour), Name: "worker", ExecutablePath: `c:\apps\worker.exe`, CPUSeconds: 7, ResidentMemoryBytes: 180, Threads: 5, ReadBytes: 150, WriteBytes: 250},
			},
		},
	}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{HostOS: "windows", Interval: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}

	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Applications) != 1 {
		t.Fatalf("applications = %#v, want one aggregated application", view.Applications)
	}
	application := view.Applications[0]
	if application.Kind != appstatus.KindHost || application.ProcessCount != 2 || application.ThreadCount != 9 {
		t.Fatalf("identity/counts = %#v", application)
	}
	if application.MemoryBytes != 300 || application.MemoryPercent != 30 {
		t.Fatalf("memory = %d / %.1f%%, want 300 / 30%%", application.MemoryBytes, application.MemoryPercent)
	}
	if application.CPUPercent != 20 || application.ReadBytesPerSecond != 60 || application.WriteBytesPerSecond != 90 {
		t.Fatalf("derived rates = CPU %.1f read %.1f write %.1f", application.CPUPercent, application.ReadBytesPerSecond, application.WriteBytesPerSecond)
	}
}

func TestViewExcludesKernelThreadsButKeepsRestrictedUserProcesses(t *testing.T) {
	t.Parallel()

	started := time.Date(2026, 8, 11, 9, 0, 0, 0, time.UTC)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{{
		CollectedAt:      started,
		LogicalCores:     4,
		TotalMemoryBytes: 1_000,
		Processes: []appstatus.RawProcess{
			{PID: 17, CreatedAt: started.Add(-time.Hour), Name: "kworker/R-crypt", KernelThread: true, Threads: 1},
			{PID: 18, CreatedAt: started.Add(-time.Hour), Name: "restricted-agent", Threads: 2},
		},
	}}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{HostOS: "linux", Interval: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}

	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Applications) != 1 {
		t.Fatalf("applications = %#v, want only the restricted user process", view.Applications)
	}
	application := view.Applications[0]
	if application.Name != "restricted-agent" || application.Pinnable {
		t.Fatalf("restricted user process = %#v, want visible and not pinnable", application)
	}
}

func TestLogSourceResolvesAVisibleDockerApplicationThroughTheProbe(t *testing.T) {
	t.Parallel()

	probe := &logSnapshotProbe{
		snapshot: appstatus.RawSnapshot{
			CollectedAt: time.Now().UTC(), DockerAvailable: true,
			Containers: []appstatus.RawContainer{{ID: "container-123", Name: "api", Image: "example/api"}},
		},
		source: inertLogSource{},
	}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{Kind: appstatus.KindDocker})
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Applications) != 1 {
		t.Fatalf("applications = %#v", view.Applications)
	}
	source, err := monitor.LogSource(context.Background(), view.Applications[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if source == nil || probe.request.Container == nil || probe.request.Container.ID != "container-123" ||
		probe.request.Application.ID != view.Applications[0].ID {
		t.Fatalf("log request = %#v source=%#v", probe.request, source)
	}
}

func TestLogSourceKeepsAPinnedStoppedDockerApplicationAddressable(t *testing.T) {
	t.Parallel()

	probe := &logSnapshotProbe{
		snapshot: appstatus.RawSnapshot{
			CollectedAt: time.Now().UTC(), DockerAvailable: true,
			Containers: []appstatus.RawContainer{{ID: "container-old", Name: "api", Image: "example/api"}},
		},
		source: inertLogSource{},
	}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{Kind: appstatus.KindDocker})
	if err != nil {
		t.Fatal(err)
	}
	id := view.Applications[0].ID
	if err := monitor.Pin(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	probe.snapshot = appstatus.RawSnapshot{CollectedAt: time.Now().UTC().Add(time.Second), DockerAvailable: true}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}

	if _, err := monitor.LogSource(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if probe.request.Container != nil || probe.request.Application.Running {
		t.Fatalf("stopped log request = %#v", probe.request)
	}
}

func TestPIDReuseDoesNotCreateRatesFromAnotherProcess(t *testing.T) {
	t.Parallel()

	started := time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{
		{
			CollectedAt:  started,
			LogicalCores: 4,
			Processes: []appstatus.RawProcess{{
				PID: 71, CreatedAt: started.Add(-time.Hour), Name: "agent",
				ExecutablePath: "/opt/agent", CPUSeconds: 500, ReadBytes: 10_000, WriteBytes: 20_000,
			}},
		},
		{
			CollectedAt:  started.Add(5 * time.Second),
			LogicalCores: 4,
			Processes: []appstatus.RawProcess{{
				PID: 71, CreatedAt: started.Add(2 * time.Second), Name: "agent",
				ExecutablePath: "/opt/agent", CPUSeconds: 1, ReadBytes: 20, WriteBytes: 40,
			}},
		},
	}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{HostOS: "linux"})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}

	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	application := view.Applications[0]
	if application.RateAvailable || application.CPUPercent != 0 ||
		application.ReadBytesPerSecond != 0 || application.WriteBytesPerSecond != 0 {
		t.Fatalf("PID reuse produced rates: %#v", application)
	}
}

func TestMissingProcessCreationTimeDoesNotCreateRatesAcrossSamples(t *testing.T) {
	t.Parallel()

	started := time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{
		{
			CollectedAt:  started,
			LogicalCores: 4,
			Processes: []appstatus.RawProcess{{
				PID: 71, Name: "restricted-clock", ExecutablePath: "/opt/restricted-clock",
				CPUSeconds: 10, ReadBytes: 100, WriteBytes: 200,
			}},
		},
		{
			CollectedAt:  started.Add(5 * time.Second),
			LogicalCores: 4,
			Processes: []appstatus.RawProcess{{
				PID: 71, Name: "restricted-clock", ExecutablePath: "/opt/restricted-clock",
				CPUSeconds: 20, ReadBytes: 200, WriteBytes: 400,
			}},
		},
	}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{HostOS: "linux"})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if view.Applications[0].RateAvailable {
		t.Fatalf("process without a creation time produced a rate: %#v", view.Applications[0])
	}
}

func TestPinPersistsAcrossMonitorRestarts(t *testing.T) {
	t.Parallel()

	collectedAt := time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC)
	raw := appstatus.RawSnapshot{
		CollectedAt: collectedAt,
		Processes: []appstatus.RawProcess{{
			PID: 91, CreatedAt: collectedAt.Add(-time.Hour), Name: "postgres",
			ExecutablePath: "/usr/lib/postgresql/postgres", ResidentMemoryBytes: 512,
		}},
	}
	db := openStore(t)
	first, err := appstatus.New(db, &snapshotProbe{snapshots: []appstatus.RawSnapshot{raw}}, appstatus.Options{HostOS: "linux"})
	if err != nil {
		t.Fatal(err)
	}
	if err := first.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	before, err := first.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if err := first.Pin(context.Background(), before.Applications[0].ID); err != nil {
		t.Fatal(err)
	}

	restarted, err := appstatus.New(db, &snapshotProbe{snapshots: []appstatus.RawSnapshot{raw}}, appstatus.Options{HostOS: "linux"})
	if err != nil {
		t.Fatal(err)
	}
	if err := restarted.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	after, err := restarted.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Pinned) != 1 || after.Pinned[0].ID != before.Applications[0].ID || !after.Applications[0].Pinned {
		t.Fatalf("persisted view = %#v", after)
	}
}

func TestPinFollowsHostApplicationNameAcrossExecutablePathChanges(t *testing.T) {
	t.Parallel()

	collectedAt := time.Date(2026, 8, 13, 12, 0, 0, 0, time.UTC)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{
		{
			CollectedAt: collectedAt,
			Processes: []appstatus.RawProcess{{
				PID: 91, CreatedAt: collectedAt.Add(-time.Hour), Name: "Worker",
				ExecutablePath: "/opt/worker/v1/worker", ResidentMemoryBytes: 256,
			}},
		},
		{
			CollectedAt: collectedAt.Add(time.Minute),
			Processes: []appstatus.RawProcess{{
				PID: 92, CreatedAt: collectedAt.Add(30 * time.Second), Name: "worker",
				ExecutablePath: "/opt/worker/v2/worker", ResidentMemoryBytes: 512,
			}},
		},
	}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{HostOS: "linux"})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	before, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Pin(context.Background(), before.Applications[0].ID); err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	after, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Pinned) != 1 || len(after.Applications) != 1 ||
		after.Pinned[0].ID != before.Applications[0].ID ||
		after.Pinned[0].Technical != "/opt/worker/v2/worker" ||
		!after.Applications[0].Pinned {
		t.Fatalf("pin did not follow the application name across path changes: before=%#v after=%#v", before, after)
	}
}

func TestMonitorMigratesLegacyPathPinsToApplicationNames(t *testing.T) {
	t.Parallel()

	db := openStore(t)
	now := time.Date(2026, 8, 13, 12, 0, 0, 0, time.UTC)
	if _, err := db.Exec(`INSERT INTO application_pins
		(id, kind, identity, name, technical, sort_order, created_at, updated_at)
		VALUES ('legacy-path-id', 'host', '/opt/worker/v1/worker', 'Worker', '/opt/worker/v1/worker', 1, ?, ?)`,
		now.UnixNano(), now.UnixNano()); err != nil {
		t.Fatal(err)
	}
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{{
		CollectedAt: now,
		Processes: []appstatus.RawProcess{{
			PID: 92, CreatedAt: now.Add(-time.Minute), Name: "worker",
			ExecutablePath: "/opt/worker/v2/worker",
		}},
	}}}
	monitor, err := appstatus.New(db, probe, appstatus.Options{HostOS: "linux"})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Pinned) != 1 || len(view.Applications) != 1 ||
		view.Pinned[0].ID == "legacy-path-id" || !view.Applications[0].Pinned {
		t.Fatalf("legacy path pin was not migrated by application name: %#v", view)
	}
}

func TestUnpinRemovesTheApplicationWithoutRemovingItsCurrentSnapshot(t *testing.T) {
	t.Parallel()

	collectedAt := time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{{
		CollectedAt: collectedAt,
		Containers: []appstatus.RawContainer{{
			Name: "api-prod", Image: "example/api:latest", CPUPercent: 12,
		}},
	}}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	before, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	id := before.Applications[0].ID
	if err := monitor.Pin(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if err := monitor.Unpin(context.Background(), id); err != nil {
		t.Fatal(err)
	}

	after, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Pinned) != 0 || len(after.Applications) != 1 || after.Applications[0].Pinned {
		t.Fatalf("view after unpin = %#v", after)
	}
}

func TestViewSortsEveryVisibleColumnInBothDirections(t *testing.T) {
	t.Parallel()

	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{{
		CollectedAt: time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC),
		Containers: []appstatus.RawContainer{
			{Name: "alpha", CPUPercent: 10, MemoryBytes: 300, ReadBytesPerSecond: 30, WriteBytesPerSecond: 100, ProcessCount: 3},
			{Name: "beta", CPUPercent: 30, MemoryBytes: 100, ReadBytesPerSecond: 20, WriteBytesPerSecond: 300, ProcessCount: 1},
			{Name: "gamma", CPUPercent: 20, MemoryBytes: 200, ReadBytesPerSecond: 10, WriteBytesPerSecond: 200, ProcessCount: 2},
		},
	}}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	initial, err := monitor.View(context.Background(), appstatus.Query{Sort: "name", Direction: "asc"})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Pin(context.Background(), initial.Applications[1].ID); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		field string
		asc   []string
	}{
		{field: "name", asc: []string{"alpha", "beta", "gamma"}},
		{field: "cpu", asc: []string{"alpha", "gamma", "beta"}},
		{field: "memory", asc: []string{"beta", "gamma", "alpha"}},
		{field: "read", asc: []string{"gamma", "beta", "alpha"}},
		{field: "write", asc: []string{"alpha", "gamma", "beta"}},
		{field: "processes", asc: []string{"beta", "gamma", "alpha"}},
		{field: "pinned", asc: []string{"alpha", "gamma", "beta"}},
	}
	for _, test := range tests {
		t.Run(test.field, func(t *testing.T) {
			for _, direction := range []string{"asc", "desc"} {
				view, err := monitor.View(context.Background(), appstatus.Query{Sort: test.field, Direction: direction})
				if err != nil {
					t.Fatal(err)
				}
				want := append([]string(nil), test.asc...)
				if direction == "desc" {
					if test.field == "pinned" {
						want = []string{"beta", "alpha", "gamma"}
					} else {
						for left, right := 0, len(want)-1; left < right; left, right = left+1, right-1 {
							want[left], want[right] = want[right], want[left]
						}
					}
				}
				for index, application := range view.Applications {
					if application.Name != want[index] {
						t.Fatalf("%s %s order = %#v, want %#v", test.field, direction, view.Applications, want)
					}
				}
			}
		})
	}
}

func TestViewFiltersBeforeApplyingTheResultLimit(t *testing.T) {
	t.Parallel()

	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{{
		CollectedAt: time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC),
		Containers: []appstatus.RawContainer{
			{Name: "alpha", Image: "example/worker:latest", CPUPercent: 30},
			{Name: "beta", Image: "example/api:latest", CPUPercent: 20},
			{Name: "gamma", Image: "example/api:canary", CPUPercent: 10},
		},
	}}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}

	view, err := monitor.View(context.Background(), appstatus.Query{Search: "api:", Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if view.Matched != 2 || len(view.Applications) != 1 || !view.Truncated || view.Applications[0].Name != "beta" {
		t.Fatalf("filtered view = %#v", view)
	}
}

func TestHistoryPersistsMinuteAggregatesAndSupportsEveryReferenceRange(t *testing.T) {
	t.Parallel()

	started := time.Date(2026, 7, 29, 9, 0, 10, 0, time.UTC)
	now := started.Add(30 * time.Second)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{
		{
			CollectedAt:      started,
			LogicalCores:     1,
			TotalMemoryBytes: 1_000,
			Processes: []appstatus.RawProcess{{
				PID: 81, CreatedAt: started.Add(-time.Hour), Name: "worker",
				ExecutablePath: "/opt/worker", CPUSeconds: 10, ResidentMemoryBytes: 100,
				ReadBytes: 100, WriteBytes: 200,
			}},
		},
		{
			CollectedAt:      started.Add(20 * time.Second),
			LogicalCores:     1,
			TotalMemoryBytes: 1_000,
			Processes: []appstatus.RawProcess{{
				PID: 81, CreatedAt: started.Add(-time.Hour), Name: "worker",
				ExecutablePath: "/opt/worker", CPUSeconds: 12, ResidentMemoryBytes: 300,
				ReadBytes: 300, WriteBytes: 600,
			}},
		},
	}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{
		HostOS: "linux",
		Now:    func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	id := view.Applications[0].ID

	for _, test := range []struct {
		selectedRange string
		bucketSeconds int
	}{{"15m", 60}, {"1h", 60}, {"6h", 300}, {"24h", 1200}} {
		history, err := monitor.History(context.Background(), id, test.selectedRange)
		if err != nil {
			t.Fatalf("history %s: %v", test.selectedRange, err)
		}
		if history.Range != test.selectedRange || history.BucketSeconds != test.bucketSeconds || len(history.Points) != 1 {
			t.Fatalf("history %s = %#v", test.selectedRange, history)
		}
		point := history.Points[0]
		if point.SampleCount != 2 || point.CPUAverage != 5 || point.CPUMaximum != 10 ||
			point.MemoryAverage != 200 || point.MemoryMaximum != 300 ||
			point.ReadAverage != 5 || point.ReadMaximum != 10 ||
			point.WriteAverage != 10 || point.WriteMaximum != 20 {
			t.Fatalf("aggregated point = %#v", point)
		}
	}
	if _, err := monitor.History(context.Background(), id, "7d"); err == nil {
		t.Fatal("unsupported history range was accepted")
	}
}

func TestMovePinPersistsTheRequestedOrderAndExposesMoveBounds(t *testing.T) {
	t.Parallel()

	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{{
		CollectedAt: time.Date(2026, 7, 29, 9, 0, 0, 0, time.UTC),
		Containers: []appstatus.RawContainer{
			{Name: "alpha"}, {Name: "beta"}, {Name: "gamma"},
		},
	}}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{Sort: "name", Direction: "asc"})
	if err != nil {
		t.Fatal(err)
	}
	for _, application := range view.Applications {
		if err := monitor.Pin(context.Background(), application.ID); err != nil {
			t.Fatal(err)
		}
	}
	if err := monitor.MovePin(context.Background(), view.Applications[2].ID, "up"); err != nil {
		t.Fatal(err)
	}
	after, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if got := []string{after.Pinned[0].Name, after.Pinned[1].Name, after.Pinned[2].Name}; got[0] != "alpha" || got[1] != "gamma" || got[2] != "beta" {
		t.Fatalf("pin order = %v, want [alpha gamma beta]", got)
	}
	if after.Pinned[0].CanMoveUp || !after.Pinned[0].CanMoveDown ||
		!after.Pinned[1].CanMoveUp || !after.Pinned[1].CanMoveDown ||
		!after.Pinned[2].CanMoveUp || after.Pinned[2].CanMoveDown {
		t.Fatalf("move bounds = %#v", after.Pinned)
	}
	byID := make(map[string]appstatus.Application, len(after.Applications))
	for _, application := range after.Applications {
		byID[application.ID] = application
	}
	for _, pinned := range after.Pinned {
		current := byID[pinned.ID]
		if !current.Pinned || current.CanMoveUp != pinned.CanMoveUp || current.CanMoveDown != pinned.CanMoveDown {
			t.Fatalf("running application move bounds = %#v, pinned = %#v", current, pinned)
		}
	}
}

func TestDetailsCombinesCurrentRuntimeFactsWithRequestedHistory(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 7, 29, 9, 1, 0, 0, time.UTC)
	probe := &detailSnapshotProbe{
		snapshot: appstatus.RawSnapshot{
			CollectedAt: now,
			Processes: []appstatus.RawProcess{{
				PID: 91, ParentPID: 1, CreatedAt: now.Add(-time.Hour),
				Name: "postgres", ExecutablePath: "/usr/bin/postgres",
				ResidentMemoryBytes: 512, Threads: 4,
			}},
		},
		detail: appstatus.RuntimeDetail{
			State: appstatus.RuntimeAvailable,
			Kind:  appstatus.KindHost,
			Host: &appstatus.HostRuntimeDetail{
				CommandLine: "/usr/bin/postgres -D /var/lib/postgres",
				PID:         91,
			},
		},
	}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{
		HostOS: "linux",
		Now:    func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}

	details, err := monitor.Details(context.Background(), view.Applications[0].ID, "1h")
	if err != nil {
		t.Fatal(err)
	}
	if details.Application.Name != "postgres" || details.Runtime.Host == nil ||
		details.Runtime.Host.CommandLine != "/usr/bin/postgres -D /var/lib/postgres" ||
		details.History.Range != "1h" || len(details.History.Points) != 1 {
		t.Fatalf("details = %#v", details)
	}
	if probe.request.Application.ID != details.Application.ID ||
		len(probe.request.Processes) != 1 || probe.request.Processes[0].PID != 91 {
		t.Fatalf("detail request = %#v", probe.request)
	}
}

func TestDetailsKeepsHistoryAndAReasonWhenAPinnedApplicationStops(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 7, 29, 9, 1, 0, 0, time.UTC)
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{
		{
			CollectedAt: now.Add(-time.Minute),
			Containers: []appstatus.RawContainer{{
				ID: "api-id", Name: "api", Image: "example/api",
			}},
		},
		{CollectedAt: now},
	}}
	monitor, err := appstatus.New(openStore(t), probe, appstatus.Options{
		Now: func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	view, err := monitor.View(context.Background(), appstatus.Query{})
	if err != nil {
		t.Fatal(err)
	}
	id := view.Applications[0].ID
	if err := monitor.Pin(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if err := monitor.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}

	details, err := monitor.Details(context.Background(), id, "1h")
	if err != nil {
		t.Fatal(err)
	}
	if details.Application.Running ||
		details.Runtime.State != appstatus.RuntimeUnavailable ||
		details.Runtime.Code != "not_running" ||
		len(details.History.Points) != 1 {
		t.Fatalf("stopped details = %#v", details)
	}
}

func openStore(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+t.Name()+"?mode=memory&cache=shared")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Exec(`CREATE TABLE application_pins (
		id TEXT PRIMARY KEY,
		kind TEXT NOT NULL,
		identity TEXT NOT NULL,
		name TEXT NOT NULL,
		technical TEXT NOT NULL,
		sort_order INTEGER NOT NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		UNIQUE(kind, identity)
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE application_metric_minutes (
		application_id TEXT NOT NULL,
		bucket_at INTEGER NOT NULL,
		sample_count INTEGER NOT NULL,
		cpu_average REAL NOT NULL,
		cpu_maximum REAL NOT NULL,
		memory_average INTEGER NOT NULL,
		memory_maximum INTEGER NOT NULL,
		read_average REAL NOT NULL,
		read_maximum REAL NOT NULL,
		write_average REAL NOT NULL,
		write_maximum REAL NOT NULL,
		PRIMARY KEY(application_id, bucket_at)
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE application_versions (
		application_id TEXT NOT NULL,
		observed_at INTEGER NOT NULL,
		image TEXT NOT NULL,
		container_id TEXT NOT NULL,
		PRIMARY KEY(application_id, observed_at)
	)`); err != nil {
		t.Fatal(err)
	}
	return db
}

func TestProcessCounterResetAndExit(t *testing.T) {
	start := time.Unix(1800000000, 0).UTC()
	process := appstatus.RawProcess{PID: 42, CreatedAt: start, Name: "worker", ExecutablePath: "/bin/worker", CPUSeconds: 10, ReadBytes: 100, WriteBytes: 50}
	reset := process
	reset.CPUSeconds = 2
	probe := &snapshotProbe{snapshots: []appstatus.RawSnapshot{
		{CollectedAt: start, Processes: []appstatus.RawProcess{process}},
		{CollectedAt: start.Add(5 * time.Second), Processes: []appstatus.RawProcess{reset}},
		{CollectedAt: start.Add(10 * time.Second)},
		{CollectedAt: start.Add(15 * time.Second), Processes: []appstatus.RawProcess{process}},
	}}
	m, err := appstatus.New(openStore(t), probe, appstatus.Options{})
	if err != nil {
		t.Fatal(err)
	}
	for i := range probe.snapshots {
		if err := m.Refresh(context.Background()); err != nil {
			t.Fatal(err)
		}
		v, err := m.View(context.Background(), appstatus.Query{})
		if err != nil {
			t.Fatal(err)
		}
		if i == 2 {
			if len(v.Applications) != 0 {
				t.Fatal("exited process still present")
			}
			continue
		}
		if len(v.Applications) != 1 || v.Applications[0].RateAvailable {
			t.Fatalf("snapshot %d: %v", i, v.Applications)
		}
	}
}
