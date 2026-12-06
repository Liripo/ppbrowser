param([int]$Samples=80,[int]$Rounds=2)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    $portableGo=Join-Path $PSScriptRoot '..\.tools\go\bin\go.exe'
    $goExe=if(Test-Path $portableGo){(Resolve-Path $portableGo).Path}else{(Get-Command go).Source}
    $env:GOPATH=Join-Path $PSScriptRoot '..\.tools\gopath'
    $env:GOCACHE=Join-Path $PSScriptRoot '..\.tools\gocache'
    New-Item -ItemType Directory -Force -Path results/windows | Out-Null
    $benchCpu=Get-CimInstance Win32_Processor | Select-Object -First 1
    $benchGpu=Get-CimInstance Win32_VideoController | Select-Object -First 1
    $benchOs=Get-CimInstance Win32_OperatingSystem
    @{
        cpu=$benchCpu.Name; physical_cores=$benchCpu.NumberOfCores
        logical_processors=$benchCpu.NumberOfLogicalProcessors
        gpu=$benchGpu.Name; gpu_driver=$benchGpu.DriverVersion
        desktop_pixels=@($benchGpu.CurrentHorizontalResolution,$benchGpu.CurrentVerticalResolution)
        os=$benchOs.Caption; os_version=$benchOs.Version; visible_ram_kib=$benchOs.TotalVisibleMemorySize
    } | ConvertTo-Json | Set-Content -LiteralPath results/windows/hardware.json -Encoding utf8
    & $goExe build -tags e2e -ldflags '-H=windowsgui' -o bin/scatter-demo.exe .
    if($LASTEXITCODE -ne 0){throw 'MyGo build failed'}
    python scripts/benchmark.py --samples $Samples --rounds $Rounds
    if($LASTEXITCODE -ne 0){throw 'Benchmark failed; inspect raw frame logs'}
    python scripts/report.py
    if($LASTEXITCODE -ne 0){throw 'Report failed'}
} finally {Pop-Location}
