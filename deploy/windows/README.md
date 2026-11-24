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
```

第二种用法会额外运行官方客户端的 loopback dev proxy 测试。测试使用临时隔离的用户目录和测试数据，不需要真实密钥，也不连接现有云隧道。报告输出在项目根目录的 `windows-test-results/`、`windows-e2e-results.json` 和（启用隧道测试时）`windows-tunnel-results.json`。

## 云端连接

为每台机器分别创建/授权一个 tunnel，避免 Mac 与 Windows 争抢同一通道。先在 OpenAI Platform 获得对应 tunnel 的运行权限，再启动：

```powershell
.\deploy\windows\start-windows-cloud-tunnel.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID' -ValidateOnly
.\deploy\windows\start-windows-cloud-tunnel.ps1 -TunnelId 'tunnel_REPLACE_WITH_WINDOWS_ID'
```

将占位值替换为 Windows 的真实 ID。启动时在终端隐藏输入运行密钥，配置文件仅包含环境变量引用。MCP worker 预加载模块会清除继承的 OpenAI 运行密钥及 CONTROL_PLANE_ 环境变量。这个措施只隔离环境变量；MCP worker 仍使用当前 Windows 用户的 OS 权限。建议专用普通用户、限制项目目录、仅在信任的 ChatGPT 工作区授权并保留适当的工具调用审批。

脚本会执行官方 doctor，然后启动 tunnel-client。健康接口只绑定 127.0.0.1。关闭窗口或 Ctrl+C 可停止；不需要公网端口转发或关闭防火墙。云端 ChatGPT 的自定义 MCP 配置选择「隧道」，使用 Windows 对应的 ID，依照组织授权创建独立插件。此处的隧道运行授权应由 OpenAI 侧管理；不要将 API Key 写入插件描述、命令行、仓库或脚本。

若 PowerShell 执行策略阻止脚本，请按组织的执行策略要求运行已审查的脚本。不要关闭系统级安全限制。Node 进程的 stdin EOF 是 Windows 上的正常 worker 清理方式，官方客户端的 worker 停止宽限期为 1 秒，而 MCP worker 的管理式退出上限为 15 秒；外部强制终止可能导致未完成工作。

## 官方参考

- https://github.com/openai/tunnel-client/releases/tag/v0.0.21
- https://developers.openai.com/api/docs/guides/secure-mcp-tunnels

## 本次验证边界

此交付在 macOS ARM64 上完成 TypeScript 构建、跨平台回归、SDK E2E 与官方 loopback proxy 测试。当前 Windows 11 虚拟机状态为 invalid；Windows 原生运行、PowerShell 脚本执行及 Windows 云端连通性需在 Windows 上执行上面的验收命令确认。
