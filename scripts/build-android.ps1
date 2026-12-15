[CmdletBinding()]
param(
    [ValidatePattern('^[0-9A-Za-z][0-9A-Za-z.+_-]*$')]
    [string]$Version = 'dev',
    [ValidatePattern('^(|enforce)$')]
    [string]$License = '',
    [ValidatePattern('^(|https://[A-Za-z0-9.-]+(:[0-9]+)?)$')]
    [string]$LicenseServer = '',
    [ValidatePattern('^(|https?://[A-Za-z0-9.-]+(:[0-9]+)?)$')]
    [string]$SyncServer = '',
    [ValidateSet('release', 'debug')]
    [string]$BuildType = 'release',
    [switch]$SkipWebBuild,
    [switch]$SkipTests,
    [string[]]$ABIs = @('arm64-v8a', 'x86_64')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$previousCGO = $env:CGO_ENABLED
$previousGOOS = $env:GOOS
$previousGOARCH = $env:GOARCH
$previousJavaHome = $env:JAVA_HOME
$previousAndroidHome = $env:ANDROID_HOME
$previousLgmonVersion = $env:LGMON_VERSION

function Resolve-JavaHome {
    if ($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin\java.exe') -PathType Leaf)) {
        return $env:JAVA_HOME
    }
    $javaCmd = Get-Command java -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($javaCmd) {
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $props = & $javaCmd.Source -XshowSettings:properties -version 2>&1 | Out-String
        $ErrorActionPreference = $prevPref
        if ($props -match 'java\.home\s*=\s*(.+)') {
            $detected = $Matches[1].Trim()
            if (Test-Path -LiteralPath (Join-Path $detected 'bin\java.exe') -PathType Leaf) {
                return $detected
            }
        }
    }
    throw '未找到可用的 JDK（需要 JDK 17–23），请设置 JAVA_HOME 后重试。'
}

function Resolve-AndroidSdk {
    foreach ($candidate in @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, (Join-Path $env:LOCALAPPDATA 'Android\Sdk'))) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Container)) {
            return $candidate
        }
    }
    throw '未找到 Android SDK，请安装 Android SDK 并设置 ANDROID_HOME。'
}

Push-Location $projectRoot
try {
    $goCommand = Get-Command go -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($goCommand) {
        $goExecutable = $goCommand.Source
    }
    else {
        $installedGo = Join-Path $env:ProgramFiles 'Go\bin\go.exe'
        if (-not (Test-Path -LiteralPath $installedGo -PathType Leaf)) {
            throw 'Go 未安装或不在 PATH 中，请安装 Go 1.27 后重新运行。'
        }
        $goExecutable = $installedGo
    }

    if (-not $SkipWebBuild) {
        $pnpmCommand = Get-Command pnpm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $pnpmCommand) {
            throw 'pnpm 未安装或不在 PATH 中，请安装 Node 22+ 和 pnpm 后重试。'
        }
        Push-Location (Join-Path $projectRoot 'web')
        try {
            & $pnpmCommand.Source install --frozen-lockfile
            if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败。' }
            & $pnpmCommand.Source build
            if ($LASTEXITCODE -ne 0) { throw '前端构建失败。' }
        }
        finally { Pop-Location }
    }

    $commit = (& git rev-parse --short HEAD).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw '读取 Git 提交号失败。'
    }
    $buildTime = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    $linkerFlags = '-s -w -X main.version={0} -X main.commit={1} -X main.buildTime={2} -X github.com/LFenX/lg-monitor/internal/provenance.BuildCommit={1} -X github.com/LFenX/lg-monitor/internal/provenance.BuildTime={2}' -f $Version, $commit, $buildTime
    if ($License) { $linkerFlags += ' -X github.com/LFenX/lg-monitor/internal/license.mode=' + $License }
    if ($LicenseServer) { $linkerFlags += ' -X github.com/LFenX/lg-monitor/internal/license.server=' + $LicenseServer }
    if ($SyncServer) { $linkerFlags += ' -X github.com/LFenX/lg-monitor/internal/cloud.defaultServer=' + $SyncServer }

    $abiToGoArch = @{
        'arm64-v8a' = 'arm64'
        'x86_64'    = 'amd64'
    }
    $jniRoot = Join-Path $projectRoot 'android\app\src\main\jniLibs'
    if (Test-Path -LiteralPath $jniRoot) {
        Remove-Item -LiteralPath $jniRoot -Recurse -Force
    }
    foreach ($abi in $ABIs) {
        if (-not $abiToGoArch.ContainsKey($abi)) {
            throw ('不支持的 Android ABI：' + $abi)
        }
        $goArch = $abiToGoArch[$abi]
        $outDir = Join-Path $jniRoot $abi
        New-Item -ItemType Directory -Path $outDir -Force | Out-Null
        $outBin = Join-Path $outDir 'liblgmon.so'
        Write-Host ("正在编译嵌入式 Go 引擎：{0} (linux/{1})..." -f $abi, $goArch)
        & $goExecutable run ./scripts/android/build-go.go -arch $goArch -ldflags $linkerFlags -o $outBin
        if ($LASTEXITCODE -ne 0) {
            throw ('编译 Android 嵌入式 Go 引擎失败：' + $abi)
        }
        $sizeMB = [Math]::Round((Get-Item -LiteralPath $outBin).Length / 1MB, 2)
        Write-Host ("  已生成 {0} ({1} MiB)" -f $outBin, $sizeMB)
    }

    $env:JAVA_HOME = Resolve-JavaHome
    $env:ANDROID_HOME = Resolve-AndroidSdk
    $env:LGMON_VERSION = if ($Version -eq 'dev') { '0.42.0-dev' } else { $Version }

    $gradleProxyArgs = @()
    foreach ($pair in @(@('http', $env:HTTP_PROXY), @('https', $env:HTTPS_PROXY))) {
        $scheme = $pair[0]
        $rawProxy = $pair[1]
        if (-not $rawProxy -and $scheme -eq 'http') { $rawProxy = $env:HTTPS_PROXY }
        if ($rawProxy) {
            try {
                $u = [Uri]$rawProxy
                if ($u.Host -and $u.Port -gt 0) {
                    $gradleProxyArgs += "-D$scheme.proxyHost=$($u.Host)"
                    $gradleProxyArgs += "-D$scheme.proxyPort=$($u.Port)"
                }
            } catch {}
        }
    }

    Push-Location (Join-Path $projectRoot 'android')
    try {
        $gradleTasks = @()
        if (-not $SkipTests) {
            $gradleTasks += ':app:testDebugUnitTest'
        }
        if ($BuildType -eq 'release') {
            $gradleTasks += ':app:assembleRelease'
        }
        else {
            $gradleTasks += ':app:assembleDebug'
        }
        & '.\gradlew.bat' --no-daemon @gradleProxyArgs @gradleTasks
        if ($LASTEXITCODE -ne 0) {
            throw 'Android Gradle 构建失败。'
        }
    }
    finally { Pop-Location }

    $apkDir = Join-Path $projectRoot ("android\app\build\outputs\apk\$BuildType")
    $apkFile = Get-ChildItem -Path $apkDir -Filter '*.apk' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $apkFile) {
        throw ('未找到生成的 APK 文件：' + $apkDir)
    }

    New-Item -ItemType Directory -Path (Join-Path $projectRoot 'dist') -Force | Out-Null
    $destName = if ($BuildType -eq 'release') { "lgmon-android-$Version.apk" } else { "lgmon-android-$Version-debug.apk" }
    $destPath = Join-Path $projectRoot (Join-Path 'dist' $destName)
    Copy-Item -LiteralPath $apkFile.FullName -Destination $destPath -Force
    $sha = (Get-FileHash -LiteralPath $destPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $apkMB = [Math]::Round((Get-Item -LiteralPath $destPath).Length / 1MB, 2)
    Write-Output ("已生成 Android APK：{0} ({1} MiB, SHA256={2})" -f $destPath, $apkMB, $sha)
}
finally {
    $env:CGO_ENABLED = $previousCGO
    $env:GOOS = $previousGOOS
    $env:GOARCH = $previousGOARCH
    $env:JAVA_HOME = $previousJavaHome
    $env:ANDROID_HOME = $previousAndroidHome
    $env:LGMON_VERSION = $previousLgmonVersion
    Pop-Location
}
