package main

import (
	"github.com/egoist/mygo/ui"
	"testing"
)

func TestStablePrefix(t *testing.T) {
	a, b := makePoints(10), makePoints(20)
	for i := range a {
		if a[i] != b[i] {
			t.Fatalf("point %d differs", i)
		}
	}
}

func TestNativeControls(t *testing.T) {
	a := &app{colored: true}
	a.load(100_000)
	tt := ui.NewTester(a.view, 1280, 820)
	if !tt.HasText("100,000 个细胞") {
		t.Fatal("initial point count missing")
	}
	if err := tt.Click("100 万点"); err != nil {
		t.Fatal(err)
	}
	if len(a.points) != 1_000_000 || !tt.HasText("1,000,000 个细胞") {
		t.Fatal("million point switch failed")
	}
	if err := tt.Click("10 万点"); err != nil {
		t.Fatal(err)
	}
	if len(a.points) != 100_000 {
		t.Fatal("100k switch failed")
	}
	if err := tt.Click("刷新内存"); err != nil {
		t.Fatal(err)
	}
	if a.memory.HeapAllocBytes == 0 {
		t.Fatal("heap metric missing")
	}
}
