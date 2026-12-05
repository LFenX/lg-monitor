[CmdletBinding()]
param(
    [ValidatePattern('^[0-9A-Za-z][0-9A-Za-z.+_-]*$')]
    [string]$Version = 'dev',
    [string]$CompilerPath,
    [switch]$SkipBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$previousDirectory = Get-Location
try {
    Set-Location -LiteralPath $projectRoot
    if (-not $CompilerPath) {
        $command = Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { $CompilerPath = $command.Source }
        else { $CompilerPath = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe' }
    }
    if (-not (Test-Path -LiteralPath $CompilerPath -PathType Leaf)) {
        throw '未找到 Inno Setup 6.7.4。请传入 -CompilerPath，或先使用 scripts/get-inno.ps1 获取官方编译工具。'
    }
    $CompilerPath = (Resolve-Path -LiteralPath $CompilerPath).ProviderPath
    if (-not $SkipBuild) {
        & (Join-Path $PSScriptRoot 'build.ps1') -Version $Version
        if ($LASTEXITCODE -ne 0) { throw '程序构建失败，没有打包。' }
    }
    $program = Join-Path $projectRoot 'bin\lgmon.exe'
    if (-not (Test-Path -LiteralPath $program -PathType Leaf)) { throw '缺少 bin/lgmon.exe，请先构建。' }
    $goCommand = Get-Command go -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($goCommand) { $goExecutable = $goCommand.Source }
    else { $goExecutable = Join-Path $env:ProgramFiles 'Go\bin\go.exe' }
    $buildInfo = @(& $goExecutable version -m $program)
    if ($LASTEXITCODE -ne 0) { throw '无法读取程序的 Go 构建信息。' }
    $details = $buildInfo -join "`n"
    if ($details -match 'installerfixture' -or $details -notmatch 'CGO_ENABLED=0' -or $details -notmatch 'GOOS=windows' -or $details -notmatch 'GOARCH=amd64' -or $details -notmatch '-tags=webui') {
        throw '只允许打包嵌入网页的 Windows amd64、CGO_ENABLED=0 正式载荷；禁止夹具或其他架构。'
    }
    $reportedVersion = @(& $program version)
    if ($LASTEXITCODE -ne 0 -or $reportedVersion.Count -eq 0 -or $reportedVersion[0] -ne ('版本：' + $Version)) { throw '载荷版本与 -Version 不匹配，请重新构建。' }
    $null = & $program setup --help
    if ($LASTEXITCODE -ne 0) { throw '载荷没有 setup 安装编排命令，不能生成安装包。' }

    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($program))
    try {
        if ($reader.ReadUInt16() -ne 0x5A4D) { throw '载荷不是 Windows PE 程序。' }
        $reader.BaseStream.Position = 0x3C
        $header = $reader.ReadUInt32()
        $reader.BaseStream.Position = $header
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { throw '载荷不是 x64 PE 程序。' }
    }
    finally { $reader.Dispose() }

    $numeric = '0.0.0.0'
    if ($Version -match '^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:[-+_].*)?$') {
        $parts = @($Matches[1], $Matches[2], $Matches[3], '0')
        if ($Matches.ContainsKey(4) -and $Matches[4]) { $parts[3] = $Matches[4] }
        foreach ($part in $parts) { if ([long]$part -gt 65535) { throw 'Windows 版本号的每一段必须为 0～65535。' } }
        $numeric = $parts -join '.'
    }
    $output = Join-Path $projectRoot 'dist'
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    # The wizard pictures and icon are drawn for this build only, so the working tree stays clean.
    $art = Join-Path ([IO.Path]::GetTempPath()) ('lgmon-installer-art-' + [Guid]::NewGuid().ToString('N'))
    try {
        $pictures = & (Join-Path $PSScriptRoot 'installer-art.ps1') -OutputDirectory $art | ConvertFrom-Json
        $defines = @('/Q', ('/DAppVersion=' + $Version), ('/DNumericVersion=' + $numeric), ('/DPayloadFile=' + $program), ('/DOutputDirectory=' + $output), ('/DWizardImages=' + $pictures.wizardImages), ('/DWizardSmallImages=' + $pictures.wizardSmallImages), ('/DArtIcon=' + $pictures.icon))
        # lgmon's own window ships beside lgmon.exe when it was built; without it lgmon opens an Edge app window.
        $window = Join-Path $projectRoot 'bin\lgmon-window.exe'
        if (Test-Path -LiteralPath $window -PathType Leaf) { $defines += ('/DWindowFile=' + $window) }
        & $CompilerPath @defines (Join-Path $PSScriptRoot 'lgmon.iss')
        if ($LASTEXITCODE -ne 0) { throw 'Inno Setup 编译失败，请检查编译器版本和上面的错误。' }
    }
    finally {
        if (Test-Path -LiteralPath $art) { Remove-Item -LiteralPath $art -Recurse -Force }
    }
    $installer = Join-Path $output ('lgmon-' + $Version + '-windows-amd64-setup.exe')
    if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw '编译器没有生成预期安装包。' }
    # lgmon-setup is the installer people see: one window and a progress bar, running the package above silently.
    $payload = Join-Path $projectRoot 'cmd\lgmon-setup\payload'
    $front = Join-Path $output ('lgmon-setup-' + $Version + '.exe')
    $previousGo = @($env:CGO_ENABLED, $env:GOOS, $env:GOARCH)
    New-Item -ItemType Directory -Path $payload -Force | Out-Null
    try {
        Copy-Item -LiteralPath $installer -Destination (Join-Path $payload 'engine.exe') -Force
        $env:CGO_ENABLED = '0'; $env:GOOS = 'windows'; $env:GOARCH = 'amd64'
        & $goExecutable build -tags setuppayload -trimpath -ldflags ('-s -w -H windowsgui -X main.version=' + $Version) -o $front './cmd/lgmon-setup'
        if ($LASTEXITCODE -ne 0) { throw 'lgmon-setup 构建失败，请修复上面的 Go 编译错误。' }
    }
    finally {
        $env:CGO_ENABLED, $env:GOOS, $env:GOARCH = $previousGo
        Remove-Item -LiteralPath $payload -Recurse -Force -ErrorAction SilentlyContinue
    }
    $head = & git rev-parse HEAD
    if ($LASTEXITCODE -ne 0) { throw '无法记录安装包源代码版本。' }
    $dirty = [bool](@(git status --porcelain).Count)
    $manifest = [ordered]@{
        product = 'lg-monitor'; version = $Version; commit = $head.Trim(); workingTreeDirty = $dirty
        platform = 'windows/amd64'; cgoEnabled = $false; frontendEmbedded = $true; fixture = $false
        builtAt = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        compiler = [ordered]@{name='Inno Setup'; sha256=(Get-FileHash -LiteralPath $CompilerPath -Algorithm SHA256).Hash.ToLowerInvariant()}
        program = [ordered]@{file='lgmon.exe'; sha256=(Get-FileHash -LiteralPath $program -Algorithm SHA256).Hash.ToLowerInvariant(); reportedVersion=($reportedVersion -join ' ')}
        installer = [ordered]@{file=[IO.Path]::GetFileName($installer); sha256=(Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant(); authenticode=(Get-AuthenticodeSignature -LiteralPath $installer).Status.ToString()}
        setup = [ordered]@{file=[IO.Path]::GetFileName($front); sha256=(Get-FileHash -LiteralPath $front -Algorithm SHA256).Hash.ToLowerInvariant()}
        language = [ordered]@{source='https://github.com/jrsoftware/issrc/blob/is-6_7_4/Files/Languages/Unofficial/ChineseSimplified.isl';sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'ChineseSimplified.isl') -Algorithm SHA256).Hash.ToLowerInvariant()}
    }
    $manifestPath = Join-Path $output ('lgmon-' + $Version + '-windows-amd64-setup.json')
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
    Write-Output ('已生成安装包：' + $installer)
    Write-Output ('已生成安装器：' + $front)
    Write-Output ('已生成构建记录：' + $manifestPath)
}
finally { Set-Location -LiteralPath $previousDirectory.Path }
