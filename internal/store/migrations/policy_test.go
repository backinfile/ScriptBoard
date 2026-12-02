package migrations

import "testing"

func TestCompatible(t *testing.T) {
	for version := 20; version <= 68; version++ {
		if !Compatible(69, version) {
			t.Fatalf("schema 69 rejects predecessor %d", version)
		}
	}
	for version := 20; version <= 56; version++ {
		if !Compatible(57, version) {
			t.Fatalf("schema 57 should accept supported predecessor %d", version)
		}
	}
	for _, version := range []int{0, 19, 58} {
		if Compatible(57, version) {
			t.Fatalf("schema 57 unexpectedly accepts %d", version)
		}
	}
	if !Compatible(58, 57) {
		t.Fatal("schema 58 should accept schema 57 after the approval migration was declared")
	}
	for version := 20; version <= 58; version++ {
		if !Compatible(59, version) {
			t.Fatalf("schema 59 should accept supported predecessor %d", version)
		}
	}
	for version := 20; version <= 59; version++ {
		if !Compatible(60, version) {
			t.Fatalf("schema 60 should accept supported predecessor %d", version)
		}
	}
	for version := 20; version <= 60; version++ {
		if !Compatible(61, version) {
			t.Fatalf("schema 61 should accept supported predecessor %d", version)
		}
	}
	for version := 20; version <= 61; version++ {
		if !Compatible(62, version) {
			t.Fatalf("schema 62 should accept supported predecessor %d", version)
		}
	}
	for version := 20; version <= 63; version++ {
		if !Compatible(64, version) {
			t.Fatalf("schema 64 should accept supported predecessor %d", version)
		}
	}
	for version := 20; version <= 64; version++ {
		if !Compatible(65, version) {
			t.Fatalf("schema 65 should accept supported predecessor %d", version)
		}
	}
	for version := 20; version <= 65; version++ {
		if !Compatible(66, version) {
			t.Fatalf("schema 66 should accept predecessor %d", version)
		}
	}
	for version := 20; version <= 66; version++ {
		if !Compatible(67, version) {
			t.Fatalf("schema 67 should accept predecessor %d", version)
		}
	}
	for version := 20; version <= 67; version++ {
		if !Compatible(68, version) {
			t.Fatalf("schema 68 should accept predecessor %d", version)
		}
	}
	for version := 20; version <= 72; version++ {
		if !Compatible(73, version) {
			t.Fatalf("schema 73 should accept predecessor %d", version)
		}
	}
	for version := 20; version <= 73; version++ {
		if !Compatible(74, version) {
			t.Fatalf("schema 74 should accept predecessor %d", version)
		}
	}
	if !Compatible(78, 77) || Compatible(78, 79) {
		t.Fatal("remote workspace migration must accept schema 77 and reject newer schemas")
	}
	if !Compatible(77, 76) || Compatible(77, 78) {
		t.Fatal("schema 77 must accept schema 76 and reject newer databases")
	}
	if !Compatible(57, 57) {
		t.Fatal("a current database must always remain compatible")
	}
}
