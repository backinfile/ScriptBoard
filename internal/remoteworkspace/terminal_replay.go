package remoteworkspace

const terminalReplayLimit = 256 << 10

// head is the oldest byte. end is the absolute offset of the next byte.
type terminalReplay struct {
	data []byte
	head int
	end  int64
}

func (r *terminalReplay) write(p []byte) {
	r.end += int64(len(p))
	if len(p) >= terminalReplayLimit {
		r.data = append(r.data[:0], p[len(p)-terminalReplayLimit:]...)
		r.head = 0
		return
	}
	n := min(len(p), terminalReplayLimit-len(r.data))
	r.data = append(r.data, p[:n]...)
	p = p[n:]
	if len(p) == 0 {
		return
	}
	// Overwrite the oldest bytes in place instead of copying the replay window on every write.
	n = copy(r.data[r.head:], p)
	copy(r.data, p[n:])
	r.head = (r.head + len(p)) % terminalReplayLimit
}

func (r *terminalReplay) read(offset int64, ended bool) Output {
	oldest := r.end - int64(len(r.data))
	start := max(oldest, min(offset, r.end))
	out := Output{Offset: start, Next: r.end, Ended: ended}
	if start == r.end {
		return out
	}
	pos := (r.head + int(start-oldest)) % len(r.data)
	out.Data = make([]byte, int(r.end-start))
	n := copy(out.Data, r.data[pos:])
	copy(out.Data[n:], r.data[:len(out.Data)-n])
	return out
}
