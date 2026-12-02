package remoteworkspace

import (
	"bytes"
	"testing"
)

func TestTerminalReplayWrapAndResume(t *testing.T) {
	var replay terminalReplay
	var history []byte
	for _, size := range []int{0, 31, terminalReplayLimit - 33, 9, 8192, terminalReplayLimit, terminalReplayLimit + 23, 17} {
		p := make([]byte, size)
		for i := range p {
			p[i] = byte((i + len(history)) % 251)
		}
		replay.write(p)
		history = append(history, p...)
		end := int64(len(history))
		first := max(int64(0), end-terminalReplayLimit)
		for _, offset := range []int64{-1, first - 1, first, first + 3, end / 2, end - 1, end, end + 1} {
			got := replay.read(offset, true)
			start := max(first, min(offset, end))
			if got.Offset != start || got.Next != end || !got.Ended || !bytes.Equal(got.Data, history[start:]) {
				t.Fatalf("write %d, offset %d: replay [%d,%d)", size, offset, got.Offset, got.Next)
			}
			// A reader must not be able to change the ring.
			if len(got.Data) > 0 {
				got.Data[0] ^= 0xff
			}
		}
	}
}
