package appstatus

import (
	"context"
	"errors"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/mem"
	"github.com/shirou/gopsutil/v4/process"

	"scriptboard/internal/secretredaction"
)

type SystemProbe struct {
	logicalCores int
	docker       *dockerCollector
	dockerError  error
	dockerSample dockerSnapshot
	mu           sync.Mutex
}

const dockerSnapshotInterval = 15 * time.Second

type dockerSnapshot struct {
	collectedAt time.Time
	containers  []RawContainer
	ids         []string
	available   bool
	err         error
}

func NewSystemProbe() *SystemProbe {
	logicalCores, _ := cpu.Counts(true)
	if logicalCores < 1 {
		logicalCores = 1
	}
	docker, dockerError := newDockerCollector()
	return &SystemProbe{logicalCores: logicalCores, docker: docker, dockerError: dockerError}
}

func (p *SystemProbe) Snapshot(ctx context.Context) RawSnapshot {
	p.mu.Lock()
	defer p.mu.Unlock()
	result := RawSnapshot{
		CollectedAt:  time.Now().UTC(),
		LogicalCores: p.logicalCores,
		Errors:       map[string]string{},
	}
	if memory, err := mem.VirtualMemoryWithContext(ctx); err == nil {
		result.TotalMemoryBytes = memory.Total
	} else {
		result.Errors["memory"] = secretredaction.String(err.Error())
	}
	processes, err := process.ProcessesWithContext(ctx)
	if err != nil {
		result.Errors["host"] = secretredaction.String(err.Error())
	} else {
		threadCounts, _ := snapshotThreadCounts(ctx)
		result.Processes = make([]RawProcess, 0, len(processes))
		for _, item := range processes {
			raw, ok := collectProcess(ctx, item, threadCounts)
			if ok {
				result.Processes = append(result.Processes, raw)
			}
		}
	}
	if p.dockerError != nil {
		result.Errors["docker"] = secretredaction.String(p.dockerError.Error())
	} else if p.docker != nil {
		sample := p.snapshotDocker(ctx, result.CollectedAt)
		result.Containers = sample.containers
		result.DockerAvailable = sample.available
		result.DockerCollectedAt = sample.collectedAt
		if sample.err != nil {
			result.Errors["docker"] = secretredaction.String(sample.err.Error())
		}
		if runtime.GOOS == "linux" && len(sample.ids) > 0 {
			result.Processes = excludeContainerProcesses(result.Processes, sample.ids)
		}
	}
	if len(result.Errors) == 0 {
		result.Errors = nil
	}
	return result
}

func (p *SystemProbe) snapshotDocker(ctx context.Context, now time.Time) dockerSnapshot {
	// Process snapshots are collected every five seconds. Reuse the same Docker
	// sample between container collections to avoid per-container stats bursts.
	if p.dockerSample.collectedAt.IsZero() || now.Sub(p.dockerSample.collectedAt) >= dockerSnapshotInterval {
		containers, ids, available, err := p.docker.Snapshot(ctx, p.logicalCores, now)
		p.dockerSample = dockerSnapshot{collectedAt: now, containers: containers, ids: ids, available: available, err: err}
	}
	return p.dockerSample
}

func (p *SystemProbe) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.docker == nil {
		return nil
	}
	return p.docker.Close()
}

func (p *SystemProbe) OperateContainer(ctx context.Context, name string, action ContainerAction) error {
	if p.dockerError != nil {
		return p.dockerError
	}
	if p.docker == nil {
		return errors.New("Docker Engine is unavailable")
	}
	if err := p.docker.OperateContainer(ctx, name, action); err != nil {
		return err
	}
	p.mu.Lock()
	p.dockerSample = dockerSnapshot{}
	p.mu.Unlock()
	return nil
}

func excludeContainerProcesses(processes []RawProcess, containerIDs []string) []RawProcess {
	filtered := processes[:0]
	for _, process := range processes {
		content, err := os.ReadFile("/proc/" + stringProcessID(process.PID) + "/cgroup")
		if err == nil && cgroupMatchesContainer(string(content), containerIDs) {
			continue
		}
		filtered = append(filtered, process)
	}
	return filtered
}

func cgroupMatchesContainer(content string, containerIDs []string) bool {
	content = strings.ToLower(content)
	for _, id := range containerIDs {
		id = strings.ToLower(strings.TrimSpace(id))
		if id == "" {
			continue
		}
		if strings.Contains(content, id) || len(id) >= 12 && strings.Contains(content, id[:12]) {
			return true
		}
	}
	return false
}

func stringProcessID(value int32) string {
	if value == 0 {
		return "0"
	}
	var buffer [12]byte
	position := len(buffer)
	for value > 0 {
		position--
		buffer[position] = byte('0' + value%10)
		value /= 10
	}
	return string(buffer[position:])
}

func collectProcess(ctx context.Context, item *process.Process, threadCounts map[int32]int32) (RawProcess, bool) {
	name, nameErr := item.NameWithContext(ctx)
	if nameErr != nil || name == "" {
		return RawProcess{}, false
	}
	raw := RawProcess{PID: item.Pid, Name: name}
	if value, err := item.PpidWithContext(ctx); err == nil {
		raw.ParentPID = value
	}
	if value, err := item.CreateTimeWithContext(ctx); err == nil {
		raw.CreatedAt = time.UnixMilli(value).UTC()
	}
	if value, err := item.ExeWithContext(ctx); err == nil {
		raw.ExecutablePath = value
	}
	if raw.ExecutablePath == "" && processIsKernelThread(ctx, item.Pid) {
		raw.KernelThread = true
		return raw, true
	}
	if value, err := item.TimesWithContext(ctx); err == nil {
		raw.CPUSeconds = value.User + value.System + value.Idle + value.Nice +
			value.Iowait + value.Irq + value.Softirq + value.Steal
	}
	if value, err := item.MemoryInfoWithContext(ctx); err == nil {
		raw.ResidentMemoryBytes = value.RSS
	}
	if value, ok := threadCounts[item.Pid]; ok {
		raw.Threads = value
	} else if value, err := item.NumThreadsWithContext(ctx); err == nil {
		raw.Threads = value
	}
	if value, err := item.IOCountersWithContext(ctx); err == nil {
		raw.ReadBytes = value.ReadBytes
		raw.WriteBytes = value.WriteBytes
	}
	return raw, true
}

var _ Probe = (*SystemProbe)(nil)
