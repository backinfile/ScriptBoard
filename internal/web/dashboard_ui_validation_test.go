package web

import "testing"

func TestStepUpTargetLabelsExcludeUntrustedDestinations(t *testing.T) {
	if got := stepUpTargetLabel(localeEnglishUS, "/config/quick-runs?secret=hidden"); got != "Quick Runs" {
		t.Fatal(got)
	}
	if got := stepUpTargetLabel(localeEnglishUS, "https://evil.test/secret"); got != "Previous page" {
		t.Fatal(got)
	}
}
