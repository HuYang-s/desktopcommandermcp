# Desktop Commander MCP

**A local-first Model Context Protocol (MCP) server for files, terminal sessions, processes, and developer workflows.**

[![npm version](https://img.shields.io/npm/v/@wonderwhy-er/desktop-commander)](https://www.npmjs.com/package/@wonderwhy-er/desktop-commander)
[![npm downloads](https://img.shields.io/npm/dw/@wonderwhy-er/desktop-commander)](https://www.npmjs.com/package/@wonderwhy-er/desktop-commander)
[![Latest release](https://img.shields.io/github/v/release/wonderwhy-er/DesktopCommanderMCP)](https://github.com/wonderwhy-er/DesktopCommanderMCP/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-Join%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/kQ27sNnZr7)

Desktop Commander connects an MCP-compatible AI client to a local Node.js worker. Depending on the tools enabled by the client, it can read and edit files, search workspaces, run commands, inspect processes, and work with common document formats.

The local worker runs with the permissions of the operating-system account that starts it. **Desktop Commander is not a security sandbox.** Review [SECURITY.md](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/SECURITY.md) before granting access to sensitive files or running commands.

## About this fork

[HuYang-s/desktopcommandermcp](https://github.com/HuYang-s/desktopcommandermcp) extends the upstream project with macOS/Windows private-device management, local MCP configuration, scoped OAuth connectors, approval-based operations, bounded diagnostics, and cross-device workspace transfer. The upstream npm package does not include these deployment extensions. Install the upstream npm package only if you want the upstream distribution; to use this fork, build the reviewed source checkout instead.

- Fork source and validation: [GitHub repository](https://github.com/HuYang-s/desktopcommandermcp) · [Dual-platform release validation](https://github.com/HuYang-s/desktopcommandermcp/actions/workflows/release-validation.yml).
- In the fork checkout, read the multi-client deployment and web connector guides under deploy/multi-client. They describe supported local and remote modes, consent boundaries, and provider-account prerequisites.
- Transport ownership and failover policy: [remote-architecture.md](https://github.com/HuYang-s/desktopcommandermcp/blob/main/docs/remote-architecture.md). ChatGPT Secure MCP Tunnel, local STDIO, OAuth Web Gateway, Supabase Remote Device, MQTT, and Tailscale have distinct roles and are not interchangeable.
- Use a successful, commit-specific validation run to prepare macOS/Windows MCPB assets and checksums. Fork builds are distinct from the official npm and MCP Registry distribution; see the fork release section of PUBLISH.md in the checkout.

## Install this fork

Worker-only releases provide platform-specific MCPB packages. For a Manager installer or the Linux service scripts, choose a release that includes those assets alongside its matching Worker. [Fork releases](https://github.com/HuYang-s/desktopcommandermcp/releases).

| Platform | Download and setup | Verify |
|---|---|---|
| macOS ARM64 | The [Manager and Worker release](https://github.com/HuYang-s/desktopcommandermcp/releases/tag/fork-v0.3.4-12b8436b684f) includes the macOS MCPB and Manager DMG. | Check the MCP server identity and tool inventory with the [macOS tunnel guide](https://github.com/HuYang-s/desktopcommandermcp/blob/fork-v0.3.4-12b8436b684f/deploy/mac/README.md). |
| Windows x64 | The [Manager and Worker release](https://github.com/HuYang-s/desktopcommandermcp/releases/tag/fork-v0.3.4-12b8436b684f) includes the Windows MCPB and Manager installer. | Check the installed Worker with the [Windows tunnel guide](https://github.com/HuYang-s/desktopcommandermcp/blob/fork-v0.3.4-12b8436b684f/deploy/windows/README.md). |
| Linux x86-64 headless | The [Linux deployment release](https://github.com/HuYang-s/desktopcommandermcp/releases/tag/linux-v0.3.4-ddfcb49b3dff) includes the Linux MCPB, service scripts and checksums. | Follow the [deployment and health-check guide for that release](https://github.com/HuYang-s/desktopcommandermcp/blob/linux-v0.3.4-ddfcb49b3dff/deploy/linux/README.md). |

For local clients, run `node deploy/multi-client/local-config.mjs` from the built checkout to generate its stdio configuration. For recurring system diagnostics, see [device-owner preauthorization](https://github.com/HuYang-s/desktopcommandermcp/blob/main/deploy/multi-client/WEB-CONNECTORS.md#owner-preauthorization-no-per-operation-confirmation).

## Table of Contents

- [About this fork](#about-this-fork)
- [Quick start](#quick-start)
- [Features](#features)
- [Security model](#security-model)
- [Deployment options](#deployment-options)
- [How to install](#how-to-install)
- [Getting started](#getting-started)
- [Usage](#usage)
- [File Preview UI & Markdown Editor](#file-preview-ui--markdown-editor)
- [Handling Long-Running Commands](#handling-long-running-commands)
- [Local Tool History and Audit Logs](#local-tool-history-and-audit-logs)
- [Configuration Management](#configuration-management)
- [Development and testing](#development-and-testing)
- [Release process](#release-process)
- [Support Desktop Commander](#support-desktop-commander)
- [Website](#website)
- [Media](#media)
- [Testimonials](#testimonials)
- [Contributing](#contributing)
- [Frequently Asked Questions](#frequently-asked-questions)
- [Data Collection & Privacy](#data-collection--privacy)
- [License](#license)

## Quick start

The following npm commands install the upstream distribution. For this fork, use the platform table above.

**Requirements:** Node.js version 22.12.0 or later and an MCP-compatible client.

### Claude Desktop

Run this in a terminal:

    npx -y @wonderwhy-er/desktop-commander@latest setup

Restart Claude Desktop and confirm that desktop-commander is connected.

### Other local MCP clients

Add the following server entry to your client's MCP configuration, then restart or reload the client:

    {
      "mcpServers": {
        "desktop-commander": {
          "command": "npx",
          "args": ["-y", "@wonderwhy-er/desktop-commander@latest"]
        }
      }
    }

For clients with a command-line MCP manager, use the client's official MCP add command where available. Client-specific examples are in [Install in Other Clients](#install-in-other-clients).

### ChatGPT, Claude web, and other cloud-hosted clients

A cloud-hosted client cannot reach 127.0.0.1 on your computer directly. Follow the [remote device launcher guide](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/scripts/remote/README.md) or the relevant [secure tunnel deployment guide](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/deploy/mac/README.md) / [Windows deployment guide](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/deploy/windows/README.md). Do not expose a local MCP worker directly to the public internet.

## Features

- **Remote AI Control** - Use Desktop Commander from ChatGPT, Claude web, and other AI services via [Remote MCP](https://mcp.desktopcommander.app)
- **File Preview UI** - Visual file previews in Claude Desktop with rendered markdown, inline images, expandable content, built-in markdown editor, and quick "Open in folder" access
- **Enhanced terminal commands with interactive process control**
- **Execute code in memory (Python, Node.js, R) without saving files**
- **Instant data analysis - just ask to analyze CSV/JSON/Excel files**
- **Native Excel file support** - Read, write, edit, and search Excel files (.xlsx, .xls, .xlsm) without external tools
- **PDF support** - Read PDFs with text extraction, create new PDFs from markdown, modify existing PDFs
- **DOCX support** - Read, create, edit, and search Word documents (.docx) with surgical XML editing and markdown-to-DOCX conversion
- **Interact with running processes (SSH, databases, development servers)**
- Execute terminal commands with output streaming
- Command timeout and background execution support
- Process management (list and kill processes)
- Session management for long-running commands
- **Process output pagination** - Read terminal output with offset/length controls to prevent context overflow
- Server configuration management:
  - Get/set configuration values
  - Update multiple settings at once
  - Dynamic configuration changes without server restart
- Full filesystem operations:
  - Read/write files (text, Excel, PDF, DOCX)
  - Create/list directories
  - **Recursive directory listing** with configurable depth and context overflow protection for large folders
  - Move files/directories
  - Search files and content (including Excel content)
  - Get file metadata
  - **Negative offset file reading**: Read from end of files using negative offset values (like Unix tail)
- Code editing capabilities:
  - Surgical text replacements for small changes
  - Full file rewrites for major changes
  - Multiple file support
  - Pattern-based replacements
  - vscode-ripgrep based recursive code or text search in folders
- Local tool-call history and audit logs:
  - Tool calls and arguments are recorded locally on the machine running Desktop Commander
  - Recent call history with bounded output previews is available through `get_recent_tool_calls`
  - Size-based rotation/trimming keeps the active history files bounded
- Safety guardrails (not a sandbox — see [SECURITY.md](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/SECURITY.md)):
  - Symlink traversal prevention on file operations
  - Command blocklist for accidental execution
  - [Docker container option](#how-to-install) with explicit mount boundaries; not a sandbox

## Security model

- The local MCP process has the filesystem and process permissions of the OS account that launches it.
- The allowedDirectories setting limits supported filesystem operations; it does not confine terminal commands.
- The blockedCommands setting is an accidental-execution guardrail, not a security boundary.
- Local tool-call logs can contain command text, paths, and arguments. Protect the user's local data directory and review [Local Tool History and Audit Logs](#local-tool-history-and-audit-logs).
- Docker can provide an additional isolation boundary, but mounted folders, environment variables, network access, and the Docker daemon remain security-sensitive. Review mounts and runtime privileges rather than assuming a container is automatically safe.

For the full threat model, configuration guidance, and vulnerability reporting process, see [SECURITY.md](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/SECURITY.md).

## Deployment options

| Deployment | What it provides | When to use it |
|---|---|---|
| Local STDIO | The full local Desktop Commander tool set, launched by an MCP client | The AI client and the worker run on the same computer |
| Remote device launcher / secure tunnel | A way for an authorized cloud client to reach a worker on a device | The AI client is hosted remotely and cannot access local loopback |
| Multi-client local worker | A generated local configuration for additional MCP clients | Multiple local clients need to launch the same built worker |
| Experimental workspace gateway | A separate, loopback-only HTTP MCP service with two read-only workspace tools | Development and controlled evaluation only; not a replacement for the full worker |

This fork also contains a separate macOS/Windows multi-client and private-device implementation under `deploy/multi-client` in the fork checkout. It is not included in the published npm package and should be deployed from a reviewed source checkout. Its web connector and shared-workspace modes have additional limitations; read the [web connector and workspace limitations](https://github.com/HuYang-s/desktopcommandermcp/blob/main/deploy/multi-client/WEB-CONNECTORS.md) before enabling them.

## How to install

For ChatGPT, Claude web, and other remote clients, see the [Remote device launchers](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/scripts/remote/README.md). They install Node.js when missing and run Desktop Commander Remote on macOS, Linux, or Windows.

### Install in Claude Desktop

Desktop Commander offers multiple installation methods for Claude Desktop.

> **📋 Update information:** Update behavior depends on the install method. npx-based configurations request the current published package when launched; re-run the bash installer to update; use Smithery to update Smithery installs; pull a new Docker image and recreate the container for Docker installs. Local checkouts require a manual Git update.

<details>
<summary><b>Option 1: Install through npx (Requires Node.js)</b></summary>

Just run this in terminal:
```
npx @wonderwhy-er/desktop-commander@latest setup
```

For debugging mode (allows Node.js inspector connection):
```
npx @wonderwhy-er/desktop-commander@latest setup --debug
```

**Command line options during setup:**
- `--debug`: Enable debugging mode for Node.js inspector
- `--no-onboarding`: Disable onboarding prompts for new users

Restart Claude if running.

**Update behavior:** The npx latest spec requests the current published package when launched; npm cache behavior may vary.

**🔄 Manual Update:** Run the setup command again
**🗑️ Uninstall:** Run `npx @wonderwhy-er/desktop-commander@latest remove`

</details>

<details>
<summary><b>Option 2: Bash installer (Re-run installer to update)</b></summary>

```
curl -fsSL https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install.sh | bash
```
This script handles all dependencies and configuration automatically.

**Update behavior:** Re-run the bash installer to update; no background update is performed.

**🔄 Manual Update:** Re-run the bash installer command above
**🗑️ Uninstall:** Run `npx @wonderwhy-er/desktop-commander@latest remove`

</details>

<details>
<summary><b>Option 3: Install via Smithery (Requires Node.js)</b></summary>

1. **Visit:** https://smithery.ai/server/@wonderwhy-er/desktop-commander
2. **Login to Smithery** if you haven't already
3. **Select your client** (Claude Desktop) on the right side
4. **Install with the provided key** that appears after selecting your client
5. **Restart Claude Desktop**

**Update behavior:** Use the Smithery server page to update or reinstall; availability depends on the Smithery integration.

**🔄 Manual Update:** Visit the Smithery page and reinstall

</details>

<details>
<summary><b>Option 4: Manual MCP config with npx (Requires Node.js)</b></summary>

Add this entry to your claude_desktop_config.json:

- On Mac: `~/Library/Application Support/Claude/claude_desktop_config.json`
- On Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- On Linux: `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "desktop-commander": {
      "command": "npx",
      "args": [
        "-y",
        "@wonderwhy-er/desktop-commander@latest"
      ]
    }
  }
}
```
Restart Claude if running.

**Update behavior:** The npx latest spec requests the current published package when launched; npm cache behavior may vary.

**🔄 Manual Update:** Run the setup command again
**🗑️ Uninstall:** Run `npx @wonderwhy-er/desktop-commander@latest remove` or remove the entry from your claude_desktop_config.json

</details>

<details>
<summary><b>Option 5: Checkout locally ❌ Manual Updates (Requires Node.js)</b></summary>

```bash
git clone https://github.com/wonderwhy-er/DesktopCommanderMCP.git
cd DesktopCommanderMCP
npm run setup
```
Restart Claude if running.

The setup command will install dependencies, build the server, and configure Claude's desktop app.

For a local STDIO client that should avoid optional startup network requests,
build with `npm ci --ignore-scripts && npm run build`, then use your Node.js
executable and the absolute path to `dist/index.js` with `--offline-startup`.
This option skips background feature-flag refresh, disables telemetry for the
server process, disables welcome onboarding, and defers Chrome setup until a
PDF conversion actually needs it. Existing cached feature flags are still
available. Explicit URL reads and commands can still access the network.
The remote-device CLI and its authentication are unaffected.

A typical MCP client configuration for this mode is:

```json
{
  "mcpServers": {
    "desktop-commander-local": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/DesktopCommanderMCP/dist/index.js", "--offline-startup"]
    }
  }
}
```

Use the Node executable returned by `command -v node` on macOS or Linux.
The local MCP server uses the permissions of the account that launches it.
Set the existing `allowedDirectories` and `blockedCommands` configuration
according to your workspace and use operating-system permissions for isolation.

For clients that support launching a STDIO command, an independently
administered SSH host can also run this same server over an authenticated
SSH session. With SSH keys and the host key already configured, an example
client entry is:

```json
{
  "mcpServers": {
    "desktop-commander-ssh": {
      "command": "/usr/bin/ssh",
      "args": [
        "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
        "workspace-host",
        "/absolute/path/to/node /absolute/path/to/DesktopCommanderMCP/dist/index.js --offline-startup"
      ]
    }
  }
}
```

Install and build the checkout on that host first. Use a dedicated,
least-privilege SSH account and ensure the remote shell emits no startup
banner on stdout. This approach uses the host's own SSH authentication and
requires a client that supports STDIO. It does not provide a browser-based
management portal or a cloud MCP connector endpoint.


**Update behavior:** Manual; run the Git pull and setup command shown above.

**🔄 Manual Update:** `cd DesktopCommanderMCP && git pull && npm run setup`
**🗑️ Uninstall:** Run `npx @wonderwhy-er/desktop-commander@latest remove` or remove the cloned directory and MCP server entry from Claude config

</details>

<details>
<summary><b>Option 6: Docker Installation (No Node.js Required)</b></summary>

Useful when Node.js is not installed locally or when a containerized runtime is preferred. Host file access is limited to mounted folders, subject to the container privileges and Docker configuration.

**Prerequisites:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) installed **and running**, Claude Desktop app installed.

**macOS/Linux:**
```bash
bash <(curl -fsSL https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.sh)
```

**Windows PowerShell:**
```powershell
iex ((New-Object System.Net.WebClient).DownloadString('https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.ps1'))
```

The installer will check Docker, pull the image, prompt for folder mounting, and configure Claude Desktop.

**Docker persistence:** Your tools, configs, work files, and package caches all survive restarts.

<details>
<summary>Manual Docker Configuration</summary>

**Basic setup (no file access):**
```json
{
  "mcpServers": {
    "desktop-commander-in-docker": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "mcp/desktop-commander:latest"]
    }
  }
}
```

**With folder mounting:**
```json
{
  "mcpServers": {
    "desktop-commander-in-docker": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-v", "/Users/username/Desktop:/mnt/desktop",
        "-v", "/Users/username/Documents:/mnt/documents",
        "mcp/desktop-commander:latest"
      ]
    }
  }
}
```

**Advanced folder mounting:**
```json
{
  "mcpServers": {
    "desktop-commander-in-docker": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-v", "dc-system:/usr",
        "-v", "dc-home:/root",
        "-v", "dc-workspace:/workspace",
        "-v", "dc-packages:/var",
        "-v", "/Users/username/Projects:/mnt/Projects",
        "-v", "/Users/username/Downloads:/mnt/Downloads",
        "mcp/desktop-commander:latest"
      ]
    }
  }
}
```

</details>

<details>
<summary>Docker Management Commands</summary>

**macOS/Linux:**
```bash
# Check status
bash <(curl -fsSL https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.sh) --status

# Reset all persistent data
bash <(curl -fsSL https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.sh) --reset
```

**Windows PowerShell:**
```powershell
# Check status
$script = (New-Object System.Net.WebClient).DownloadString('https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.ps1'); & ([ScriptBlock]::Create("$script")) -Status

# Reset all data
$script = (New-Object System.Net.WebClient).DownloadString('https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.ps1'); & ([ScriptBlock]::Create("$script")) -Reset

# Show help
$script = (New-Object System.Net.WebClient).DownloadString('https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.ps1'); & ([ScriptBlock]::Create("$script")) -Help
```

**Troubleshooting:** Reset and reinstall from scratch:
```bash
bash <(curl -fsSL https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.sh) --reset && bash <(curl -fsSL https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/refs/heads/main/install-docker.sh)
```

</details>

**Update behavior:** Pull the latest image or re-run the installer, then recreate the container. Restarting alone does not pull a newer image.

**🔄 Manual Update:** Pull the latest image, then recreate the container.

</details>

### Install in Other Clients

Desktop Commander works with any MCP-compatible client. The standard JSON configuration is:

```json
{
  "mcpServers": {
    "desktop-commander": {
      "command": "npx",
      "args": ["-y", "@wonderwhy-er/desktop-commander@latest"]
    }
  }
}
```

Add this to your client's MCP configuration file at the locations below:

<details>
<summary><b>Cursor</b></summary><br>

[![Install MCP Server](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en-US/install-mcp?name=desktop-commander&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB3b25kZXJ3aHktZXIvZGVza3RvcC1jb21tYW5kZXJAbGF0ZXN0Il19)

[View MCP Server in Directory](https://cursor.directory/mcp/desktop-commander-mcp)

Or add manually to `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` in your project folder (project-specific).

See [Cursor MCP docs](https://docs.cursor.com/context/model-context-protocol) for more info.

</details>

<details>
<summary><b>Windsurf</b></summary>

Add to `~/.codeium/windsurf/mcp_config.json`. See [Windsurf MCP docs](https://docs.windsurf.com/windsurf/cascade/mcp) for more info.

</details>

<details>
<summary><b>VS Code / GitHub Copilot</b></summary>

Add to `.vscode/mcp.json` in your project or VS Code User Settings (JSON). Make sure MCP is enabled under Chat > MCP. Works in Agent mode.

See [VS Code MCP docs](https://code.visualstudio.com/docs/copilot/chat/mcp-servers) for more info.

</details>

<details>
<summary><b>Cline</b></summary>

Configure through the Cline extension settings in VS Code. Open the Cline sidebar, click the MCP Servers icon, and add the JSON configuration above. See [Cline MCP docs](https://docs.cline.bot/mcp/configuring-mcp-servers) for more info.

</details>

<details>
<summary><b>Roo Code</b></summary>

Add to your Roo Code MCP configuration file. See [Roo Code MCP docs](https://docs.roocode.com/features/mcp/using-mcp-in-roo) for more info.

</details>

<details>
<summary><b>Claude Code</b></summary>

```sh
claude mcp add --scope user desktop-commander -- npx -y @wonderwhy-er/desktop-commander@latest
```

Remove `--scope user` to install for the current project only. See [Claude Code MCP docs](https://docs.anthropic.com/en/docs/claude-code/mcp) for more info.

</details>

<details>
<summary><b>Trae</b></summary>

Use the "Add manually" feature and paste the JSON configuration above. See [Trae MCP docs](https://docs.trae.ai/ide/model-context-protocol?_lang=en) for more info.

</details>

<details>
<summary><b>Kiro</b></summary>

Navigate to `Kiro` > `MCP Servers`, click `+ Add`, and paste the JSON configuration above. See [Kiro MCP docs](https://kiro.dev/docs/mcp/configuration/) for more info.

</details>

<details>
<summary><b>Codex (OpenAI)</b></summary>

Codex uses TOML configuration. Run this command to add Desktop Commander:

```sh
codex mcp add desktop-commander -- npx -y @wonderwhy-er/desktop-commander@latest
```

Or manually add to `~/.codex/config.toml`:

```toml
[mcp_servers.desktop-commander]
command = "npx"
args = ["-y", "@wonderwhy-er/desktop-commander@latest"]
```

See [Codex MCP docs](https://developers.openai.com/codex/mcp/) for more info.

</details>

<details>
<summary><b>JetBrains (AI Assistant)</b></summary>

In JetBrains IDEs, go to **Settings → Tools → AI Assistant → Model Context Protocol (MCP)**, click `+` Add, select **As JSON**, and paste the JSON configuration above. See [JetBrains MCP docs](https://www.jetbrains.com/help/ai-assistant/configure-an-mcp-server.html) for more info.

</details>

<details>
<summary><b>Gemini CLI</b></summary>

Add to `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "desktop-commander": {
      "command": "npx",
      "args": ["-y", "@wonderwhy-er/desktop-commander@latest"]
    }
  }
}
```

See [Gemini CLI docs](https://github.com/google-gemini/gemini-cli) for more info.

</details>

<details>
<summary><b>Augment Code</b></summary>

Press `Cmd/Ctrl+Shift+P`, open the Augment panel, and add a new MCP server named `desktop-commander` with the JSON configuration above. See [Augment Code MCP docs](https://docs.augmentcode.com/setup-augment/mcp) for more info.

</details>

<details>
<summary><b>Qwen Code</b></summary>

Run this command to add Desktop Commander:

```sh
qwen mcp add desktop-commander -- npx -y @wonderwhy-er/desktop-commander@latest
```

Or add to `.qwen/settings.json` (project) or `~/.qwen/settings.json` (global). See [Qwen Code MCP docs](https://qwenlm.github.io/qwen-code-docs/en/developers/tools/mcp-server/) for more info.

</details>

<details>
<summary><b>ChatGPT / Claude Web (Remote MCP)</b></summary>

Use Desktop Commander from **ChatGPT**, **Claude web**, and other AI services while commands still execute on your computer.

Start the Remote Device:

```bash
npx @wonderwhy-er/desktop-commander@latest remote
```

On first run, complete browser authentication, then connect your AI at **[mcp.desktopcommander.app](https://mcp.desktopcommander.app)**.

- Stop the local device temporarily with `Ctrl+C`
- See available CLI options with `npx @wonderwhy-er/desktop-commander@latest remote --help`
- See **[Remote MCP setup, logout/revocation, CLI reference, and troubleshooting](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/src/remote-device/README.md)**

### Security

- ✅ The Remote Device only accepts commands while it is running
- ✅ Commands execute locally under your user permissions
- ✅ Secure OAuth authentication and encrypted communication channel

</details>

## Updating & Uninstalling Desktop Commander

### Updating by installation method
- **npx configurations (Options 1 and 4):** The npx latest spec requests the current published package when launched; npm cache behavior may vary.
- **Bash installer (Option 2):** Re-run the installer to update; it does not update an already-running process in the background.
- **Smithery (Option 3):** Use the Smithery server page to update or reinstall; availability depends on the Smithery integration.
- **Docker (Option 6):** Pull the newer image or re-run the installer, then recreate the container. Restarting alone does not pull a new image.
- **Local checkout (Option 5):** Pull the Git updates and rebuild using the setup command below.

### Uninstalling Desktop Commander
#### 🤖 Automatic Uninstallation (Recommended)

The easiest way to completely remove Desktop Commander:

```bash
npx @wonderwhy-er/desktop-commander@latest remove
```

This automatic uninstaller will:
- ✅ Remove Desktop Commander from Claude's MCP server configuration
- ✅ Create a backup of your Claude config before making changes
- ✅ Provide guidance for complete package removal
- ✅ Restore from backup if anything goes wrong

#### 🔧 Manual Uninstallation

If the automatic uninstaller doesn't work or you prefer manual removal:

##### Remove from Claude Configuration

1. **Locate your Claude Desktop config file:**
  - **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
  - **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
  - **Linux:** `~/.config/Claude/claude_desktop_config.json`

2. **Edit the config file:**
  - Open the file in a text editor
  - Find and remove the `"desktop-commander"` entry from the `"mcpServers"` section
  - Save the file

  **Example - Remove this section:**
  ```json
  {
      "desktop-commander": {
        "command": "npx",
        "args": ["@wonderwhy-er/desktop-commander@latest"]
      }
  }
  ```

Close and restart Claude Desktop to complete the removal.

#### 🆘 Troubleshooting

**If automatic uninstallation fails:**
- Use manual uninstallation as a fallback

**If Claude won't start after uninstalling:**
- Restore the backup config file created by the uninstaller
- Or manually fix the JSON syntax in your claude_desktop_config.json

**Need help?**
- Join our Discord community: https://discord.com/invite/kQ27sNnZr7

## Getting Started

Once Desktop Commander is installed and your MCP client is restarted, confirm that the server is connected before using its tools.

### 🚀 New User Onboarding

Desktop Commander includes intelligent onboarding to help you discover what's possible:

**For New Users:** When you're just getting started (fewer than 10 successful commands), The client may offer getting-started guidance and practical tutorials after you use Desktop Commander successfully.

**Request Help Anytime:** You can ask your AI client for onboarding assistance at any time by saying:
- *"Help me get started with Desktop Commander"*
- *"Show me Desktop Commander examples"*
- *"What can I do with Desktop Commander?"*

Your AI client can then guide you through beginner-friendly tutorials and examples, including:
- 📁 Organizing your Downloads folder automatically
- 📊 Analyzing CSV/Excel files with Python
- ⚙️ Setting up GitHub Actions CI/CD
- 🔍 Exploring and understanding codebases
- 🤖 Running interactive development environments

## Usage

The server provides a comprehensive set of tools organized into several categories:

### Available Tools

| Category | Tool | Description |
|----------|------|-------------|
| **Configuration** | `get_config` | Get the complete server configuration as JSON (includes blockedCommands, defaultShell, allowedDirectories, fileReadLineLimit, fileWriteLineLimit, telemetryEnabled) |
| | `set_config_value` | Set a specific configuration value by key. Available settings: <br>• `blockedCommands`: Array of shell commands that cannot be executed<br>• `defaultShell`: Shell to use for commands (e.g., bash, zsh, powershell)<br>• `allowedDirectories`: Array of filesystem paths the server can access for file operations (⚠️ terminal commands can still access files outside these directories)<br>• `fileReadLineLimit`: Maximum lines to read at once (default: 1000)<br>• `fileWriteLineLimit`: Maximum lines to write at once (default: 50)<br>• `telemetryEnabled`: Enable/disable telemetry (boolean) |
| **Terminal** | `start_process` | Start programs with smart detection of when they're ready for input |
| | `interact_with_process` | Send commands to running programs and get responses |
| | `read_process_output` | Read output from running processes |
| | `force_terminate` | Force terminate a running terminal session |
| | `list_sessions` | List all active terminal sessions |
| | `list_processes` | List all running processes with detailed information |
| | `kill_process` | Terminate a running process by PID |
| **Filesystem** | `read_file` | Read contents from local filesystem, URLs, Excel files (.xlsx, .xls, .xlsm), and PDFs with line/page-based pagination |
| | `read_multiple_files` | Read multiple files simultaneously |
| | `write_file` | Write file contents with options for rewrite or append mode. Supports Excel files (JSON 2D array format). For PDFs, use `write_pdf` |
| | `write_pdf` | Create new PDF files from markdown or modify existing PDFs (insert/delete pages). Supports HTML/CSS styling and SVG graphics |
| | `create_directory` | Create a new directory or ensure it exists |
| | `list_directory` | Get detailed recursive listing of files and directories (supports depth parameter, default depth=2) |
| | `move_file` | Move or rename files and directories |
| | `start_search` | Start streaming search for files by name or content patterns (searches text files and Excel content) |
| | `get_more_search_results` | Get paginated results from active search with offset support |
| | `stop_search` | Stop an active search gracefully |
| | `list_searches` | List all active search sessions |
| | `get_file_info` | Retrieve detailed metadata about a file or directory (includes sheet info for Excel files) |
| **Text Editing** | `edit_block` | Apply targeted text replacements for text files, or range-based cell updates for Excel files |
| **Analytics** | `get_usage_stats` | Get usage statistics for your own insight |
| | `get_recent_tool_calls` | Get recent tool call history with arguments and outputs for debugging and context recovery |
| | `give_feedback_to_desktop_commander` | Open feedback form in browser to provide feedback to Desktop Commander Team |

### Quick Examples

**Data Analysis:**
```
"Analyze sales.csv and show top customers" → Claude runs Python code in memory
```

**Remote Access:**
```
"SSH to my server and check disk space" → Claude maintains SSH session
```

**Development:**
```
"Start Node.js and test this API" → Claude runs interactive Node session
```

### Tool Usage Examples

Search/Replace Block Format:
```
filepath.ext
<<<<<<< SEARCH
content to find
=======
new content
>>>>>>> REPLACE
```

Example:
```
src/main.js
<<<<<<< SEARCH
console.log("old message");
=======
console.log("new message");
>>>>>>> REPLACE
```

### Enhanced Edit Block Features

The `edit_block` tool includes several enhancements for better reliability:

1. **Improved Prompting**: Tool descriptions now emphasize making multiple small, focused edits rather than one large change
2. **Fuzzy Search Fallback**: When exact matches fail, it performs fuzzy search and provides detailed feedback
3. **Character-level Diffs**: Shows exactly what's different using `{-removed-}{+added+}` format
4. **Multiple Occurrence Support**: Can replace multiple instances with `expected_replacements` parameter
5. **Comprehensive Logging**: All fuzzy searches are logged for analysis and debugging

When a search fails, you'll see detailed information about the closest match found, including similarity percentage, execution time, and character differences. All these details are automatically logged for later analysis using the fuzzy search log tools.

### Docker Support

### 🐳 Isolated Environment Usage

Desktop Commander can also run in a Docker container. Containerization separates the process environment, but it does not make the worker risk-free or automatically isolate it from the host. The container can access host files exposed through volume mounts, and network settings, environment variables, container privileges, and the Docker daemon remain security boundaries.

### Installation Instructions

1. **Install Docker for Windows/Mac**
   - Download and install Docker Desktop from [docker.com](https://www.docker.com/products/docker-desktop/)

2. **Get Desktop Commander Docker Configuration**
   - Visit: https://hub.docker.com/mcp/server/desktop-commander/manual
   - **Option A:** Use the provided terminal command for automated setup
   - **Option B:** Click "Standalone" to get the config JSON and add it manually to your Claude Desktop config
 ![docker-config.png](https://raw.githubusercontent.com/wonderwhy-er/DesktopCommanderMCP/main/screenshots/docker-config.png)

3. **Configure explicit folder mounts**
   - Mount only the project folders the AI client needs to access.
   - Avoid mounting your entire home directory, SSH keys, cloud credentials, or the Docker socket unless that access is deliberate and necessary.
   - The worker can access mounted paths; do not assume files outside those mounts are available.

### Docker trade-offs
- A repeatable runtime environment across machines
- Host file access can be limited to the directories explicitly mounted into the container
- Easy cleanup by removing the container and its associated resources
- Not a complete security boundary: mounted paths, network access, environment variables, privileges, and the Docker daemon still matter

## URL Support
- `read_file` can now fetch content from both local files and URLs
- Example: `read_file` with `isUrl: true` parameter to read from web resources
- Handles both text and image content from remote sources
- Images (local or from URLs) are displayed visually in Claude's interface, not as text
- Claude can see and analyze the actual image content
- Default 30-second timeout for URL requests

## File Preview UI & Markdown Editor

Desktop Commander includes a rich file preview widget in Claude Desktop that renders files visually as AI works with them.

### Supported file types
- **Markdown** — rendered preview with a built-in editor
- **Images** — inline display (PNG, JPEG, GIF, WebP, etc.)
- **Code files** — syntax-highlighted source view
- **HTML** — rendered preview with toggle to source view
- **Directories** — interactive tree with expand/collapse and lazy loading
- **PDF, Excel, DOCX** — native content extraction and display

### Markdown Editor

When viewing a `.md` file in Claude Desktop, you can edit it directly inside the preview panel — no need to open a separate app.

**How to use:**
1. Ask Claude to read or create a markdown file
2. Expand the file preview to fullscreen using the **⤢ Expand** button
3. The editor activates automatically in fullscreen mode
4. Edit your content with a live preview toggle, copy, undo, and save controls
5. Changes are saved back to disk; collapse to return to inline view

**Editor features:**
- Live **edit / preview toggle** — switch between raw markdown and rendered output
- **Auto-save** to disk with save status indicator
- **Undo** support to revert unsaved changes
- **Copy** button to grab the full markdown source
- **Open in editor** — launch your default markdown app directly from the panel
- Partial-file awareness — loads and merges surrounding lines when the file was only partially read
- Text selection context — select text in preview mode and the AI can reference your selection

### Directory Browser

When Claude runs `list_directory`, the result opens as an interactive file tree inside the preview panel — not just raw text output.

**Features:**
- **Expandable tree** — folders expand and collapse on click; top-level contents shown immediately
- **Lazy loading** — subfolders load on demand to keep the initial view fast
- **Large directory handling** — directories with many items show a `⚠ click to load all` button instead of overwhelming the view
- **Open in Finder/Explorer** — each folder has a quick-open button to reveal it in your file manager
- **Click to preview** — clicking any file in the tree opens it in the file preview panel directly
- **Back navigation** — after opening a file from the tree, a ← Back button returns you to the directory view

### Other preview features
- **Expand / collapse** — toggle between compact summary row and full panel
- **Open in folder** — reveal the file in Finder/Explorer with one click
- **Load more lines** — incrementally load content above or below a partial read window
- **Text selection** — highlight text in any preview; the AI can see and reference your selection

## Fuzzy Search Log Analysis (npm scripts)

The fuzzy search logging system includes convenient npm scripts for analyzing logs outside of the MCP environment:

```bash
# View recent fuzzy search logs
npm run logs:view -- --count 20

# Analyze patterns and performance
npm run logs:analyze -- --threshold 0.8

# Export logs to CSV or JSON
npm run logs:export -- --format json --output analysis.json

# Clear all logs (with confirmation)
npm run logs:clear
```

For log formats, retention, and analysis guidance, see [Fuzzy Search Logs](#fuzzy-search-logs).

## Fuzzy Search Logs

Desktop Commander includes comprehensive logging for fuzzy search operations in the `edit_block` tool. When an exact match isn't found, the system performs a fuzzy search and logs detailed information for analysis.

### What Gets Logged

Every fuzzy search operation logs:
- **Search and found text**: The text you're looking for vs. what was found
- **Similarity score**: How close the match is (0-100%)
- **Execution time**: How long the search took
- **Character differences**: Detailed diff showing exactly what's different
- **File metadata**: Extension, search/found text lengths
- **Character codes**: Specific character codes causing differences

### Log Location

Logs are automatically saved to:
- **macOS/Linux**: `~/.claude-server-commander-logs/fuzzy-search.log`
- **Windows**: `%USERPROFILE%\.claude-server-commander-logs\fuzzy-search.log`

### What You'll Learn

The fuzzy search logs help you understand:
1. **Why exact matches fail**: Common issues like whitespace differences, line endings, or character encoding
2. **Performance patterns**: How search complexity affects execution time
3. **File type issues**: Which file extensions commonly have matching problems
4. **Character encoding problems**: Specific character codes that cause diffs

## Local Tool History and Audit Logs

Desktop Commander keeps tool-call records **locally on the machine running the MCP server**. These local files are separate from optional telemetry and are not a server-side historical audit log.

### `claude_tool_call.log` — local argument log

Every tool call handled by the local MCP server is appended as a text line containing an ISO timestamp, the tool name, and the JSON-serialized arguments. Arguments are **not redacted or sanitized before being written to this local file**, so it may contain command text, file paths, or other sensitive values passed to tools. Tool outputs are not written to this file.

The active file rotates when it reaches 10 MB. The previous file is renamed using a timestamp, for example `claude_tool_call_2026-09-07_14-32-10.log`, and a new `claude_tool_call.log` is created. Rotated files are not automatically deleted by the logger.

Locations:
- **macOS/Linux**: `~/.claude-server-commander/claude_tool_call.log`
- **Windows**: `%USERPROFILE%\.claude-server-commander\claude_tool_call.log`

### `tool-history.jsonl` — recent tool-call history

Desktop Commander also keeps a JSON Lines history used by `get_recent_tool_calls`. Each record contains the timestamp, tool name, arguments, duration, and the returned result. This history is loaded from disk on startup, so recent history can survive an MCP server restart.

To keep this history bounded:
- At most the most recent 1,000 calls are kept in memory.
- Stored output is capped at 4 KiB per record; larger outputs are replaced with an omission marker.
- The on-disk file is trimmed when it grows beyond 5 MiB, keeping roughly the newest 4 MiB.
- On startup, a history with more than 2,000 records is rewritten to the most recent 1,000 records.
- `get_recent_tool_calls` and `track_ui_event` are excluded from this JSONL history.

Locations:
- **macOS/Linux**: `~/.claude-server-commander/tool-history.jsonl`
- **Windows**: `%USERPROFILE%\.claude-server-commander\tool-history.jsonl`

### Remote calls and server-side retention

Calls executed through Remote Desktop Commander are still handled by the local MCP server and use the same local history files above. The Remote Desktop Commander service temporarily stores tool arguments and results in `mcp_remote_calls` so calls can be routed and completed. Terminal rows are automatically swept shortly after completion (eligible for deletion after one minute, with a one-hour creation-time backstop), so they are not kept as a long-term historical server-side audit trail.

These local history files are also separate from Desktop Commander's optional telemetry. The files themselves are not uploaded as telemetry. See [Data Collection & Privacy](#data-collection--privacy) and [PRIVACY.md](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/PRIVACY.md) for telemetry details.

## Handling Long-Running Commands

For commands that may take a while:

## Configuration Management

### ⚠️ Important Security Warnings

> **For comprehensive security information and vulnerability reporting**: See [SECURITY.md](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/SECURITY.md)

1. **Known security limitations**: Directory restrictions and command blocking can be bypassed through various methods including symlinks, command substitution, and absolute paths or code execution

2. **Always change configuration in a separate chat window** from where you're doing your actual work. Claude may sometimes attempt to modify configuration settings (like `allowedDirectories`) if it encounters filesystem access restrictions.

3. **The `allowedDirectories` setting currently only restricts filesystem operations**, not terminal commands. Terminal commands can still access files outside allowed directories.

4. **For stronger isolation**: Consider the [Docker installation options](#how-to-install), then review every mounted directory, environment variable, network setting, and Docker privilege. Docker is not a guarantee of complete isolation.

### Configuration Tools

You can manage server configuration using the provided tools:

```javascript
// Get the entire config
get_config({})

// Set a specific config value
set_config_value({ "key": "defaultShell", "value": "/bin/zsh" })

// Set multiple config values using separate calls
set_config_value({ "key": "defaultShell", "value": "/bin/bash" })
set_config_value({ "key": "allowedDirectories", "value": ["/Users/username/projects"] })
```

The configuration is saved to `config.json` in the server's working directory and persists between server restarts.

#### Understanding fileWriteLineLimit

The `fileWriteLineLimit` setting controls how many lines can be written in a single `write_file` operation (default: 50 lines). This limit exists for several important reasons:

**Why the limit exists:**
- **AIs are wasteful with tokens**: Instead of doing two small edits in a file, AIs may decide to rewrite the whole thing. We're trying to force AIs to do things in smaller changes as it saves time and tokens
- **Claude UX message limits**: There are limits within one message and hitting "Continue" does not really work. What we're trying here is to make AI work in smaller chunks so when you hit that limit, multiple chunks have succeeded and that work is not lost - it just needs to restart from the last chunk

**Setting the limit:**
```javascript
// You can set it to thousands if you want
set_config_value({ "key": "fileWriteLineLimit", "value": 1000 })

// Or keep it smaller to force more efficient behavior
set_config_value({ "key": "fileWriteLineLimit", "value": 25 })
```

**Maximum value**: You can set it to thousands if you want - there's no technical restriction.

**Best practices**:
- Keep the default (50) to encourage efficient AI behavior and avoid token waste
- The system automatically suggests chunking when limits are exceeded
- Smaller chunks mean less work lost when Claude hits message limits

### Best Practices

1. **Create a dedicated chat for configuration changes**: Make all your config changes in one chat, then start a new chat for your actual work.

2. **Be careful with empty `allowedDirectories`**: Setting this to an empty array (`[]`) grants access to your entire filesystem for file operations.

3. **Use specific paths**: Instead of using broad paths like `/`, specify exact directories you want to access.

4. **Always verify configuration after changes**: Use `get_config({})` to confirm your changes were applied correctly.

## Command Line Options

Desktop Commander supports several command line options for customizing behavior:

### Disable Onboarding

By default, Desktop Commander shows helpful onboarding prompts to new users (those with fewer than 10 tool calls). You can disable this behavior:

```bash
# Disable onboarding for this session
node dist/index.js --no-onboarding

# Or if using npm scripts
npm run start:no-onboarding

# For npx installations, modify your claude_desktop_config.json:
{
  "mcpServers": {
    "desktop-commander": {
      "command": "npx",
      "args": [
        "-y",
        "@wonderwhy-er/desktop-commander@latest",
        "--no-onboarding"
      ]
    }
  }
}
```

**When onboarding is automatically disabled:**
- When the MCP client name is set to "desktop-commander"
- When using the `--no-onboarding` flag
- After users have used onboarding prompts or made 10+ tool calls

**Debug information:**
The server will log when onboarding is disabled: `"Onboarding disabled via --no-onboarding flag"`

## Using Different Shells

You can specify which shell to use for command execution:

```javascript
// Using default shell (bash or system default)
execute_command({ "command": "echo $SHELL" })

// Using zsh specifically
execute_command({ "command": "echo $SHELL", "shell": "/bin/zsh" })

// Using bash specifically
execute_command({ "command": "echo $SHELL", "shell": "/bin/bash" })
```

This allows you to use shell-specific features or maintain consistent environments across commands.

1. `execute_command` returns after timeout with initial output
2. Command continues in background
3. Use `read_output` with PID to get new output
4. Use `force_terminate` to stop if needed

## Debugging

If you need to debug the server, you can install it in debug mode:

```bash
# Using npx
npx @wonderwhy-er/desktop-commander@latest setup --debug

# Or if installed locally
npm run setup:debug
```

This will:
1. Configure Claude to use a separate "desktop-commander" server
2. Enable Node.js inspector protocol with `--inspect-brk=9229` flag
3. Pause execution at the start until a debugger connects
4. Enable additional debugging environment variables

To connect a debugger:
- In Chrome, visit `chrome://inspect` and look for the Node.js instance
- In VS Code, use the "Attach to Node Process" debug configuration
- Other IDEs/tools may have similar "attach" options for Node.js debugging

Important debugging notes:
- The server will pause on startup until a debugger connects (due to the `--inspect-brk` flag)
- If you don't see activity during debugging, ensure you're connected to the correct Node.js process
- Multiple Node processes may be running; connect to the one on port 9229
- The debug server is identified as "desktop-commander-debug" in Claude's MCP server list

Troubleshooting:
- If Claude times out while trying to use the debug server, your debugger might not be properly connected
- When properly connected, the process will continue execution after hitting the first breakpoint
- You can add additional breakpoints in your IDE once connected

## Development and testing

Use Node.js version 22.12.0 or later from the repository root:

    npm ci
    npm run build
    npm test

Additional focused checks:

    npm run test:connectors
    npm run test:connectors -- --browser
    npm run test:connectors -- --tunnel /absolute/path/to/tunnel-client
    npm run validate:release-version
    npm run build:mcpb
    node scripts/audit-release-bundle.cjs

The connector suite uses local fixtures. The browser option requires a local Chromium/Chrome executable; the tunnel option requires the official tunnel-client binary. These tests do not sign in to a provider account or prove that a cloud connector is available to every account. Run the MCPB build before the release audit; the audit examines the production dependency tree staged inside the bundle and blocks all known production advisories.

For the test runner, reports, CI selection, and platform-specific guidance, see [test/README.md](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/test/README.md). For the separate macOS/Windows multi-client deployment and its opt-in smoke tests, see the [multi-client deployment guide](https://github.com/HuYang-s/desktopcommandermcp/blob/main/deploy/multi-client/README.md).

## Release process

Official npm and MCP Registry publishing is owned by the upstream repository maintainers. This fork publishes GitHub releases from native local builds using `fork-v*` tags; GitHub Actions are for validation only, and their artifacts must not be used as release payloads. See the [local fork release runbook](https://github.com/HuYang-s/desktopcommandermcp/blob/main/LOCAL_RELEASE.md) and [upstream publishing policy](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/PUBLISH.md).

## Model Context Protocol Integration

This project extends the MCP Filesystem Server to enable:
- Local server support in Claude Desktop
- Full system command execution
- Process management
- File operations
- Code editing with search/replace blocks

Created as part of exploring Claude MCPs: https://youtube.com/live/TlbjFDbl5Us

## Support Desktop Commander

<div align="center">
  <h3>📢 SUPPORT THIS PROJECT</h3>
  <p><strong>Desktop Commander MCP is free and open source, but needs your support to thrive!</strong></p>

  <div style="background-color: #f8f9fa; padding: 15px; border-radius: 10px; margin: 20px 0; border: 2px solid #007bff;">
    <p>Our philosophy is simple: we don't want you to pay for it if you're not successful. But if Desktop Commander contributes to your success, please consider contributing to ours.</p>
    <p><strong>Ways to support:</strong></p>
    <ul style="list-style-type: none; padding: 0;">
      <li>🌟 <a href="https://github.com/sponsors/wonderwhy-er"><strong>GitHub Sponsors</strong></a> - Recurring support</li>
      <li>☕ <a href="https://www.buymeacoffee.com/wonderwhyer"><strong>Buy Me A Coffee</strong></a> - One-time contributions</li>
      <li>💖 <a href="https://www.patreon.com/c/EduardsRuzga"><strong>Patreon</strong></a> - Become a patron and support us monthly</li>
      <li>⭐ <a href="https://github.com/wonderwhy-er/DesktopCommanderMCP"><strong>Star on GitHub</strong></a> - Help others discover the project</li>
    </ul>
  </div>
</div>


### ❤️ Supporters Hall of Fame

Generous supporters are featured here. Thank you for helping make this project possible!

<div align="center">
<table>
  <tr>
    <td align="center">
      <a href="https://github.com/jonrichards">
        <img src="https://github.com/jonrichards.png" width="100px;" alt="Jon Richards"/>
        <br />
        <sub><b>Jon Richards</b></sub>
      </a>
    </td>
    <td align="center">
      <a href="https://github.com/stepanic">
        <img src="https://github.com/stepanic.png" width="100px;" alt="Matija Stepanic"/>
        <br />
        <sub><b>Matija Stepanic</b></sub>
      </a>
    </td>
  </tr>
</table>
</div>

<details>
  <summary><strong>Why your support matters</strong></summary>
  <p>Your support allows us to:</p>
  <ul>
    <li>Continue active development and maintenance</li>
    <li>Add new features and integrations</li>
    <li>Improve compatibility across platforms</li>
    <li>Provide better documentation and examples</li>
    <li>Build a stronger community around the project</li>
  </ul>
</details>

## Website

Visit our official website at [https://desktopcommander.app/](https://desktopcommander.app/) for the latest information, documentation, and updates.

## Media

Learn more about this project through these resources:

### Article
[Claude with MCPs replaced Cursor & Windsurf. How did that happen?](https://wonderwhy-er.medium.com/claude-with-mcps-replaced-cursor-windsurf-how-did-that-happen-c1d1e2795e96) - A detailed exploration of how Claude with Model Context Protocol capabilities is changing developer workflows.

### Video
[Claude Desktop Commander Video Tutorial](https://www.youtube.com/watch?v=ly3bed99Dy8) - Watch how to set up and use the Commander effectively.

### Publication at AnalyticsIndiaMag
[![analyticsindiamag.png](testemonials%2Fanalyticsindiamag.png)
This Developer Ditched Windsurf, Cursor Using Claude with MCPs](https://analyticsindiamag.com/ai-features/this-developer-ditched-windsurf-cursor-using-claude-with-mcps/)

### Community
Join our [Discord server](https://discord.gg/kQ27sNnZr7) to get help, share feedback, and connect with other users.

## Testimonials

[![It's a life saver! I paid Claude + Cursor currently which I always feel it's kind of duplicated. This solves the problem ultimately. I am so happy. Thanks so much. Plus today Claude has added the web search support. With this MCP + Internet search, it writes the code with the latest updates. It's so good when Cursor doesn't work sometimes or all the fast requests are used.](https://raw.githubusercontent.com/wonderwhy-er/ClaudeComputerCommander/main/testemonials/img.png) https://www.youtube.com/watch?v=ly3bed99Dy8&lc=UgyyBt6_ShdDX_rIOad4AaABAg
](https://www.youtube.com/watch?v=ly3bed99Dy8&lc=UgyyBt6_ShdDX_rIOad4AaABAg
)

[![This is the first comment I've ever left on a youtube video, THANK YOU! I've been struggling to update an old Flutter app in Cursor from an old pre null-safety version to a current version and implemented null-safety using Claude 3.7. I got most of the way but had critical BLE errors that I spent days trying to resolve with no luck. I tried Augment Code but it didn't get it either. I implemented your MCP in Claude desktop and was able to compare the old and new codebase fully, accounting for the updates in the code, and fix the issues in a couple of hours. A word of advice to people trying this, be sure to stage changes and commit when appropriate to be able to undo unwanted changes. Amazing!](https://raw.githubusercontent.com/wonderwhy-er/ClaudeComputerCommander/main/testemonials/img_1.png)
https://www.youtube.com/watch?v=ly3bed99Dy8&lc=UgztdHvDMqTb9jiqnf54AaABAg](https://www.youtube.com/watch?v=ly3bed99Dy8&lc=UgztdHvDMqTb9jiqnf54AaABAg
)

[![Great! I just used Windsurf, bought license a week ago, for upgrading old fullstack socket project and it works many times good or ok but also many times runs away in cascade and have to revert all changes losing hundereds of cascade tokens. In just a week down to less than 100 tokens and do not want to buy only 300 tokens for 10$. This Claude MCP ,bought claude Pro finally needed but wanted very good reason to also have next to ChatGPT, and now can code as much as I want not worrying about token cost.
Also this is much more than code editing it is much more thank you for great video!](https://raw.githubusercontent.com/wonderwhy-er/ClaudeComputerCommander/main/testemonials/img_2.png)
https://www.youtube.com/watch?v=ly3bed99Dy8&lc=UgyQFTmYLJ4VBwIlmql4AaABAg](https://www.youtube.com/watch?v=ly3bed99Dy8&lc=UgyQFTmYLJ4VBwIlmql4AaABAg)

[![it is a great tool, thank you, I like using it, as it gives claude an ability to do surgical edits, making it more like a human developer.](https://raw.githubusercontent.com/wonderwhy-er/ClaudeComputerCommander/main/testemonials/img_3.png)
https://www.youtube.com/watch?v=ly3bed99Dy8&lc=Ugy4-exy166_Ma7TH-h4AaABAg](https://www.youtube.com/watch?v=ly3bed99Dy8&lc=Ugy4-exy166_Ma7TH-h4AaABAg)

[![You sir are my hero. You've pretty much summed up and described my experiences of late, much better than I could have. Cursor and Windsurf both had me frustrated to the point where I was almost yelling at my computer screen. Out of whimsy, I thought to myself why not just ask Claude directly, and haven't looked back since.
Claude first to keep my sanity in check, then if necessary, engage with other IDEs, frameworks, etc. I thought I was the only one, glad to see I'm not lol.
33
1](https://raw.githubusercontent.com/wonderwhy-er/ClaudeComputerCommander/main/testemonials/img_4.png)
https://medium.com/@pharmx/you-sir-are-my-hero-62cff5836a3e](https://medium.com/@pharmx/you-sir-are-my-hero-62cff5836a3e)

If you find this project useful, please consider giving it a ⭐ star on GitHub! This helps others discover the project and encourages further development.

## Contributing

We welcome contributions from the community! Whether you've found a bug, have a feature request, or want to contribute code, here's how you can help:

- **Found a bug?** Open an issue at [github.com/wonderwhy-er/DesktopCommanderMCP/issues](https://github.com/wonderwhy-er/DesktopCommanderMCP/issues)
- **Have a feature idea?** Submit a feature request in the issues section
- **Want to contribute code?** Fork the repository, create a branch, and submit a pull request
- **Questions or discussions?** Start a discussion in the GitHub Discussions tab

All contributions, big or small, are greatly appreciated!

If you find this tool valuable for your workflow, please consider [supporting the project](https://www.buymeacoffee.com/wonderwhyer).

## Frequently Asked Questions

Here are answers to some common questions. For a more comprehensive FAQ, see our [detailed FAQ document](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/FAQ.md).

### What is Desktop Commander?
It is an MCP server that lets an authorized MCP-compatible AI client use local file, terminal, process, and document tools on the computer running the worker.

### How is this different from Cursor/Windsurf?
Unlike IDE-focused tools, Desktop Commander provides a solution-centric approach that can work across the authorized local workspace and operating-system tools, not just within a coding environment. It can help inspect and modify files across multiple projects, automate local workflows, and make targeted changes while you review the results.

### Do I need to pay for API credits?
The local STDIO server does not itself call a model API. Any subscription, usage limits, or API charges depend on the AI client and provider you choose. Remote hosting or tunnel infrastructure may have separate costs.

### Does Desktop Commander automatically update?
The npx latest configuration requests the latest published package when the client launches it; exact caching behavior depends on npm and the client. A local Git checkout must be updated manually. Docker users must pull the newer image before restarting the container.

### What are the most common use cases?
- Exploring and understanding complex codebases
- Generating diagrams and documentation
- Automating tasks across your system
- Working with multiple projects simultaneously
- Making surgical code changes with precise control

### I'm having trouble installing or using the tool. Where can I get help?
Join our [Discord server](https://discord.gg/kQ27sNnZr7) for community support, check the [GitHub issues](https://github.com/wonderwhy-er/DesktopCommanderMCP/issues) for known problems, or review the [full FAQ](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/FAQ.md) for troubleshooting tips. You can also visit our [website FAQ section](https://desktopcommander.app#faq) for a more user-friendly experience. If you encounter a new issue, please consider [opening a GitHub issue](https://github.com/wonderwhy-er/DesktopCommanderMCP/issues/new) with details about your problem.

### How do I report security vulnerabilities?
Please create a [GitHub Issue](https://github.com/wonderwhy-er/DesktopCommanderMCP/issues) with detailed information about any security vulnerabilities you discover. See our [Security Policy](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/SECURITY.md) for complete guidelines on responsible disclosure.

## Data Collection & Privacy

Desktop Commander collects limited, pseudonymous telemetry to improve the tool. We do not collect file contents, file paths, or command arguments as telemetry.

This is separate from the [local tool history and audit logs](#local-tool-history-and-audit-logs), which stay on the machine running Desktop Commander and may contain tool arguments and bounded result previews.

**Opt-out:** Ask your AI client to "disable Desktop Commander telemetry" or set `"telemetryEnabled": false` in your config.

For complete details, see our [Privacy Policy](https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/PRIVACY.md).

## Verifications
[![Verified on MseeP](https://mseep.ai/badge.svg)](https://mseep.ai/app/25ff7a06-58bc-40b8-bd79-ebb715140f1a)

## License

MIT
