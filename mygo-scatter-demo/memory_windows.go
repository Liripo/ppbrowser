package main

import (
	"syscall"
	"unsafe"
)

var getProcessMemoryInfo = syscall.NewLazyDLL("psapi.dll").NewProc("GetProcessMemoryInfo")
var getCurrentProcess = syscall.NewLazyDLL("kernel32.dll").NewProc("GetCurrentProcess")

func processMemory() memorySnapshot {
	type counters struct {
		Size                                                                                                                      uint32
		Faults                                                                                                                    uint32
		PeakWorkingSet, WorkingSet, PeakPagedQuota, PagedQuota, PeakNonPagedQuota, NonPagedQuota, Pagefile, PeakPagefile, Private uintptr
	}
	var m counters
	m.Size = uint32(unsafe.Sizeof(m))
	handle, _, _ := getCurrentProcess.Call()
	ok, _, _ := getProcessMemoryInfo.Call(handle, uintptr(unsafe.Pointer(&m)), uintptr(m.Size))
	if ok == 0 {
		return memorySnapshot{}
	}
	return memorySnapshot{WorkingSetBytes: uint64(m.WorkingSet), PrivateBytes: uint64(m.Private), PeakWorkingSetBytes: uint64(m.PeakWorkingSet)}
}
