# Windows 原生部署（Windows 10/11，x64 / ARM64）

此版本复用 macOS 的 Desktop Commander MCP 核心及资源限制，使用 OpenAI 官方 Secure MCP Tunnel 建立私有连接。无需安装 WSL，也无需使用 Desktop Commander 的订阅远程平台。

## 安装

1. 解压项目源代码到当前用户可写目录（支持中文和空格），安装原生 Node.js 22.12 或更新版本（推荐 Node 22 LTS）及 npm。使用普通用户 PowerShell。
2. 进入解压后的项目根目录，执行：

```powershell
$env:DESKTOP_COMMANDER_DISABLE_TELEMETRY = '1'
npm.cmd ci
npm.cmd run build
```

若 ripgrep 未随 npm 安装成功，可安装官方 ripgrep Windows 对应架构版本并加入 PATH；运行 `rg --version` 验证。

3. 安装 OpenAI 官方 v0.0.21 tunnel-client。脚本识别 Windows 原生架构，使用固定 SHA256 校验，拒绝覆盖既有安装：

```powershell
.\deploy\windows\install-tunnel-client.ps1
```

如已安装，可通过 `-TunnelClient 'C:\path\tunnel-client.exe'` 指定完整路径。ARM64 与 AMD64 客户端应与系统架构匹配。

## 本地验收

```powershell
.\deploy\windows\test-windows.ps1
.\deploy\windows\test-windows.ps1 -TunnelClient '.\deploy\windows\tunnel-client\tunnel-client.exe'
.\deploy\windows\test-windows.ps1 -TunnelClient '.\deploy\windows\tunnel-client\tunnel-client.exe' -TestCredentialStore
```

第二种用法会额外运行官方客户端的 loopback dev proxy 和健康诊断夹具测试。第三种用法同时启用 Windows Credential Manager 的随机临时凭据测试。测试使用临时隔离的用户目录和测试数据，不需要真实密钥，也不连接现有云隧道。报告输出在项目根目录的 `windows-test-results/`、`windows-e2e-results.json` 和（启用隧道测试时）`windows-tunnel-results.json`。

## 云端连接

为每台机器分别创建/授权一个 tunnel，避免 Mac 与 Windows 争抢同一通道。先在 OpenAI Platform 获得对应 tunnel 的运行权限，再启动：

```powershell
.\deploy\windows\start-windows-cloud-tunnel.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID' -ValidateOnly
.\deploy\windows\start-windows-cloud-tunnel.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID'
```

将占位值替换为 Windows 的真实 ID。首次启动时在终端隐藏输入运行密钥，并可选择保存到当前 Windows 用户的 Credential Manager。后续启动会自动读取已保存的密钥。凭据按 Tunnel ID 分开保存，使用 Windows Credential Manager 的 Generic Credential 类型和本机持久化范围。

保存或更新密钥、检查保存状态及删除密钥都可以单独执行。命令不会把密钥放进 PowerShell 参数：

```powershell
.\deploy\windows\manage-windows-tunnel-credentials.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID' -Action Save
.\deploy\windows\manage-windows-tunnel-credentials.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID' -Action Status
.\deploy\windows\manage-windows-tunnel-credentials.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID' -Action Delete
```

`Save` 或 `Update` 会覆盖同一 Tunnel ID 下的旧密钥。`Delete` 只删除该 Tunnel ID 对应的凭据。MCP worker 预加载模块会清除继承的 OpenAI 运行密钥及 CONTROL_PLANE_ 环境变量。这个措施只隔离环境变量；MCP Worker 默认使用当前 Windows 用户权限。若安装 gsudo 并在 Desktop Commander Manager 的“设置”中启用“以管理员权限运行 MCP Worker”，管理器会仅给 Worker 的 Node.js 进程提权，Tunnel Client 和管理器本身仍以当前用户权限运行。提权 Worker 可以访问系统级文件、注册表和进程，风险显著增加；仅对可信项目和可信 ChatGPT 工作区启用，并保留工具调用审批。gsudo 的授权缓存应保持有限时长；不要使用无限期、允许所有进程使用的缓存，也不要关闭 Windows UAC。

安装与缓存配置（保留 Windows UAC，缓存闲置 5 分钟后失效）：

```powershell
winget install --id gerardog.gsudo --exact
gsudo config CacheMode Auto
gsudo config CacheDuration 00:05:00
```



脚本会执行官方 doctor，然后启动 tunnel-client。健康接口只绑定 127.0.0.1。关闭窗口或 Ctrl+C 可停止；不需要公网端口转发或关闭防火墙。云端 ChatGPT 的自定义 MCP 配置选择「隧道」，使用 Windows 对应的 ID，依照组织授权创建独立插件。此处的隧道运行授权应由 OpenAI 侧管理；不要将 API Key 写入插件描述、命令行、仓库或脚本。

若 PowerShell 执行策略阻止脚本，请按组织的执行策略要求运行已审查的脚本。不要关闭系统级安全限制。Node 进程的 stdin EOF 是 Windows 上的正常 worker 清理方式，官方客户端的 worker 停止宽限期为 1 秒，而 MCP worker 的管理式退出上限为 15 秒；外部强制终止可能导致未完成工作。

## 官方参考

- https://github.com/openai/tunnel-client/releases/tag/v0.0.21
- https://developers.openai.com/api/docs/guides/secure-mcp-tunnels

## 凭据管理测试

在 Windows PowerShell 5.1 或 PowerShell 7 中运行以下命令，可使用随机测试值验证 Credential Manager 的保存、读取、更新、删除、跨 PowerShell 进程持久化、不同隧道隔离和非法输入保护。测试结束会清理临时凭据：

```powershell
.\deploy\windows\test-tunnel-credential-store.ps1
```

## 连接诊断

在项目根目录执行（无需 API Key，不修改运行中的服务）：

```powershell
node.exe deploy/check-tunnel-health.mjs --list
node.exe deploy/check-tunnel-health.mjs --max-poll-age 120 --expected-server desktop-commander
node.exe deploy/check-tunnel-health.mjs --port 61892 --pid 20968 --max-poll-age 120 --exact-tools --json
```

上面的端口和 PID 是示例。自动发现使用当前用户的 PowerShell 查询 `tunnel-client` 进程和 IPv4 回环监听端口。`--list` 列出监听实例及 MCP 服务名；`--expected-server` 在多实例中选择唯一匹配的已初始化服务。无法唯一确定时需明确指定端口和 PID。指定 PID 后在探针前后核验端口归属；只指定端口时无法核验归属。非默认客户端路径通过 `--client 'C:\path\tunnel-client.exe'` 传入。`--expected-tools 25` 需要健康接口记录完整工具清单，未观测到 `tools/list` 时应进行实际 MCP 工具发现验证。退出码 0 表示通过（列表模式表示成功枚举），1 表示参数/发现/执行异常，2 表示健康检查失败。健康检查不能替代具体 ChatGPT 插件的实际调用验收。

离线回归：

```powershell
node.exe test/test-tunnel-health.mjs (Resolve-Path '.\deploy\windows\tunnel-client\tunnel-client.exe').Path
```

诊断 JSON 包含 `failures`（失败原因列表）以及 `mcp_identity.inventory_complete`（完整工具清单是否已验证）。未初始化、服务身份不符、工具清单不完整、工具数量不符、健康接口不可用和控制面轮询过期分别报告。健康响应限制为 1 MiB，拒绝重定向及非法 JSON。`--list` 仅在工具清单完整时显示工具数量。

## 启动前检查

启动器在加载凭据前检查可能覆盖隧道 ID、控制面地址、MCP 目标、监听接口或开启不安全日志的环境变量。错误只显示变量名称；普通代理、CA 及组织 ID 可以保留。Windows 综合验收新增共享 Node.js 预检回归。

```powershell
node.exe test/test-tunnel-launch-preflight.mjs
.\deploy\windows\start-windows-cloud-tunnel.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID' -ValidateOnly
.\deploy\windows\start-windows-cloud-tunnel.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID' -NonInteractive
```

-ValidateOnly 只执行离线预检及 worker 环境隔离检查，不验证云端凭据或实际连接。
-NonInteractive 在缺少已保存凭据时直接失败，适用于用户控制的非交互启动场景。

`--exact-tools` 验证 Desktop Commander 0.3.4 的 25 个工具名称完全匹配（与顺序无关），包括缺失、替换和重复项检测。原有 `--expected-tools 25` 仍可单独执行数量检查。精确清单验证不能代替每个工具的行为测试。
