package hoststatus

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"scriptboard/internal/diskspace"
	"scriptboard/internal/secretredaction"
)

const (
	Range15Minutes = "15m"
	Range1Hour     = "1h"
	Range6Hours    = "6h"
	Range24Hours   = "24h"
)

type Facts struct {
	Hostname         string    `json:"hostname"`
	OS               string    `json:"os"`
	Platform         string    `json:"platform"`
	PlatformVersion  string    `json:"platformVersion"`
	Architecture     string    `json:"architecture"`
	CPUModel         string    `json:"cpuModel"`
	LogicalCores     int       `json:"logicalCores"`
	TotalMemoryBytes uint64    `json:"totalMemoryBytes"`
	BootedAt         time.Time `json:"bootedAt"`
	ServiceStartedAt time.Time `json:"serviceStartedAt"`
}

type CPUCounters struct {
	TotalSeconds    float64
	IdleSeconds     float64
	UserSeconds     float64
	SystemSeconds   float64
	IOWaitSeconds   float64
	IOWaitAvailable bool
}

type DiskCounters struct {
	ReadBytes, WriteBytes uint64
	Reads, Writes         uint64
	ReadTimeMS            uint64
	WriteTimeMS           uint64
}

type NetworkCounters struct {
	ReceivedBytes, SentBytes                             uint64
	ReceivedErrors, SentErrors, ReceivedDrops, SentDrops uint64
}

type CPU struct {
	UsedPercent, UserPercent, SystemPercent, IOWaitPercent float64  `json:",omitempty"`
	Load1, Load5, Load15                                   *float64 `json:",omitempty"`
	IOWaitAvailable                                        bool     `json:"ioWaitAvailable"`
}

type Memory struct {
	TotalBytes, AvailableBytes, UsedBytes uint64  `json:",omitempty"`
	UsedPercent                           float64 `json:",omitempty"`
	SwapTotalBytes, SwapUsedBytes         uint64  `json:",omitempty"`
	SwapUsedPercent                       float64 `json:",omitempty"`
	CommittedBytes, CommitLimitBytes      uint64  `json:",omitempty"`
	SwapAvailable, CommittedAvailable     bool    `json:",omitempty"`
}

type Filesystem struct {
	ID, Device, Mountpoint, Type string   `json:",omitempty"`
	TotalBytes, UsedBytes        uint64   `json:",omitempty"`
	AvailableBytes               uint64   `json:",omitempty"`
	UsedPercent                  float64  `json:",omitempty"`
	Roles                        []string `json:",omitempty"`
	Online                       bool     `json:"online"`
}

type StorageSummary struct {
	TotalBytes, UsedBytes, AvailableBytes uint64  `json:",omitempty"`
	UsedPercent                           float64 `json:",omitempty"`
}

type Disk struct {
	ID, Name                                          string   `json:",omitempty"`
	ReadBytesPerSecond, WriteBytesPerSecond           float64  `json:",omitempty"`
	ReadOperationsPerSecond, WriteOperationsPerSecond float64  `json:",omitempty"`
	ReadLatencyMS, WriteLatencyMS                     *float64 `json:",omitempty"`
	Online                                            bool     `json:"online"`
}

type DiskSummary struct {
	ReadBytesPerSecond, WriteBytesPerSecond           float64 `json:",omitempty"`
	ReadOperationsPerSecond, WriteOperationsPerSecond float64 `json:",omitempty"`
}

type NetworkInterface struct {
	ID, Name                   string   `json:",omitempty"`
	Addresses                  []string `json:",omitempty"`
	ReceivedBytesPerSecond     float64  `json:",omitempty"`
	SentBytesPerSecond         float64  `json:",omitempty"`
	ReceivedErrors, SentErrors uint64   `json:",omitempty"`
	ReceivedDrops, SentDrops   uint64   `json:",omitempty"`
	Online                     bool     `json:"online"`
}

type NetworkSummary struct {
	ReceivedBytesPerSecond, SentBytesPerSecond float64 `json:",omitempty"`
	ReceivedErrors, SentErrors                 uint64  `json:",omitempty"`
	ReceivedDrops, SentDrops                   uint64  `json:",omitempty"`
}

type Process struct {
	CPUPercent          float64 `json:",omitempty"`
	ResidentMemoryBytes uint64  `json:",omitempty"`
	Threads             int32   `json:",omitempty"`
	OpenFiles, Handles  int32   `json:",omitempty"`
	OpenFilesAvailable  bool    `json:"openFilesAvailable,omitempty"`
	HandlesAvailable    bool    `json:"handlesAvailable,omitempty"`
}

type InterfaceInfo struct {
	ID, Name  string
	Addresses []string
}

type RawSample struct {
	At          time.Time
	CPU         *CPUCounters
	Memory      *Memory
	Filesystems []Filesystem
	Disks       map[string]DiskCounters
	Networks    map[string]NetworkCounters
	Interfaces  map[string]InterfaceInfo
	Process     *Process
	Load        *[3]float64
	Errors      map[string]string
}

type Sample struct {
	At              time.Time          `json:"at"`
	CPU             *CPU               `json:"cpu,omitempty"`
	Memory          *Memory            `json:"memory,omitempty"`
	Storage         *StorageSummary    `json:"storage,omitempty"`
	CriticalStorage *Filesystem        `json:"criticalStorage,omitempty"`
	Filesystems     []Filesystem       `json:"filesystems,omitempty"`
	Disk            *DiskSummary       `json:"disk,omitempty"`
	Disks           []Disk             `json:"disks,omitempty"`
	Network         *NetworkSummary    `json:"network,omitempty"`
	Interfaces      []NetworkInterface `json:"interfaces,omitempty"`
	Process         *Process           `json:"process,omitempty"`
	Errors          map[string]string  `json:"errors,omitempty"`
}

type MetricValues struct {
	Values      map[string]float64            `json:"values,omitempty"`
	Filesystems map[string]map[string]float64 `json:"filesystems,omitempty"`
	Disks       map[string]map[string]float64 `json:"disks,omitempty"`
	Networks    map[string]map[string]float64 `json:"networks,omitempty"`
}

type persistedMetricValues struct {
	MetricValues
	// Keep per-metric counts so partial probe failures cannot overweight sparse values during downsampling.
	Counts map[string]int `json:"counts,omitempty"`
}

type SeriesPoint struct {
	At      time.Time    `json:"at"`
	Average MetricValues `json:"average"`
	Maximum MetricValues `json:"maximum"`
}

type Overview struct {
	Facts        Facts             `json:"facts"`
	Current      Sample            `json:"current"`
	Series       []SeriesPoint     `json:"series"`
	Capabilities map[string]bool   `json:"capabilities"`
	Errors       map[string]string `json:"errors,omitempty"`
	CollectedAt  time.Time         `json:"collectedAt"`
	Stale        bool              `json:"stale"`
}

type Probe interface {
	Facts(context.Context) (Facts, error)
	Sample(context.Context) RawSample
}

type Options struct {
	Interval           time.Duration
	Retention          time.Duration
	Now                func() time.Time
	SkipInitialCleanup bool
}

type Monitor struct {
	db         *sql.DB
	probe      Probe
	options    Options
	facts      Facts
	factErr    string
	historyErr string

	mu       sync.RWMutex
	current  Sample
	previous *RawSample
	live     sampleWindow
	bucket   *minuteAccumulator

	cancel context.CancelFunc
	done   chan struct{}
}

func New(db *sql.DB, probe Probe, options Options) (*Monitor, error) {
	if db == nil || probe == nil {
		return nil, errors.New("host status database and probe are required")
	}
	if options.Interval <= 0 {
		options.Interval = 5 * time.Second
	}
	if options.Retention <= 0 {
		options.Retention = 24 * time.Hour
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	facts, err := probe.Facts(context.Background())
	monitor := &Monitor{db: db, probe: probe, options: options, facts: facts, done: make(chan struct{})}
	if err != nil {
		monitor.factErr = secretredaction.String(err.Error())
	}
	if !options.SkipInitialCleanup {
		if cleanupErr := monitor.cleanup(context.Background()); cleanupErr != nil {
			monitor.historyErr = secretredaction.String(cleanupErr.Error())
		}
	}
	return monitor, nil
}

func (m *Monitor) Start(parent context.Context) {
	m.mu.Lock()
	if m.cancel != nil {
		m.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	m.cancel = cancel
	m.mu.Unlock()
	go func() {
		defer close(m.done)
		m.Collect(ctx)
		ticker := time.NewTicker(m.options.Interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.Collect(ctx)
			}
		}
	}()
}

func (m *Monitor) Close() {
	m.mu.Lock()
	cancel := m.cancel
	m.mu.Unlock()
	if cancel != nil {
		cancel()
		<-m.done
	}
}

// sampleWindow keeps chronological samples without copying the live window on each tick.
type sampleWindow struct {
	slots        []Sample
	first, count int
}

func (w *sampleWindow) add(s Sample, interval time.Duration) {
	const retention = 15 * time.Minute
	cutoff := s.At.Add(-retention)
	for w.count > 0 && w.slots[w.first].At.Before(cutoff) {
		w.slots[w.first] = Sample{}
		w.first = (w.first + 1) % len(w.slots)
		w.count--
	}
	if w.count == len(w.slots) {
		size := 2 * w.count
		if size == 0 {
			size = int(min(retention/interval+1, 256))
		}
		next := make([]Sample, size)
		w.copyTo(next)
		w.slots, w.first = next, 0
	}
	w.slots[(w.first+w.count)%len(w.slots)] = s
	w.count++
}

func (w *sampleWindow) copyTo(dst []Sample) {
	n := copy(dst[:w.count], w.slots[w.first:])
	copy(dst[n:w.count], w.slots[:w.first])
}

func (w *sampleWindow) snapshot() []Sample {
	dst := make([]Sample, w.count)
	w.copyTo(dst)
	return dst
}

func (m *Monitor) Collect(ctx context.Context) {
	raw := m.probe.Sample(ctx)
	if raw.At.IsZero() {
		raw.At = m.options.Now().UTC()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	sample := m.derive(raw)
	m.previous = &raw
	m.current = sample
	if sample.At.IsZero() {
		return
	}
	m.live.add(sample, m.options.Interval)
	bucketAt := sample.At.Truncate(time.Minute)
	if m.bucket == nil {
		m.bucket = newMinuteAccumulator(bucketAt)
	} else if !m.bucket.at.Equal(bucketAt) {
		if err := m.persist(m.bucket); err != nil {
			m.historyErr = secretredaction.String(err.Error())
		} else {
			m.historyErr = ""
		}
		m.bucket = newMinuteAccumulator(bucketAt)
		if err := m.cleanup(ctx); err != nil {
			m.historyErr = secretredaction.String(err.Error())
		}
	}
	m.bucket.add(sampleMetrics(sample))
}

func (m *Monitor) derive(raw RawSample) Sample {
	result := Sample{At: raw.At, Memory: raw.Memory, Filesystems: append([]Filesystem(nil), raw.Filesystems...), Process: raw.Process, Errors: cloneErrors(raw.Errors)}
	result.Storage = summarizeStorage(result.Filesystems)
	result.CriticalStorage = constrainedFilesystem(result.Filesystems)
	if m.previous == nil {
		return result
	}
	seconds := raw.At.Sub(m.previous.At).Seconds()
	if seconds <= 0 {
		return result
	}
	if raw.CPU != nil && m.previous.CPU != nil {
		total := raw.CPU.TotalSeconds - m.previous.CPU.TotalSeconds
		idle := raw.CPU.IdleSeconds - m.previous.CPU.IdleSeconds
		if total > 0 && idle >= 0 && idle <= total {
			result.CPU = &CPU{
				UsedPercent:     clampPercent((total - idle) / total * 100),
				UserPercent:     clampPercent((raw.CPU.UserSeconds - m.previous.CPU.UserSeconds) / total * 100),
				SystemPercent:   clampPercent((raw.CPU.SystemSeconds - m.previous.CPU.SystemSeconds) / total * 100),
				IOWaitPercent:   clampPercent((raw.CPU.IOWaitSeconds - m.previous.CPU.IOWaitSeconds) / total * 100),
				IOWaitAvailable: raw.CPU.IOWaitAvailable && m.previous.CPU.IOWaitAvailable,
			}
			if raw.Load != nil {
				result.CPU.Load1, result.CPU.Load5, result.CPU.Load15 = floatPointer(raw.Load[0]), floatPointer(raw.Load[1]), floatPointer(raw.Load[2])
			}
		}
	}
	result.Disks, result.Disk = deriveDisks(m.previous.Disks, raw.Disks, seconds)
	result.Interfaces, result.Network = deriveNetworks(m.previous.Networks, raw.Networks, raw.Interfaces, seconds)
	return result
}

func deriveDisks(previous, current map[string]DiskCounters, seconds float64) ([]Disk, *DiskSummary) {
	var values []Disk
	summary := &DiskSummary{}
	for name, now := range current {
		before, ok := previous[name]
		if !ok || now.ReadBytes < before.ReadBytes || now.WriteBytes < before.WriteBytes || now.Reads < before.Reads || now.Writes < before.Writes {
			continue
		}
		value := Disk{ID: name, Name: name, Online: true,
			ReadBytesPerSecond:       float64(now.ReadBytes-before.ReadBytes) / seconds,
			WriteBytesPerSecond:      float64(now.WriteBytes-before.WriteBytes) / seconds,
			ReadOperationsPerSecond:  float64(now.Reads-before.Reads) / seconds,
			WriteOperationsPerSecond: float64(now.Writes-before.Writes) / seconds,
		}
		if operations := now.Reads - before.Reads; operations > 0 && now.ReadTimeMS >= before.ReadTimeMS {
			value.ReadLatencyMS = floatPointer(float64(now.ReadTimeMS-before.ReadTimeMS) / float64(operations))
		}
		if operations := now.Writes - before.Writes; operations > 0 && now.WriteTimeMS >= before.WriteTimeMS {
			value.WriteLatencyMS = floatPointer(float64(now.WriteTimeMS-before.WriteTimeMS) / float64(operations))
		}
		summary.ReadBytesPerSecond += value.ReadBytesPerSecond
		summary.WriteBytesPerSecond += value.WriteBytesPerSecond
		summary.ReadOperationsPerSecond += value.ReadOperationsPerSecond
		summary.WriteOperationsPerSecond += value.WriteOperationsPerSecond
		values = append(values, value)
	}
	sort.Slice(values, func(i, j int) bool { return values[i].Name < values[j].Name })
	if len(values) == 0 {
		return nil, nil
	}
	return values, summary
}

func deriveNetworks(previous, current map[string]NetworkCounters, info map[string]InterfaceInfo, seconds float64) ([]NetworkInterface, *NetworkSummary) {
	var values []NetworkInterface
	summary := &NetworkSummary{}
	for name, now := range current {
		before, ok := previous[name]
		if !ok || now.ReceivedBytes < before.ReceivedBytes || now.SentBytes < before.SentBytes {
			continue
		}
		meta := info[name]
		value := NetworkInterface{ID: name, Name: name, Addresses: append([]string(nil), meta.Addresses...), Online: true,
			ReceivedBytesPerSecond: float64(now.ReceivedBytes-before.ReceivedBytes) / seconds,
			SentBytesPerSecond:     float64(now.SentBytes-before.SentBytes) / seconds,
			ReceivedErrors:         now.ReceivedErrors, SentErrors: now.SentErrors, ReceivedDrops: now.ReceivedDrops, SentDrops: now.SentDrops,
		}
		summary.ReceivedBytesPerSecond += value.ReceivedBytesPerSecond
		summary.SentBytesPerSecond += value.SentBytesPerSecond
		summary.ReceivedErrors += value.ReceivedErrors
		summary.SentErrors += value.SentErrors
		summary.ReceivedDrops += value.ReceivedDrops
		summary.SentDrops += value.SentDrops
		values = append(values, value)
	}
	sort.Slice(values, func(i, j int) bool { return values[i].Name < values[j].Name })
	if len(values) == 0 {
		return nil, nil
	}
	return values, summary
}

func (m *Monitor) Current() Overview {
	m.mu.RLock()
	current := m.current
	facts := m.facts
	factErr := m.factErr
	historyErr := m.historyErr
	m.mu.RUnlock()
	result := Overview{Facts: facts, Current: current, CollectedAt: current.At, Capabilities: capabilities(current), Errors: cloneErrors(current.Errors)}
	if current.CriticalStorage != nil && current.CriticalStorage.AvailableBytes < diskspace.MinimumWritableBytes {
		if result.Errors == nil {
			result.Errors = map[string]string{}
		}
		lowSpace := fmt.Sprintf("关键卷 %s 可用空间低于 100 MiB 可写下限", current.CriticalStorage.Mountpoint)
		if existing := result.Errors["storage"]; existing != "" {
			result.Errors["storage"] = existing + "；" + lowSpace
		} else {
			result.Errors["storage"] = lowSpace
		}
	}
	if factErr != "" {
		if result.Errors == nil {
			result.Errors = map[string]string{}
		}
		result.Errors["host"] = factErr
	}
	if historyErr != "" {
		if result.Errors == nil {
			result.Errors = map[string]string{}
		}
		result.Errors["history"] = historyErr
	}
	result.Stale = current.At.IsZero() || m.options.Now().Sub(current.At) > 15*time.Second
	return result
}

func (m *Monitor) Overview(ctx context.Context, selectedRange string) (Overview, error) {
	duration, ok := rangeDuration(selectedRange)
	if !ok {
		return Overview{}, errors.New("invalid host status range")
	}
	result := m.Current()
	if selectedRange == Range15Minutes {
		result.Series = m.liveSeries(sampleMetrics)
		return result, nil
	}
	bucketDuration := historyBucketDuration(selectedRange)
	cutoff := m.options.Now().Add(-duration)
	// Fix long-range charts loading every minute and every device detail: align the
	// query to the selected resolution, then return only bounded summary buckets.
	alignedCutoff := cutoff.Truncate(bucketDuration)
	if alignedCutoff.Before(cutoff) {
		alignedCutoff = alignedCutoff.Add(bucketDuration)
	}
	rows, err := m.db.QueryContext(ctx, chartHistoryQuery, alignedCutoff.Unix())
	if err != nil {
		return result, err
	}
	defer rows.Close()
	var bucket *historyAccumulator
	var timestamp int64
	var sampleCount int
	var metrics [len(chartMetricNames)]minuteChartMetric
	columns := []any{&timestamp, &sampleCount}
	for i := range metrics {
		columns = append(columns, &metrics[i].average, &metrics[i].maximum, &metrics[i].count)
	}
	for rows.Next() {
		if err := rows.Scan(columns...); err != nil {
			return result, err
		}
		minute, valid := decodeMinuteChart(&metrics, sampleCount)
		if !valid {
			continue
		}
		at := time.Unix(timestamp, 0).UTC().Truncate(bucketDuration)
		if bucket == nil || !bucket.at.Equal(at) {
			if bucket != nil {
				result.Series = append(result.Series, bucket.point())
			}
			bucket = newHistoryAccumulator(at)
		}
		bucket.add(minute)
	}
	if bucket != nil {
		result.Series = append(result.Series, bucket.point())
	}
	return result, rows.Err()
}

// LiveChart returns only the metrics drawn by the overview page.
func (m *Monitor) LiveChart() []SeriesPoint {
	return m.liveSeries(chartMetrics)
}

func (m *Monitor) liveSeries(project func(Sample) MetricValues) []SeriesPoint {
	m.mu.RLock()
	live := m.live.snapshot()
	m.mu.RUnlock()
	cutoff := m.options.Now().Add(-15 * time.Minute)
	var series []SeriesPoint
	for _, sample := range live {
		if !sample.At.Before(cutoff) {
			values := project(sample)
			series = append(series, SeriesPoint{At: sample.At, Average: values, Maximum: values})
		}
	}
	return series
}

func historyBucketDuration(selectedRange string) time.Duration {
	switch selectedRange {
	case Range6Hours:
		return 2 * time.Minute
	case Range24Hours:
		return 5 * time.Minute
	default:
		return time.Minute
	}
}

// Project only chart values so SQLite never copies device JSON into the Web heap.
var chartMetricNames = [...]string{"cpu.usedPercent", "memory.usedPercent", "storage.usedPercent",
	"disk.readBytesPerSecond", "disk.writeBytesPerSecond", "network.receivedBytesPerSecond", "network.sentBytesPerSecond"}

var chartHistoryQuery = func() string {
	columns := []string{"bucket_at", "sample_count"}
	for _, key := range chartMetricNames {
		for _, field := range []struct{ column, object string }{
			{"average_json", "values"}, {"maximum_json", "values"}, {"average_json", "counts"},
		} {
			columns = append(columns, fmt.Sprintf(`%s -> '$.%s."%s"'`, field.column, field.object, key))
		}
	}
	// Invalid JSON or non-object metric maps were skipped by the typed legacy reader.
	return "SELECT " + strings.Join(columns, ",") + ` FROM host_metric_minutes
		WHERE bucket_at >= ? AND json_valid(average_json) AND json_valid(maximum_json)
		AND json_type(average_json) IN ('object','null') AND json_type(maximum_json) IN ('object','null')
		AND coalesce(json_type(average_json,'$.values'),'null') IN ('object','null')
		AND coalesce(json_type(average_json,'$.counts'),'null') IN ('object','null')
		AND coalesce(json_type(maximum_json,'$.values'),'null') IN ('object','null')
		ORDER BY bucket_at`
}()

// SQLite's -> operator preserves the JSON type, including explicit null and booleans.
type minuteChartMetric struct{ average, maximum, count sql.NullString }

type chartReading struct {
	average, maximum sql.NullFloat64
	count            int64
}

func chartValue(token sql.NullString) (sql.NullFloat64, bool) {
	if !token.Valid {
		return sql.NullFloat64{}, true
	}
	if token.String == "null" {
		return sql.NullFloat64{Valid: true}, true
	}
	value, err := strconv.ParseFloat(token.String, 64)
	return sql.NullFloat64{Float64: value, Valid: true}, err == nil
}

func decodeMinuteChart(raw *[len(chartMetricNames)]minuteChartMetric, sampleCount int) (values [len(chartMetricNames)]chartReading, valid bool) {
	for i, metric := range raw {
		average, ok := chartValue(metric.average)
		if !ok {
			return values, false
		}
		maximum, ok := chartValue(metric.maximum)
		if !ok {
			return values, false
		}
		count := int64(0)
		if metric.count.Valid && metric.count.String != "null" {
			var err error
			count, err = strconv.ParseInt(metric.count.String, 10, 64)
			if err != nil {
				return values, false
			}
		}
		if count < 1 {
			count = int64(max(1, sampleCount))
		}
		values[i] = chartReading{average, maximum, count}
	}
	return values, true
}

type historyAccumulator struct {
	at      time.Time
	sum     [len(chartMetricNames)]float64
	weight  [len(chartMetricNames)]float64
	maximum map[string]float64
}

func newHistoryAccumulator(at time.Time) *historyAccumulator {
	return &historyAccumulator{at: at, maximum: make(map[string]float64, len(chartMetricNames))}
}

func (a *historyAccumulator) add(metrics [len(chartMetricNames)]chartReading) {
	for i, metric := range metrics {
		if metric.average.Valid {
			a.sum[i] += metric.average.Float64 * float64(metric.count)
			a.weight[i] += float64(metric.count)
		}
		if metric.maximum.Valid {
			key := chartMetricNames[i]
			if previous, exists := a.maximum[key]; !exists || metric.maximum.Float64 > previous {
				a.maximum[key] = metric.maximum.Float64
			}
		}
	}
}

func (a *historyAccumulator) point() SeriesPoint {
	average := make(map[string]float64, len(chartMetricNames))
	for i, key := range chartMetricNames {
		if a.weight[i] > 0 {
			average[key] = a.sum[i] / a.weight[i]
		}
	}
	return SeriesPoint{At: a.at, Average: MetricValues{Values: average}, Maximum: MetricValues{Values: a.maximum}}
}

func rangeDuration(value string) (time.Duration, bool) {
	switch value {
	case Range15Minutes:
		return 15 * time.Minute, true
	case Range1Hour, "":
		return time.Hour, true
	case Range6Hours:
		return 6 * time.Hour, true
	case Range24Hours:
		return 24 * time.Hour, true
	default:
		return 0, false
	}
}

func (m *Monitor) persist(bucket *minuteAccumulator) error {
	average, maximum := bucket.values()
	averageJSON, err := json.Marshal(persistedMetricValues{MetricValues: average, Counts: maps.Clone(bucket.valuesAcc.count)})
	if err != nil {
		return err
	}
	maximumJSON, err := json.Marshal(maximum)
	if err != nil {
		return err
	}
	_, err = m.db.Exec(`INSERT INTO host_metric_minutes(bucket_at, sample_count, average_json, maximum_json)
		VALUES (?, ?, ?, ?) ON CONFLICT(bucket_at) DO UPDATE SET sample_count=excluded.sample_count, average_json=excluded.average_json, maximum_json=excluded.maximum_json`, bucket.at.Unix(), bucket.count, string(averageJSON), string(maximumJSON))
	return err
}

func (m *Monitor) cleanup(ctx context.Context) error {
	_, err := m.db.ExecContext(ctx, "DELETE FROM host_metric_minutes WHERE bucket_at < ?", m.options.Now().Add(-m.options.Retention).Unix())
	return err
}

type metricAccumulator struct {
	sum, max map[string]float64
	count    map[string]int
}
type minuteAccumulator struct {
	at              time.Time
	count           int
	valuesAcc       metricAccumulator
	fs, disks, nets map[string]*metricAccumulator
}

func newMinuteAccumulator(at time.Time) *minuteAccumulator {
	return &minuteAccumulator{at: at, valuesAcc: newMetricAccumulator(), fs: map[string]*metricAccumulator{}, disks: map[string]*metricAccumulator{}, nets: map[string]*metricAccumulator{}}
}
func newMetricAccumulator() metricAccumulator {
	return metricAccumulator{sum: map[string]float64{}, max: map[string]float64{}, count: map[string]int{}}
}
func (a *metricAccumulator) add(values map[string]float64) {
	for key, value := range values {
		if math.IsNaN(value) || math.IsInf(value, 0) {
			continue
		}
		a.sum[key] += value
		a.count[key]++
		if a.count[key] == 1 || value > a.max[key] {
			a.max[key] = value
		}
	}
}
func (a *metricAccumulator) output() (map[string]float64, map[string]float64) {
	average, maximum := map[string]float64{}, map[string]float64{}
	for key, sum := range a.sum {
		average[key] = sum / float64(a.count[key])
		maximum[key] = a.max[key]
	}
	return average, maximum
}
func (a *minuteAccumulator) add(values MetricValues) {
	a.count++
	a.valuesAcc.add(values.Values)
	addDeviceValues(a.fs, values.Filesystems)
	addDeviceValues(a.disks, values.Disks)
	addDeviceValues(a.nets, values.Networks)
}
func addDeviceValues(target map[string]*metricAccumulator, values map[string]map[string]float64) {
	for id, metrics := range values {
		if target[id] == nil {
			value := newMetricAccumulator()
			target[id] = &value
		}
		target[id].add(metrics)
	}
}
func (a *minuteAccumulator) values() (MetricValues, MetricValues) {
	avgValues, maxValues := a.valuesAcc.output()
	average := MetricValues{Values: avgValues, Filesystems: map[string]map[string]float64{}, Disks: map[string]map[string]float64{}, Networks: map[string]map[string]float64{}}
	maximum := MetricValues{Values: maxValues, Filesystems: map[string]map[string]float64{}, Disks: map[string]map[string]float64{}, Networks: map[string]map[string]float64{}}
	outputDeviceValues(a.fs, average.Filesystems, maximum.Filesystems)
	outputDeviceValues(a.disks, average.Disks, maximum.Disks)
	outputDeviceValues(a.nets, average.Networks, maximum.Networks)
	return average, maximum
}
func outputDeviceValues(source map[string]*metricAccumulator, average, maximum map[string]map[string]float64) {
	for id, accumulator := range source {
		average[id], maximum[id] = accumulator.output()
	}
}

func chartMetrics(sample Sample) MetricValues {
	result := MetricValues{Values: make(map[string]float64, len(chartMetricNames))}
	if sample.CPU != nil {
		result.Values["cpu.usedPercent"] = sample.CPU.UsedPercent
	}
	if sample.Memory != nil {
		result.Values["memory.usedPercent"] = sample.Memory.UsedPercent
	}
	if sample.Storage != nil {
		result.Values["storage.usedPercent"] = sample.Storage.UsedPercent
	}
	if sample.Disk != nil {
		result.Values["disk.readBytesPerSecond"] = sample.Disk.ReadBytesPerSecond
		result.Values["disk.writeBytesPerSecond"] = sample.Disk.WriteBytesPerSecond
	}
	if sample.Network != nil {
		result.Values["network.receivedBytesPerSecond"] = sample.Network.ReceivedBytesPerSecond
		result.Values["network.sentBytesPerSecond"] = sample.Network.SentBytesPerSecond
	}
	return result
}

func sampleMetrics(sample Sample) MetricValues {
	result := chartMetrics(sample)
	result.Filesystems = map[string]map[string]float64{}
	result.Disks = map[string]map[string]float64{}
	result.Networks = map[string]map[string]float64{}
	if sample.CPU != nil {
		result.Values["cpu.userPercent"] = sample.CPU.UserPercent
		result.Values["cpu.systemPercent"] = sample.CPU.SystemPercent
		if sample.CPU.IOWaitAvailable {
			result.Values["cpu.ioWaitPercent"] = sample.CPU.IOWaitPercent
		}
		for key, value := range map[string]*float64{"cpu.load1": sample.CPU.Load1, "cpu.load5": sample.CPU.Load5, "cpu.load15": sample.CPU.Load15} {
			if value != nil {
				result.Values[key] = *value
			}
		}
	}
	if sample.Memory != nil {
		result.Values["memory.usedBytes"] = float64(sample.Memory.UsedBytes)
		if sample.Memory.SwapAvailable {
			result.Values["memory.swapUsedBytes"] = float64(sample.Memory.SwapUsedBytes)
			result.Values["memory.swapUsedPercent"] = sample.Memory.SwapUsedPercent
		}
		if sample.Memory.CommittedAvailable {
			result.Values["memory.committedBytes"] = float64(sample.Memory.CommittedBytes)
			result.Values["memory.commitLimitBytes"] = float64(sample.Memory.CommitLimitBytes)
		}
	}
	if sample.Storage != nil {
		result.Values["storage.availableBytes"] = float64(sample.Storage.AvailableBytes)
	}
	if sample.Disk != nil {
		result.Values["disk.readOperationsPerSecond"] = sample.Disk.ReadOperationsPerSecond
		result.Values["disk.writeOperationsPerSecond"] = sample.Disk.WriteOperationsPerSecond
	}
	if sample.Process != nil {
		result.Values["process.cpuPercent"] = sample.Process.CPUPercent
		result.Values["process.residentMemoryBytes"] = float64(sample.Process.ResidentMemoryBytes)
	}
	for _, value := range sample.Filesystems {
		result.Filesystems[value.ID] = map[string]float64{"usedPercent": value.UsedPercent, "availableBytes": float64(value.AvailableBytes)}
	}
	for _, value := range sample.Disks {
		metrics := map[string]float64{
			"readBytesPerSecond": value.ReadBytesPerSecond, "writeBytesPerSecond": value.WriteBytesPerSecond,
			"readOperationsPerSecond": value.ReadOperationsPerSecond, "writeOperationsPerSecond": value.WriteOperationsPerSecond,
		}
		if value.ReadLatencyMS != nil {
			metrics["readLatencyMS"] = *value.ReadLatencyMS
		}
		if value.WriteLatencyMS != nil {
			metrics["writeLatencyMS"] = *value.WriteLatencyMS
		}
		result.Disks[value.ID] = metrics
	}
	for _, value := range sample.Interfaces {
		result.Networks[value.ID] = map[string]float64{"receivedBytesPerSecond": value.ReceivedBytesPerSecond, "sentBytesPerSecond": value.SentBytesPerSecond}
	}
	return result
}

func constrainedFilesystem(filesystems []Filesystem) *Filesystem {
	var selected *Filesystem
	for index := range filesystems {
		if len(filesystems[index].Roles) == 0 {
			continue
		}
		if selected == nil || filesystems[index].UsedPercent > selected.UsedPercent {
			copy := filesystems[index]
			selected = &copy
		}
	}
	return selected
}

func summarizeStorage(filesystems []Filesystem) *StorageSummary {
	if len(filesystems) == 0 {
		return nil
	}
	summary := &StorageSummary{}
	seenDevices := map[string]bool{}
	for index, filesystem := range filesystems {
		deviceID := filesystem.Device
		if deviceID == "" {
			deviceID = filesystem.ID
		}
		if deviceID == "" {
			deviceID = filesystem.Mountpoint
		}
		if deviceID == "" {
			deviceID = fmt.Sprintf("filesystem-%d", index)
		}
		if seenDevices[deviceID] {
			continue
		}
		seenDevices[deviceID] = true
		summary.TotalBytes += filesystem.TotalBytes
		summary.UsedBytes += filesystem.UsedBytes
		summary.AvailableBytes += filesystem.AvailableBytes
	}
	if summary.TotalBytes > 0 {
		summary.UsedPercent = clampPercent(float64(summary.UsedBytes) / float64(summary.TotalBytes) * 100)
	}
	return summary
}
func capabilities(sample Sample) map[string]bool {
	diskLatency := false
	for _, disk := range sample.Disks {
		diskLatency = diskLatency || disk.ReadLatencyMS != nil || disk.WriteLatencyMS != nil
	}
	return map[string]bool{
		"cpu": sample.CPU != nil, "memory": sample.Memory != nil,
		"storage": len(sample.Filesystems) > 0, "disk": sample.Disk != nil,
		"network": sample.Network != nil, "process": sample.Process != nil,
		"loadAverage":      sample.CPU != nil && sample.CPU.Load1 != nil && sample.CPU.Load5 != nil && sample.CPU.Load15 != nil,
		"cpuIOWait":        sample.CPU != nil && sample.CPU.IOWaitAvailable,
		"swapMemory":       sample.Memory != nil && sample.Memory.SwapAvailable,
		"committedMemory":  sample.Memory != nil && sample.Memory.CommittedAvailable,
		"diskLatency":      diskLatency,
		"processOpenFiles": sample.Process != nil && sample.Process.OpenFilesAvailable,
		"processHandles":   sample.Process != nil && sample.Process.HandlesAvailable,
	}
}
func cloneErrors(values map[string]string) map[string]string {
	if len(values) == 0 {
		return nil
	}
	result := map[string]string{}
	for k, v := range values {
		result[k] = v
	}
	return result
}
func clampPercent(value float64) float64 {
	if value < 0 {
		return 0
	}
	if value > 100 {
		return 100
	}
	return value
}
func floatPointer(value float64) *float64 { copy := value; return &copy }
