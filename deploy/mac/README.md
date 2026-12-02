# macOS 私有 MCP Tunnel

## 配置

1. 将 `mac-cloud-tunnel-config.example.yaml` 复制为 `mac-cloud-tunnel-config.yaml`。
2. 填入 Mac 专用的 Tunnel ID，并将 MCP 命令中的 Node.js 与 `dist/index.js` 路径改为本机绝对路径。
3. 构建项目，确认 MCP 命令使用 Node.js 的 `--import` 预加载 `dist/runtime/tunnel-worker-env.js`，并启用 `--managed-shutdown`。预加载模块清理隧道认证环境变量，但不提供操作系统级权限隔离。

## 可选：以 Root 权限运行 MCP Worker

在 Desktop Commander Manager 的“管理器设置”中启用“以 Root 权限运行 MCP Worker”，然后重新启动对应隧道。只有 MCP Worker 通过 sudo 提权；Manager 和 Tunnel Client 仍以当前登录用户运行。首次需要授权时，macOS 会显示原生隐藏密码对话框；密码只传递给 sudo，不会写入配置、日志或 Keychain。取消对话框会使启动失败。

此模式会以 /var/root 作为 Worker 的主目录，并可能授予其系统范围的文件、进程和配置访问能力。只对可信的 Desktop Commander 项目启用。关闭选项并重新启动隧道后，Manager 会移除 Root Worker 启动包装脚本并恢复普通用户权限。

sudo 授权缓存仍遵循 macOS 当前系统策略；本功能不会修改 sudoers、延长或永久保存管理员密码。需要长期提权策略时，应由设备管理员单独评估和配置，不要通过应用自动修改系统授权策略。

Manager 启动隧道时会读取 macOS 当前系统 HTTP/HTTPS 代理设置，并仅在进程环境尚未显式指定代理时，将代理传递给受管的 Tunnel Client；本机回环地址保持绕过代理。显式设置的 HTTP_PROXY、HTTPS_PROXY 和 NO_PROXY 优先级更高。

## 启动

```zsh
./deploy/mac/start-mac-cloud-tunnel.command
```

首次启动会询问是否将运行密钥保存到当前 macOS 用户的 Keychain。选择保存后，启动脚本通过隐藏输入接收密钥，在验证格式后通过标准输入写入系统 Keychain。后续启动会按 Tunnel ID 自动读取。选择不保存时，密钥只在本次终端进程中使用。

## 凭据管理

```zsh
./deploy/mac/manage-mac-tunnel-credentials.command save
./deploy/mac/manage-mac-tunnel-credentials.command status
./deploy/mac/manage-mac-tunnel-credentials.command delete
```

`save` 会覆盖同一 Tunnel ID 的旧密钥。`delete` 只删除当前配置文件对应的 Keychain 项目。Keychain 服务名为 `com.desktopcommandermcp.tunnel`，账户名为 Tunnel ID。

## 测试

```zsh
./deploy/mac/test-keychain-credentials.sh
./deploy/mac/test-tunnel-launch.sh
```

测试会生成随机测试账户和值，并在结束时删除测试 Keychain 项目。

启动测试采用系统 Keychain、随机测试账户和本地模拟客户端，不连接 OpenAI 云端。只有 Keychain 返回不存在错误时才会提示首次输入；其他读取错误会直接中止。保存和更新均在写入之前验证密钥格式，避免错误输入覆盖已保存的密钥。通过系统 security 交互接口的标准输入写入，密钥不会成为外部进程的命令行参数。写入之后检查读取结果。

## 连接诊断

在项目根目录执行（不需要 API Key，不会启动或停止隧道）：

```sh
node deploy/check-tunnel-health.mjs --list
node deploy/check-tunnel-health.mjs --max-poll-age 120 --expected-server desktop-commander
node deploy/check-tunnel-health.mjs --port 53640 --pid 64058 --max-poll-age 120 --exact-tools --json
```

第三条命令中的端口和 PID 是示例，应以当前进程为准。`--list` 列出 IPv4 回环监听实例及其 MCP 服务名；`--expected-server` 在多实例时选择唯一匹配的已初始化服务。无法唯一确定时，诊断要求明确指定端口和 PID。指定 PID 后会在健康探针前后验证监听端口归属。若官方客户端安装在其他位置，使用 `--client /absolute/path/to/tunnel-client`。`--expected-tools 25` 要求健康接口记录完整的工具清单；若尚未观测到 `tools/list` 响应，此项会失败，应进行实际 MCP 工具发现验证。退出码 0 表示通过（列表模式表示成功枚举），1 表示参数/发现/执行异常，2 表示健康检查失败。该检查不能替代 ChatGPT 插件实际调用验收，不会启动恢复进程。

离线回归（本地 HTTP 测试夹具，不连接云端）：

```sh
node test/test-tunnel-health.mjs "$PWD/../tunnel-client-v0.0.21/tunnel-client"
```

诊断 JSON 包含 `failures`（失败原因列表）以及 `mcp_identity.inventory_complete`（完整工具清单是否已验证）。未初始化、服务身份不符、工具清单不完整、工具数量不符、健康接口不可用和控制面轮询过期分别报告。健康响应限制为 1 MiB，拒绝重定向及非法 JSON。`--list` 仅在工具清单完整时显示工具数量。

## 启动前检查

macOS 启动器使用系统 Ruby 的 YAML 解析器读取实际 control_plane.tunnel_id，拒绝重复键、多文档、别名、无效结构及超大配置。启动时检查 OpenAI 全局控制面地址、环境变量密钥引用、IPv4 回环健康监听、主 MCP 命令和已知的不安全日志/远程界面选项。当前 Mac 已有系统 Ruby 2.6.10；其他版本需要确认可用性。

启动器还检查 Node.js >= 22.12、构建文件及客户端可执行权限。继承的隧道配置覆盖变量会被拒绝，错误只报告变量名。普通代理、CA 和组织 ID 环境变量可以保留。缺少已保存密钥且无交互终端时直接失败。

```zsh
./deploy/mac/start-mac-cloud-tunnel.command /path/to/profile.yaml --validate-only
node test/test-tunnel-launch-preflight.mjs
./deploy/mac/test-tunnel-profile.sh
./deploy/mac/test-tunnel-launch.sh
```

离线检查不读取 Keychain 密钥、不发起云端连接，不能证明密钥有效、完整的客户端配置正确或生产 MCP 身份正确。真实启动仍需官方 doctor 及云端工具验证。

`--exact-tools` 验证 Desktop Commander 0.3.4 的 25 个工具名称完全匹配（与顺序无关），包括缺失、替换和重复项检测。原有 `--expected-tools 25` 仍可单独执行数量检查。精确清单验证不能代替每个工具的行为测试。
