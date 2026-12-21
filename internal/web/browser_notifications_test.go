package web

import (
	"testing"

	"scriptboard/internal/auditlog"
)

func TestBrowserNotificationFeed(t *testing.T) {
	var feed browserNotificationFeed
	publish := func(action, result string) {
		feed.publish(auditlog.CommittedEvent{Event: auditlog.Event{
			Action: action, Result: result, Target: "resource",
		}})
	}
	publish("run_completed", "succeeded")
	items, cursor, changed := feed.read(-1)
	if len(items) != 0 || cursor != 1 {
		t.Fatal("a first connection must skip earlier results")
	}
	publish("login", "failed")
	publish("update_download", "succeeded")
	publish("run_completed", "running")
	select {
	case <-changed:
		t.Fatal("unrelated events must stay out of the browser stream")
	default:
	}
	for _, state := range []string{"succeeded", "failed", "cancelled", "timed_out"} {
		publish("run_completed", state)
	}
	publish("website_monitor_down", "failed")
	publish("website_monitor_recovered", "succeeded")
	select {
	case <-changed:
	default:
		t.Fatal("a new result must wake waiting clients")
	}
	items, last, _ := feed.read(cursor)
	if len(items) != 6 || last != 7 {
		t.Fatalf("unexpected reconnect batch %v, cursor %d", items, last)
	}
	for i, state := range []string{"succeeded", "failed", "cancelled", "timed_out", "down", "recovered"} {
		item := items[i]
		if item.State != state || (item.Kind == "run") != (i < 4) || item.sequence != int64(i+2) {
			t.Fatalf("unexpected item %d: %+v", i, item)
		}
	}
	if items, _, _ := feed.read(last); len(items) != 0 {
		t.Fatal("a reconnect repeated delivered results")
	}
	for range 70 {
		publish("run_completed", "succeeded")
	}
	if items, last, _ := feed.read(cursor); len(items) != 64 || items[0].sequence != last-63 {
		t.Fatal("the reconnect window must retain the most recent 64 results")
	}
}
