param([ValidateSet(100000,1000000)][int]$Points=100000)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    $portableGo=Join-Path $PSScriptRoot '..\.tools\go\bin\go.exe'
    $goExe=if(Test-Path $portableGo){(Resolve-Path $portableGo).Path}else{(Get-Command go).Source}
    $env:GOPATH=Join-Path $PSScriptRoot '..\.tools\gopath'
    $env:GOCACHE=Join-Path $PSScriptRoot '..\.tools\gocache'
    & $goExe build -ldflags '-H=windowsgui' -o bin/scatter-lab.exe .
    if($LASTEXITCODE -ne 0){throw 'MyGo build failed'}
    Start-Process -FilePath (Resolve-Path bin/scatter-lab.exe) -ArgumentList @('-points',$Points)
} finally {Pop-Location}
