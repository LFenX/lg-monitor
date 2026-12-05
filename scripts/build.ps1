[CmdletBinding()]
param(
    [ValidatePattern('^[0-9A-Za-z][0-9A-Za-z.+_-]*$')]
    [string]$Version = 'dev',
    # 'enforce' makes the build ask for a beta key (internal/license); empty leaves it ungated.
    [ValidatePattern('^(|enforce)$')]
    [string]$License = '',
    # Where the beta license service runs, when not at the built-in address.
    [ValidatePattern('^(|https://[A-Za-z0-9.-]+(:[0-9]+)?)$')]
    [string]$LicenseServer = '',
    # Where the optional multi-device cloud sync worker runs, when not at sync.lfen.ink.
    [ValidatePattern('^(|https?://[A-Za-z0-9.-]+(:[0-9]+)?)$')]
    [string]$SyncServer = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$previousCGO = $env:CGO_ENABLED
$previousGOOS = $env:GOOS
$previousGOARCH = $env:GOARCH

Push-Location $projectRoot
try {
    $goCommand = Get-Command go -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $goCommand) {
        $installedGo = Join-Path $env:ProgramFiles 'Go\bin\go.exe'
        if (-not (Test-Path -LiteralPath $installedGo -PathType Leaf)) {
            throw 'Go 未安装或不在 PATH 中，请安装 Go 1.27 后重新运行。'
        }
        $goExecutable = $installedGo
    }
    else {
        $goExecutable = $goCommand.Source
    }

    $pnpmCommand = Get-Command pnpm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $pnpmCommand) {
        throw 'pnpm 未安装或不在 PATH 中，请安装 Node 22.22.2+ 和 pnpm 11.21.0 后重试。'
    }
    Push-Location (Join-Path $projectRoot 'web')
    try {
        & $pnpmCommand.Source install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败，请检查 Node、pnpm 版本和网络。' }
        & $pnpmCommand.Source build
        if ($LASTEXITCODE -ne 0) { throw '前端构建失败，请修复上面的错误后重试。' }
    }
    finally { Pop-Location }

    $commit = & git rev-parse --short HEAD
    if ($LASTEXITCODE -ne 0) {
        throw '读取 Git 提交号失败，请在完整的 Git 仓库中构建。'
    }
    $buildTime = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    $linkerFlags = '-s -w -X main.version={0} -X main.commit={1} -X main.buildTime={2} -X github.com/LFenX/lg-monitor/internal/provenance.BuildCommit={1} -X github.com/LFenX/lg-monitor/internal/provenance.BuildTime={2}' -f $Version, $commit.Trim(), $buildTime
    if ($License) { $linkerFlags += ' -X github.com/LFenX/lg-monitor/internal/license.mode=' + $License }
    if ($LicenseServer) { $linkerFlags += ' -X github.com/LFenX/lg-monitor/internal/license.server=' + $LicenseServer }
    if ($SyncServer) { $linkerFlags += ' -X github.com/LFenX/lg-monitor/internal/cloud.defaultServer=' + $SyncServer }

    New-Item -ItemType Directory -Path (Join-Path $projectRoot 'bin') -Force | Out-Null
    $env:CGO_ENABLED = '0'
    $env:GOOS = 'windows'
    $env:GOARCH = 'amd64'
    & $goExecutable build -tags webui -trimpath -ldflags $linkerFlags -o 'bin\lgmon.exe' './cmd/lgmon'
    if ($LASTEXITCODE -ne 0) {
        throw '构建失败，请修复上面的 Go 编译错误后重试。'
    }
    Write-Output ('已生成：{0}' -f (Join-Path $projectRoot 'bin\lgmon.exe'))
    # The launcher window is a GUI program of its own: no console, and the WebView2 library stays out of lgmon.exe.
    & $goExecutable build -trimpath -ldflags ('-H windowsgui ' + $linkerFlags) -o 'bin\lgmon-window.exe' './cmd/lgmon-window'
    if ($LASTEXITCODE -ne 0) {
        throw '构建 lgmon 窗口失败，请修复上面的 Go 编译错误后重试。'
    }
    Write-Output ('已生成：{0}' -f (Join-Path $projectRoot 'bin\lgmon-window.exe'))
}
finally {
    $env:CGO_ENABLED = $previousCGO
    $env:GOOS = $previousGOOS
    $env:GOARCH = $previousGOARCH
    Pop-Location
}
