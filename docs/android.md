# lgmon Android 客户端

`lgmon-android-<版本>.apk` 是 lgmon 官方 Android 应用，**内嵌完整纯 Go（`CGO_ENABLED=0`）`lgmon` 引擎与原生 Kotlin 外壳**，在手机上提供与 Windows / Linux 桌面端完全一致的看板、告警、设备趋势、活文档、依赖图与波西米亚体验。

## 两种使用模式（随时一键切换）

1. **本机内置引擎 + 云同步（默认推荐）**
   - 手机本机运行完整 `lgmon` 引擎（自带 SQLite、规则引擎、HTTP/TCP/证书探测、飞书通知与原生 Android 通知）。
   - 在 **设置 → 账号与同步** 登录与你 Windows / Linux 电脑相同的云账号，在 4G/5G/Wi-Fi 任何网络下随时查看所有设备的实时面板、1h/6h/24h/7d CPU/内存/磁盘趋势、30 天批处理任务记录、Markdown 活文档与跨设备依赖图。
   - 直接在手机端通过 **波西米亚** 远程调度在线 Windows / Linux 电脑上的本机 Codex，实时查看推理过程、终端输出与交互审批卡片。
2. **直连局域网 / Tailscale 远程电脑端**
   - 在 **设置 → 通用 → Android 客户端 → 切换主机** 输入任意电脑端地址（如 `100.64.0.10:7444` 或 `http://192.168.1.10:7444`），即可像桌面端一样直连该主机，并支持一键切回本机内置引擎。

## 原生 Android 能力

- **Edge-to-Edge 与深浅色同步**：状态栏、挖孔屏安全区与导航手势栏实时跟随浅色/深色主题与软键盘高度自适应。
- **磨砂底部导航栏**：单手直达「看板 / 告警 / 波西米亚 / 设备 / 设置」，软键盘弹起或全屏对话时自动隐藏让出空间。
- **原生分级告警通知**：支持严重 / 警告 / 提示 / 恢复四个系统通知频道，同告警原地更新防刷屏，点击通知直达 `#/alerts/<id>/diagnostics` 诊断页。
- **后台保活服务**：可在设置中开关前台状态栏常驻服务，实时显示服务健康摘要，防止系统后台回收。
- **应用内更新**：自动核对 GitHub Releases 的 `lgmon-android-<版本>.apk` 与 `SHA256SUMS`，校验通过后一键拉起系统安装器完成覆盖升级。
- **原生文件与剪贴板**：支持系统相册上传头像、通过系统分享面板保存/分享 CSV/JSON/SVG 导出文件，外链自动使用 Chrome Custom Tabs 打开。

## 安装与从源码构建

### 下载安装
从 [GitHub Releases](https://github.com/LFenX/lg-monitor/releases/latest) 下载 **`lgmon-android-<版本>.apk`**（包含 `arm64-v8a` 与 `x86_64`，支持 Android 8.0 及以上），直接安装即可。所有正式版本均使用固定发布密钥签名，支持后续版本在应用内无缝覆盖升级。

### 从源码构建（Windows PowerShell）

需要 Go 1.27、Node 22+、pnpm 11.21.0、JDK 17–23 与 Android SDK（API 36）：

```powershell
# 构建调试版或正式版 APK（输出至 dist\lgmon-android-<版本>.apk）
.\scripts\build-android.ps1 -Version 0.42.0 -BuildType release
```

正式签名可通过环境变量提供 PKCS12 Keystore（切勿提交密钥文件到 Git 仓库）：

```powershell
$env:ANDROID_KEYSTORE_PATH = 'C:\path\to\lgmon-release.p12'
$env:ANDROID_KEYSTORE_PASSWORD = '...'
$env:ANDROID_KEY_ALIAS = 'lgmon'
$env:ANDROID_KEY_PASSWORD = '...'
.\scripts\build-android.ps1 -Version 0.42.0 -BuildType release
```
