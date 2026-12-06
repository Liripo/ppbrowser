//go:build !windows

package main

// Go heap figures remain available. Process memory is currently measured on Windows.
func processMemory() memorySnapshot { return memorySnapshot{} }
