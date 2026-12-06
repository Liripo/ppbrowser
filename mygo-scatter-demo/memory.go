package main

import "runtime"

type memorySnapshot struct {
	WorkingSetBytes     uint64 `json:"working_set_bytes"`
	PrivateBytes        uint64 `json:"private_bytes"`
	PeakWorkingSetBytes uint64 `json:"peak_working_set_bytes"`
	HeapAllocBytes      uint64 `json:"heap_alloc_bytes"`
	HeapSysBytes        uint64 `json:"heap_sys_bytes"`
	NumGC               uint32 `json:"gc_cycles"`
}

func memoryNow() memorySnapshot {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	s := processMemory()
	s.HeapAllocBytes = m.HeapAlloc
	s.HeapSysBytes = m.HeapSys
	s.NumGC = m.NumGC
	return s
}
