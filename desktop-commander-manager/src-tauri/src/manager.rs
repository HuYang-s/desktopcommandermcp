use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::{Mutex, atomic::{AtomicBool, Ordering}};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
use zeroize::Zeroizing;

// Keep every manager-owned Windows console helper invisible while preserving pipes.
fn background_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

fn parse_scutil_proxy_output(output: &str) -> (Option<String>, Option<String>) {
    let values: HashMap<String, String> = output
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            Some((key.trim().to_string(), value.trim().to_string()))
        })
        .collect();

    let proxy = |prefix: &str, scheme: &str| -> Option<String> {
        if values.get(&format!("{prefix}Enable"))? != "1" {
            return None;
        }
        let host = values.get(&format!("{prefix}Proxy"))?;
        let port = values.get(&format!("{prefix}Port"))?.parse::<u16>().ok()?;
        if host.is_empty() || port == 0 {
            return None;
        }
        let host = if host.contains(':') && !host.starts_with('[') {
            format!("[{host}]")
        } else {
            host.to_string()
        };
        Some(format!("{scheme}://{host}:{port}"))
    };

    let mut http = proxy("HTTP", "http");
    let mut https = proxy("HTTPS", "http");
    if http.is_none() && https.is_none() {
        if let Some(socks) = proxy("SOCKS", "socks5h") {
            http = Some(socks.clone());
            https = Some(socks);
        }
    } else {
        let fallback = https.clone().or_else(|| http.clone());
        if http.is_none() {
            http = fallback.clone();
        }
        if https.is_none() {
            https = fallback;
        }
    }
    (http, https)
}

#[cfg(target_os = "macos")]
fn apply_macos_system_proxy(command: &mut Command) {
    let output = match Command::new("/usr/sbin/scutil").arg("--proxy").output() {
        Ok(output) if output.status.success() => output,
        _ => return,
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let (http_proxy, https_proxy) = parse_scutil_proxy_output(&text);

    if std::env::var_os("HTTP_PROXY").is_none()
        && std::env::var_os("http_proxy").is_none()
    {
        if let Some(proxy) = http_proxy {
            command.env("HTTP_PROXY", proxy);
        }
    }
    if std::env::var_os("HTTPS_PROXY").is_none()
        && std::env::var_os("https_proxy").is_none()
    {
        if let Some(proxy) = https_proxy {
            command.env("HTTPS_PROXY", proxy);
        }
    }
    if std::env::var_os("NO_PROXY").is_none()
        && std::env::var_os("no_proxy").is_none()
    {
        command.env("NO_PROXY", "localhost,127.0.0.1,::1");
    }
}

const MAX_LOG_BYTES: u64 = 4 * 1024 * 1024;
const MAX_LOG_LINE: usize = 16 * 1024;
static LOG_LOCK: Mutex<()> = Mutex::new(());

const EXPECTED_TOOLS: [&str; 25] = [
    "get_config",
    "set_config_value",
    "read_file",
    "read_multiple_files",
    "write_file",
    "write_pdf",
    "create_directory",
    "list_directory",
    "move_file",
    "start_search",
    "get_more_search_results",
    "stop_search",
    "list_searches",
    "get_file_info",
    "edit_block",
    "start_process",
    "read_process_output",
    "interact_with_process",
    "force_terminate",
    "list_sessions",
    "list_processes",
    "kill_process",
    "get_usage_stats",
    "get_recent_tool_calls",
    "give_feedback_to_desktop_commander",
];

#[derive(Default)]
pub struct ManagerState {
    processes: Mutex<HashMap<String, ManagedProcess>>,
    mutations: Mutex<()>,
    recovery: Mutex<HashMap<String, Recovery>>,
    instance_lock: Mutex<Option<fs::File>>,
    shutting_down: AtomicBool,
}

const MAX_RESTARTS: u8 = 5;
const STABLE_FOR: Duration = Duration::from_secs(120);

#[derive(Debug)]
struct Recovery {
    attempts: u8,
    next: Option<Instant>,
    last_start: Instant,
    exhausted: bool,
}

impl Recovery {
    fn new(now: Instant) -> Self {
        Self { attempts: 0, next: None, last_start: now, exhausted: false }
    }
    fn schedule(&mut self, now: Instant) {
        if self.next.is_some() || self.exhausted { return; }
        if now.saturating_duration_since(self.last_start) >= STABLE_FOR { self.attempts = 0; }
        if self.attempts >= MAX_RESTARTS { self.exhausted = true; return; }
        self.next = Some(now + Duration::from_secs(2u64.pow(u32::from(self.attempts) + 1)));
    }
    fn begin(&mut self, now: Instant) -> bool {
        if self.next.is_some_and(|deadline| deadline <= now) && !self.exhausted {
            self.next = None;
            self.attempts += 1;
            self.last_start = now;
            return true;
        }
        false
    }
}

struct ManagedProcess {
    child: Child,
    pid: u32,
    started_at: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub tunnel_id: String,
    pub project_root: String,
    pub tunnel_client_path: Option<String>,
    pub node_path: Option<String>,
    #[serde(default)]
    pub auto_restart: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInput {
    pub id: Option<String>,
    pub name: String,
    pub tunnel_id: String,
    pub project_root: String,
    pub tunnel_client_path: Option<String>,
    pub node_path: Option<String>,
    #[serde(default)]
    pub auto_restart: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub default_project_root: String,
    pub node_path: String,
    pub tunnel_client_path: String,
    pub log_level: String,
    #[serde(default)]
    pub run_as_admin: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    platform: String,
    architecture: String,
    app_version: String,
    worker_version: String,
    git_commit: String,
    build_timestamp: String,
    config_dir: String,
    logs_dir: String,
    profiles: Vec<Profile>,
    settings: Settings,
    expected_tools: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct McpIdentity {
    pub server: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub version_ok: Option<bool>,
    pub initialized: bool,
    pub identity_ok: bool,
    pub tool_count: Option<usize>,
    pub inventory_complete: bool,
    pub exact_tool_names: Option<bool>,
    pub tools_ok: Option<bool>,
    pub failure: Option<String>,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TunnelInstance {
    pub pid: u32,
    pub port: u16,
    pub mcp: McpIdentity,
    #[serde(default)]
    pub transport: Option<Value>,
    pub managed: bool,
    pub profile_id: Option<String>,
    pub started_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub saved: bool,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedTunnelStatus {
    pub profile_id: String,
    pub pid: u32,
    pub started_at: String,
    pub running: bool,
    pub recovering: bool,
    pub restart_attempts: u8,
    pub restart_exhausted: bool,
}

fn app_dirs(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let logs = app.path().app_log_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(config.join("profiles")).map_err(|e| e.to_string())?;
    fs::create_dir_all(&logs).map_err(|e| e.to_string())?;
    Ok((config, logs))
}

fn default_project_root() -> String {
    let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    if candidate.join("deploy/check-tunnel-health.mjs").is_file() {
        return candidate.canonicalize().unwrap_or(candidate).to_string_lossy().into_owned();
    }
    String::new()
}

impl Default for Settings {
    fn default() -> Self { default_settings() }
}

fn default_settings() -> Settings {
    Settings {
        default_project_root: default_project_root(),
        node_path: "node".to_string(),
        tunnel_client_path: String::new(),
        log_level: "info".to_string(),
        run_as_admin: false,
    }
}

fn read_json<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> Result<T, String> {
    if !path.exists() {
        return Ok(T::default());
    }
    let contents = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&contents).map_err(|e| format!("Invalid {}: {e}", path.display()))
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid storage path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = parent.join(format!(".dc-{}.tmp", Uuid::new_v4()));
    let contents = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let result = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary)?;
        file.write_all(&contents)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)
    })();
    if result.is_err() { let _ = fs::remove_file(&temporary); }
    result.map_err(|e| e.to_string())
}

fn profiles_path(config: &Path) -> PathBuf {
    config.join("profiles.json")
}

fn settings_path(config: &Path) -> PathBuf {
    config.join("settings.json")
}

fn load_profiles(config: &Path) -> Result<Vec<Profile>, String> {
    let profiles: Vec<Profile> = read_json(&profiles_path(config))?;
    let mut ids = std::collections::HashSet::new();
    let mut tunnels = std::collections::HashSet::new();
    for profile in &profiles {
        validate_profile_id(&profile.id)?;
        if !validate_tunnel_id(&profile.tunnel_id) || !ids.insert(&profile.id) || !tunnels.insert(&profile.tunnel_id) {
            return Err("配置文件存在无效或重复标识".into());
        }
    }
    Ok(profiles)
}

fn load_settings(config: &Path) -> Result<Settings, String> {
    let path = settings_path(config);
    if !path.exists() {
        return Ok(default_settings());
    }
    let mut settings: Settings = read_json(&path)?;
    if settings.default_project_root.trim().is_empty() {
        settings.default_project_root = default_project_root();
    }
    Ok(settings)
}

fn validate_profile_id(id: &str) -> Result<(), String> {
    match Uuid::parse_str(id) {
        Ok(uuid) if uuid.to_string() == id => Ok(()),
        _ => Err("无效的配置标识".to_string()),
    }
}

fn find_profile(app: &AppHandle, profile_id: &str) -> Result<Profile, String> {
    validate_profile_id(profile_id)?;
    let (config, _) = app_dirs(app)?;
    load_profiles(&config)?
        .into_iter()
        .find(|profile| profile.id == profile_id)
        .ok_or_else(|| "隧道配置不存在".to_string())
}

fn validate_tunnel_id(value: &str) -> bool {
    value.strip_prefix("tunnel_").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 128
            && suffix
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    })
}

fn normalize_native_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(rest) = value.strip_prefix(r"\\?\UNC\") { return PathBuf::from(format!(r"\\{rest}")); }
        if let Some(rest) = value.strip_prefix(r"\\?\") { return PathBuf::from(rest); }
    }
    path
}

fn validate_profile_root(root: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(root);
    if !path.is_dir() {
        return Err("项目目录不存在或不可访问".to_string());
    }
    if !path.join("deploy/check-tunnel-health.mjs").is_file() {
        return Err("项目目录中缺少 deploy/check-tunnel-health.mjs".to_string());
    }
    Ok(normalize_native_path(path.canonicalize().unwrap_or(path)))
}

fn resolve_program(program: &str) -> Result<PathBuf, String> {
    let candidate = PathBuf::from(program);
    if candidate.components().count() > 1 || candidate.is_absolute() {
        if candidate.is_file() {
            return candidate.canonicalize().map(normalize_native_path).map_err(|e| e.to_string());
        }
        return Err(format!("找不到可执行文件 {}", candidate.display()));
    }
    #[cfg(windows)]
    let output = background_command("where.exe").arg(program).output();
    #[cfg(not(windows))]
    let output = background_command("which").arg(program).output();
    let output = output.map_err(|e| format!("无法查找 {program}: {e}"))?;
    if !output.status.success() {
        return Err(format!("PATH 中找不到 {program}"));
    }
    let found = String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .unwrap_or_default()
        .trim()
        .to_string();
    if found.is_empty() {
        return Err(format!("PATH 中找不到 {program}"));
    }
    Ok(PathBuf::from(found))
}

fn node_for(profile: &Profile, settings: &Settings) -> Result<PathBuf, String> {
    let selected = profile
        .node_path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(&settings.node_path);
    match resolve_program(selected) {
        Ok(path) => Ok(path),
        Err(error) => {
            #[cfg(target_os = "macos")]
            if selected == "node" {
                if let Some(home) = std::env::var_os("HOME") {
                    let candidate = PathBuf::from(home).join(".local/bin/node");
                    if let Some(value) = candidate.to_str() {
                        if let Ok(path) = resolve_program(value) { return Ok(path); }
                    }
                }
                for path in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
                    if let Ok(path) = resolve_program(path) { return Ok(path); }
                }
            }
            Err(error)
        }
    }
}

fn client_for(profile: &Profile, settings: &Settings) -> Result<PathBuf, String> {
    let configured = profile
        .tunnel_client_path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            (!settings.tunnel_client_path.trim().is_empty())
                .then_some(settings.tunnel_client_path.as_str())
        });
    if let Some(path) = configured {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return candidate.canonicalize().map(normalize_native_path).map_err(|e| e.to_string());
        }
        return Err(format!("Tunnel Client 路径不存在 {}", candidate.display()));
    }
    let root = PathBuf::from(&profile.project_root);
    #[cfg(target_os = "macos")]
    let candidates = [
        root.join("../tunnel-client-v0.0.21/tunnel-client"),
        root.join("deploy/mac/tunnel-client"),
    ];
    #[cfg(target_os = "windows")]
    let candidates = [root.join("deploy/windows/tunnel-client/tunnel-client.exe")];
    #[cfg(target_os = "linux")]
    let candidates = [root.join("deploy/linux/tunnel-client/tunnel-client")];
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    let candidates: [PathBuf; 0] = [];
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| "未找到 OpenAI Tunnel Client，请在配置中指定可执行文件路径".to_string())?
        .canonicalize()
        .map_err(|e| e.to_string())
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn yaml_quote(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r");
    format!("\"{escaped}\"")
}

fn mac_worker_command(
    root: &Path,
    config: &Path,
    profile_id: &str,
    node: &Path,
    entry: &Path,
    preload: &Path,
    run_as_admin: bool,
) -> Result<String, String> {
    validate_profile_id(profile_id)?;
    let preload_url = url::Url::from_file_path(preload)
        .map_err(|_| "无法将 Worker 预加载路径转换为 file URL".to_string())?
        .to_string();
    let wrapper = config
        .join("profiles")
        .join(format!("{profile_id}-root-worker.sh"));
    if run_as_admin {
        let askpass = root.join("deploy/mac/desktop-commander-askpass.sh");
        if !askpass.is_file() {
            return Err("macOS 管理员授权脚本不存在".to_string());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&askpass)
                .map_err(|e| e.to_string())?
                .permissions()
                .mode();
            if mode & 0o111 == 0 {
                return Err("macOS 管理员授权脚本不可执行".to_string());
            }
        }
        fs::create_dir_all(config.join("profiles")).map_err(|e| e.to_string())?;
        let wrapper_contents = format!(
            "#!/bin/sh\nset -eu\nexport SUDO_ASKPASS={}\nexec /usr/bin/env -u CONTROL_PLANE_API_KEY -u OPENAI_API_KEY -u OPENAI_ADMIN_KEY -u OPENAI_ACCESS_TOKEN /usr/bin/sudo -A -- /usr/bin/env -u CONTROL_PLANE_API_KEY -u OPENAI_API_KEY -u OPENAI_ADMIN_KEY -u OPENAI_ACCESS_TOKEN HOME=/var/root USER=root LOGNAME=root {} --import {} {} --offline-startup --managed-shutdown\n",
            shell_quote(&askpass.to_string_lossy()),
            shell_quote(&node.to_string_lossy()),
            shell_quote(&preload_url),
            shell_quote(&entry.to_string_lossy())
        );
        fs::write(&wrapper, wrapper_contents)
            .map_err(|e| format!("写入 macOS Root Worker 启动脚本失败: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o700))
                .map_err(|e| format!("设置 macOS Root Worker 启动脚本权限失败: {e}"))?;
        }
        Ok(shell_quote(&wrapper.to_string_lossy()))
    } else {
        let _ = fs::remove_file(wrapper);
        Ok(format!(
            "/usr/bin/env -u CONTROL_PLANE_API_KEY -u OPENAI_API_KEY -u OPENAI_ADMIN_KEY -u OPENAI_ACCESS_TOKEN {} --import {} {} --offline-startup --managed-shutdown",
            shell_quote(&node.to_string_lossy()),
            shell_quote(&preload_url),
            shell_quote(&entry.to_string_lossy())
        ))
    }
}

fn mac_profile_file(app: &AppHandle, profile: &Profile, settings: &Settings) -> Result<PathBuf, String> {
    let (config, _) = app_dirs(app)?;
    let root = PathBuf::from(&profile.project_root);
    let node = node_for(profile, settings)?;
    let entry = root.join("dist/index.js");
    let preload = root.join("dist/runtime/tunnel-worker-env.js");
    if !entry.is_file() || !preload.is_file() {
        return Err("Desktop Commander 尚未构建，请先在项目目录执行 npm run build".to_string());
    }
    let command = mac_worker_command(
        &root,
        &config,
        &profile.id,
        &node,
        &entry,
        &preload,
        settings.run_as_admin,
    )?;
    let contents = format!(
        "config_version: 1\ncontrol_plane:\n  base_url: \"https://api.openai.com\"\n  tunnel_id: {}\n  api_key: \"env:CONTROL_PLANE_API_KEY\"\nhealth:\n  listen_addr: \"127.0.0.1:0\"\nadmin_ui:\n  open_browser: false\nlog:\n  level: info\n  format: json\nmcp:\n  commands:\n    - channel: main\n      command: {}\n",
        yaml_quote(&profile.tunnel_id),
        yaml_quote(&command)
    );
    let path = config.join("profiles").join(format!("{}.yaml", profile.id));
    fs::write(&path, contents).map_err(|e| e.to_string())?;
    Ok(path)
}

fn credential_command(app: &AppHandle, profile: &Profile, action: &str) -> Result<Command, String> {
    let root = PathBuf::from(&profile.project_root);
    #[cfg(target_os = "macos")]
    {
        let (config, _) = app_dirs(app)?;
        validate_profile_id(&profile.id)?;
        let profile_file = config.join("profiles").join(format!("{}-credentials.yaml", profile.id));
        fs::write(&profile_file, format!("config_version: 1\ncontrol_plane:\n  tunnel_id: {}\n", yaml_quote(&profile.tunnel_id)))
            .map_err(|e| e.to_string())?;
        let script = root.join("deploy/mac/manage-mac-tunnel-credentials.command");
        if !script.is_file() {
            return Err("macOS 凭据管理脚本不存在".to_string());
        }
        let mut command = background_command("/bin/zsh");
        command.arg(script).arg(action).arg(profile_file);
        Ok(command)
    }
    #[cfg(target_os = "windows")]
    {
        let script = root.join("deploy/windows/manager-credential-bridge.ps1");
        if !script.is_file() {
            return Err("Windows 凭据管理桥接脚本不存在".to_string());
        }
        let mut command = background_command("powershell.exe");
        command
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-File"])
            .arg(script)
            .arg("-TunnelId")
            .arg(&profile.tunnel_id)
            .arg("-Action")
            .arg(action);
        Ok(command)
    }
    #[cfg(target_os = "linux")]
    {
        let (config, _) = app_dirs(app)?;
        let settings = load_settings(&config)?;
        let node = node_for(profile, &settings)?;
        let script = root.join("deploy/linux/linux-tunnel.mjs");
        if !script.is_file() { return Err("Linux 凭据管理脚本不存在".to_string()); }
        let mut command = background_command(node);
        command.arg(script).arg(action.to_ascii_lowercase()).arg(&profile.tunnel_id);
        for name in ["CONTROL_PLANE_API_KEY","OPENAI_API_KEY","OPENAI_ADMIN_KEY","OPENAI_ACCESS_TOKEN","NODE_OPTIONS"] { command.env_remove(name); }
        Ok(command)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, profile, action, root);
        Err("不支持当前系统的凭据管理".to_string())
    }
}

fn credential_status_inner(app: &AppHandle, profile: &Profile) -> Result<CredentialStatus, String> {
    #[cfg(target_os = "macos")]
    let action = "status";
    #[cfg(not(target_os = "macos"))]
    let action = "Status";
    let mut command = credential_command(app, profile, action)?;
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let output = command.output().map_err(|e| format!("凭据状态检查失败: {e}"))?;
    if !output.status.success() {
        return Err(safe_command_error(&output));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let saved = parse_credential_status(&text)?;
    Ok(CredentialStatus {
        saved,
        message: if saved {
            if cfg!(target_os = "linux") { "凭据已保存在 Linux 用户专用权限文件（未加密）".to_string() } else { "凭据已保存在系统凭据库".to_string() }
        } else {
            "当前隧道尚未保存 API Key".to_string()
        },
    })
}

fn parse_credential_status(text: &str) -> Result<bool, String> {
    let mut status = None;
    for line in text.lines().map(str::trim) {
        let next = match line {
            "An API key is saved in macOS Keychain for this tunnel." | "An API key is saved for this tunnel." => true,
            "No API key is saved in macOS Keychain for this tunnel." | "No API key is saved for this tunnel." => false,
            _ => continue,
        };
        if status.is_some() { return Err("系统凭据状态响应不明确".into()); }
        status = Some(next);
    }
    status.ok_or_else(|| "无法识别系统凭据状态响应".into())
}

fn safe_command_error(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let message = stderr.lines().filter(|line| !line.trim().is_empty()).collect::<Vec<_>>().join(" ");
    if message.is_empty() {
        format!("命令执行失败，退出码 {:?}", output.status.code())
    } else {
        redact_sensitive(&message)
    }
}

fn redact_sensitive(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    if ["control_plane_api_key", "openai_api_key", "openai_admin_key",
        "openai_access_token", "authorization", "bearer ", "api_key", "apikey",
        "access_token", "refresh_token", "sk-", "tunnel_token", "password", "secret"]
        .iter().any(|marker| lower.contains(marker)) {
        return "[已隐藏可能包含敏感信息的日志]".into();
    }
    line.to_string()
}

fn append_log(path: &Path, stream: &str, line: &str) {
    let Ok(_guard) = LOG_LOCK.lock() else { return };
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    let timestamp = Utc::now().to_rfc3339();
    let clean = redact_sensitive(line.trim_end());
    let record = format!("{timestamp} [{stream}] {clean}\n");
    if fs::metadata(path).map(|m| m.len()).unwrap_or(0) + record.len() as u64 > MAX_LOG_BYTES {
        let previous = path.with_extension("log.1");
        if previous.exists() && fs::remove_file(&previous).is_err() { return; }
        if fs::rename(path, &previous).is_err() { return; }
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = file.write_all(record.as_bytes());
    }
}

fn drain_stream<R: Read>(stream: R, path: &Path, label: &str) {
    let mut reader = BufReader::new(stream);
    let mut line = Vec::with_capacity(1024);
    let mut overflow = false;
    loop {
        let Ok(buffer) = reader.fill_buf() else { break };
        if buffer.is_empty() {
            if overflow { append_log(path, label, "[超长日志已省略]"); }
            else if !line.is_empty() { append_log(path, label, &String::from_utf8_lossy(&line)); }
            break;
        }
        let n = buffer.iter().position(|b| *b == b'\n').map(|i| i + 1).unwrap_or(buffer.len());
        let complete = buffer[n-1] == b'\n';
        if !overflow && line.len() + n <= MAX_LOG_LINE { line.extend_from_slice(&buffer[..n]); }
        else { overflow = true; line.clear(); }
        reader.consume(n);
        if complete {
            if overflow { append_log(path, label, "[超长日志已省略]"); }
            else { append_log(path, label, &String::from_utf8_lossy(&line)); }
            line.clear();
            overflow = false;
        }
    }
}

fn capture_stream<R: Read + Send + 'static>(stream: R, path: PathBuf, label: &'static str) {
    thread::spawn(move || drain_stream(stream, &path, label));
}

fn profile_log_path(app: &AppHandle, profile_id: &str) -> Result<PathBuf, String> {
    find_profile(app, profile_id)?;
    let (_, logs) = app_dirs(app)?;
    Ok(logs.join(format!("{profile_id}.log")))
}

fn run_diagnostic_command(profile: &Profile, settings: &Settings, args: &[String]) -> Result<Output, String> {
    let root = PathBuf::from(&profile.project_root);
    let node = node_for(profile, settings)?;
    let script = root.join("deploy/check-tunnel-health.mjs");
    let mut command = background_command(node);
    command.arg(script).args(args).current_dir(root);
    command.env_remove("CONTROL_PLANE_API_KEY");
    command.env_remove("OPENAI_API_KEY");
    command.env_remove("OPENAI_ADMIN_KEY");
    command.env_remove("OPENAI_ACCESS_TOKEN");
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    command.output().map_err(|e| format!("运行诊断脚本失败: {e}"))
}

fn stop_child(child: &mut Child, pid: u32) -> Result<(), String> {
    #[cfg(unix)]
    unsafe {
        let _ = libc::kill(-(pid as i32), libc::SIGTERM);
    }
    #[cfg(windows)]
    {
        let output = background_command("taskkill.exe")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output()
            .map_err(|e| format!("无法停止隧道进程树: {e}"))?;
        if !output.status.success() {
            return Err(safe_command_error(&output));
        }
    }
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return Ok(()),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(120)),
            Ok(None) => break,
            Err(error) => return Err(format!("检查隧道退出状态失败: {error}")),
        }
    }
    #[cfg(unix)]
    unsafe {
        let _ = libc::kill(-(pid as i32), libc::SIGKILL);
    }
    child.kill().map_err(|e| format!("强制停止隧道失败: {e}"))?;
    child.wait().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_bootstrap(app: AppHandle) -> Result<Bootstrap, String> {
    let (config, logs) = app_dirs(&app)?;
    let profiles = load_profiles(&config)?;
    let settings = load_settings(&config)?;
    Ok(Bootstrap {
        platform: std::env::consts::OS.to_string(),
        architecture: std::env::consts::ARCH.to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        worker_version: env!("DC_WORKER_VERSION").to_string(),
        git_commit: option_env!("DC_GIT_COMMIT").unwrap_or("unknown").to_string(),
        build_timestamp: option_env!("DC_BUILD_TIMESTAMP").unwrap_or("unknown").to_string(),
        config_dir: config.to_string_lossy().to_string(),
        logs_dir: logs.to_string_lossy().to_string(),
        profiles,
        settings,
        expected_tools: EXPECTED_TOOLS.iter().map(|name| (*name).to_string()).collect(),
    })
}

#[tauri::command(async)]
pub fn save_profile(app: AppHandle, state: State<'_, ManagerState>, input: ProfileInput) -> Result<Profile, String> {
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    if let Some(id) = &input.id {
        find_profile(&app, id)?;
        let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
        reap_finished(&mut processes);
        if processes.contains_key(id) || state.recovery.lock().map_err(|e| e.to_string())?.contains_key(id) { return Err("请先停止该隧道及自动恢复再修改配置".into()); }
    }
    if input.name.trim().is_empty() || input.name.len() > 80 {
        return Err("配置名称需要为 1–80 个字符".to_string());
    }
    if !validate_tunnel_id(&input.tunnel_id) {
        return Err("Tunnel ID 格式无效".to_string());
    }
    let root = validate_profile_root(&input.project_root)?;
    let (config, _) = app_dirs(&app)?;
    let mut profiles = load_profiles(&config)?;
    if profiles.iter().any(|p| p.tunnel_id == input.tunnel_id && Some(p.id.as_str()) != input.id.as_deref()) {
        return Err("此 Tunnel ID 已有配置".into());
    }
    let now = Utc::now().to_rfc3339();
    let existing = input.id.as_deref().and_then(|id| profiles.iter().find(|item| item.id == id));
    let profile = Profile {
        id: existing.map(|item| item.id.clone()).unwrap_or_else(|| Uuid::new_v4().to_string()),
        name: input.name.trim().to_string(),
        tunnel_id: input.tunnel_id,
        project_root: root.to_string_lossy().to_string(),
        tunnel_client_path: input.tunnel_client_path.filter(|value| !value.trim().is_empty()),
        node_path: input.node_path.filter(|value| !value.trim().is_empty()),
        auto_restart: input.auto_restart,
        created_at: existing.map(|item| item.created_at.clone()).unwrap_or_else(|| now.clone()),
        updated_at: now,
    };
    if let Some(index) = profiles.iter().position(|item| item.id == profile.id) {
        profiles[index] = profile.clone();
    } else {
        profiles.push(profile.clone());
    }
    write_json(&profiles_path(&config), &profiles)?;
    Ok(profile)
}

#[tauri::command(async)]
pub fn delete_profile(app: AppHandle, state: State<'_, ManagerState>, profile_id: String) -> Result<(), String> {
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    find_profile(&app, &profile_id)?;
    let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
    reap_finished(&mut processes);
    if processes.contains_key(&profile_id) || state.recovery.lock().map_err(|e| e.to_string())?.contains_key(&profile_id) {
        return Err("请先停止该配置启动的隧道，再删除配置".to_string());
    }
    let (config, _) = app_dirs(&app)?;
    let mut profiles = load_profiles(&config)?;
    profiles.retain(|profile| profile.id != profile_id);
    write_json(&profiles_path(&config), &profiles)?;
    let yaml = config.join("profiles").join(format!("{profile_id}.yaml"));
    let _ = fs::remove_file(yaml);
    let _ = fs::remove_file(config.join("profiles").join(format!("{profile_id}-credentials.yaml")));
    Ok(())
}

#[tauri::command(async)]
pub fn save_settings(app: AppHandle, state: State<'_, ManagerState>, settings: Settings) -> Result<Settings, String> {
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    let root = validate_profile_root(&settings.default_project_root)?;
    if !["info", "debug", "warn", "error"].contains(&settings.log_level.as_str()) {
        return Err("日志级别无效".to_string());
    }
    let normalized = Settings {
        default_project_root: root.canonicalize().unwrap_or(root).to_string_lossy().to_string(),
        node_path: if settings.node_path.trim().is_empty() { "node".to_string() } else { settings.node_path },
        tunnel_client_path: settings.tunnel_client_path,
        log_level: settings.log_level,
        run_as_admin: settings.run_as_admin,
    };
    let (config, _) = app_dirs(&app)?;
    write_json(&settings_path(&config), &normalized)?;
    Ok(normalized)
}

#[tauri::command(async)]
pub fn discover_tunnels(app: AppHandle, state: State<'_, ManagerState>, profile_id: Option<String>) -> Result<Vec<TunnelInstance>, String> {
    let (config, _) = app_dirs(&app)?;
    let settings = load_settings(&config)?;
    let root = if let Some(id) = profile_id.as_deref() {
        find_profile(&app, id)?.project_root
    } else {
        settings.default_project_root.clone()
    };
    if root.trim().is_empty() { return Ok(Vec::new()); }
    let mut probe_profile = Profile {
        id: "discovery".to_string(),
        name: "Discovery".to_string(),
        tunnel_id: "tunnel_discovery".to_string(),
        project_root: root,
        tunnel_client_path: None,
        node_path: None,
        auto_restart: false,
        created_at: String::new(),
        updated_at: String::new(),
    };
    if let Some(id) = profile_id.as_deref() {
        let profile = find_profile(&app, id)?;
        probe_profile.tunnel_client_path = profile.tunnel_client_path;
        probe_profile.node_path = profile.node_path;
    }
    let output = run_diagnostic_command(&probe_profile, &settings, &["--list".to_string(), "--json".to_string()])?;
    if !output.status.success() {
        return Err(safe_command_error(&output));
    }
    let discovered: Vec<(u32, u16, Option<u32>, McpIdentity, Option<Value>)> = serde_json::from_slice::<Vec<Value>>(&output.stdout)
        .map_err(|e| format!("无法解析隧道发现结果: {e}"))?
        .into_iter()
        .map(|item| {
            let pid = item.get("pid").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok()).filter(|v| *v > 0).ok_or("诊断结果缺少有效 PID")?;
            let port = item.get("port").and_then(Value::as_u64).and_then(|v| u16::try_from(v).ok()).filter(|v| *v > 0).ok_or("诊断结果缺少有效端口")?;
            let parent = item.get("parent_pid").and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok()).filter(|v| *v > 0);
            let mcp: McpIdentity = serde_json::from_value(item.get("mcp").cloned().ok_or("诊断结果缺少 MCP 身份")?)
                .map_err(|e| e.to_string())?;
            Ok((pid, port, parent, mcp, item.get("transport").cloned()))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
    reap_finished(&mut processes);
    let instances = discovered
        .into_iter()
        .map(|(pid, port, parent, mcp, transport)| {
            let managed = processes.iter().find(|(_, process)| process.pid == pid || Some(process.pid) == parent);
            TunnelInstance {
                pid,
                port,
                mcp,
                transport,
                managed: managed.is_some(),
                profile_id: managed.map(|(id, _)| id.clone()),
                started_at: managed.map(|(_, process)| process.started_at.clone()),
            }
        })
        .collect();
    Ok(instances)
}

#[tauri::command(async)]
pub fn diagnose_tunnel(app: AppHandle, profile_id: String, pid: u32, port: u16) -> Result<Value, String> {
    let profile = find_profile(&app, &profile_id)?;
    let (config, _) = app_dirs(&app)?;
    let settings = load_settings(&config)?;
    let mut args = vec![
        "--port".to_string(),
        port.to_string(),
        "--pid".to_string(),
        pid.to_string(),
        "--max-poll-age".to_string(),
        "120".to_string(),
        "--expected-server".to_string(),
        "desktop-commander".to_string(),
        "--exact-tools".to_string(),
        "--json".to_string(),
    ];
    if let Ok(client) = client_for(&profile, &settings) {
        args.push("--client".to_string());
        args.push(client.to_string_lossy().to_string());
    }
    let output = run_diagnostic_command(&profile, &settings, &args)?;
    let parsed: Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| safe_command_error(&output))?;
    Ok(parsed)
}

#[tauri::command(async)]
pub fn get_credential_status(app: AppHandle, state: State<'_, ManagerState>, profile_id: String) -> Result<CredentialStatus, String> {
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    let profile = find_profile(&app, &profile_id)?;
    credential_status_inner(&app, &profile)
}

#[tauri::command(async)]
pub fn save_credential(app: AppHandle, state: State<'_, ManagerState>, profile_id: String, api_key: String) -> Result<CredentialStatus, String> {
    let api_key = Zeroizing::new(api_key);
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    if api_key.is_empty() || api_key.len() > 1280 || !api_key.bytes().all(|byte| (33..=126).contains(&byte)) {
        return Err("API Key 必须为 1–1280 位可打印 ASCII 字符，且不能包含空格".to_string());
    }
    let profile = find_profile(&app, &profile_id)?;
    #[cfg(target_os = "windows")]
    let action = "Save";
    #[cfg(not(target_os = "windows"))]
    let action = "save";
    let mut command = credential_command(&app, &profile, action)?;
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动系统凭据管理失败: {e}"))?;
    let write_result = if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(api_key.as_bytes()).and_then(|_| stdin.write_all(b"\n"))
    } else {
        Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "credential process stdin unavailable"))
    };
    drop(api_key);
    if let Err(error) = write_result {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("向系统凭据管理器传递密钥失败: {error}"));
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!("系统凭据保存失败，退出码 {:?}", output.status.code()));
    }
    let status = credential_status_inner(&app, &profile)?;
    if !status.saved {
        return Err("系统凭据库未能确认保存结果".to_string());
    }
    Ok(status)
}

#[tauri::command(async)]
pub fn delete_credential(app: AppHandle, state: State<'_, ManagerState>, profile_id: String) -> Result<CredentialStatus, String> {
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    let profile = find_profile(&app, &profile_id)?;
    #[cfg(target_os = "macos")]
    let action = "delete";
    #[cfg(target_os = "linux")]
    let action = "delete";
    #[cfg(target_os = "windows")]
    let action = "Delete";
    let mut command = credential_command(&app, &profile, action)?;
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let output = command.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(safe_command_error(&output));
    }
    credential_status_inner(&app, &profile)
}

#[tauri::command(async)]
pub fn start_tunnel(app: AppHandle, state: State<'_, ManagerState>, profile_id: String) -> Result<ManagedTunnelStatus, String> {
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    if state.shutting_down.load(Ordering::Acquire) { return Err("管理器正在退出".into()); }
    let profile = find_profile(&app, &profile_id)?;
    let status = start_tunnel_inner(&app, &state, &profile_id)?;
    let mut recovery = state.recovery.lock().map_err(|e| e.to_string())?;
    if profile.auto_restart { recovery.insert(profile_id, Recovery::new(Instant::now())); }
    else { recovery.remove(&profile_id); }
    Ok(status)
}

fn start_tunnel_inner(app: &AppHandle, state: &ManagerState, profile_id: &str) -> Result<ManagedTunnelStatus, String> {
    {
        let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
        if let Some(process) = processes.get_mut(profile_id) {
            if process.child.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Err("该配置启动的隧道已经在运行".to_string());
            }
            processes.remove(profile_id);
        }
    }
    let profile = find_profile(app, profile_id)?;
    let credential = credential_status_inner(app, &profile)?;
    if !credential.saved {
        return Err("请先在凭据管理中保存此 Tunnel ID 对应的 API Key".to_string());
    }
    let (config, logs) = app_dirs(app)?;
    let settings = load_settings(&config)?;
    let root = PathBuf::from(&profile.project_root);
    let client = client_for(&profile, &settings)?;
    let node = node_for(&profile, &settings)?;
    let script = if cfg!(target_os = "windows") {
        root.join("deploy/windows/start-windows-cloud-tunnel.ps1")
    } else if cfg!(target_os = "linux") {
        root.join("deploy/linux/linux-tunnel.mjs")
    } else {
        root.join("deploy/mac/start-mac-cloud-tunnel.command")
    };
    if !script.is_file() {
        return Err(format!("隧道启动脚本不存在 {}", script.display()));
    }
    let mut command = if cfg!(target_os = "windows") {
        let mut cmd = background_command("powershell.exe");
        cmd.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-File"])
            .arg(&script)
            .arg("-TunnelId")
            .arg(&profile.tunnel_id)
            .arg("-ProjectRoot")
            .arg(&profile.project_root)
            .arg("-NonInteractive");
        if settings.run_as_admin {
            cmd.arg("-RunAsAdmin");
        }
        cmd.arg("-TunnelClient").arg(&client).arg("-NodePath").arg(&node);
        cmd
    } else if cfg!(target_os = "linux") {
        let mut cmd = background_command(&node);
        cmd.arg(&script).arg("start").arg(&profile.tunnel_id);
        cmd.env("TUNNEL_CLIENT", &client).env_remove("NODE_OPTIONS");
        cmd
    } else {
        let profile_file = mac_profile_file(app, &profile, &settings)?;
        let mut cmd = background_command("/bin/zsh");
        cmd.arg(&script).arg(profile_file);
        cmd.env("TUNNEL_CLIENT", &client).env("DC_NODE_PATH", &node);
        cmd
    };
    command.current_dir(&root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for name in ["CONTROL_PLANE_API_KEY", "OPENAI_API_KEY", "OPENAI_ADMIN_KEY", "OPENAI_ACCESS_TOKEN"] { command.env_remove(name); }
    #[cfg(target_os = "macos")]
    apply_macos_system_proxy(&mut command);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().map_err(|e| format!("启动隧道失败: {e}"))?;
    let pid = child.id();
    let started_at = Utc::now().to_rfc3339();
    let log_path = logs.join(format!("{profile_id}.log"));
    if let Some(stdout) = child.stdout.take() {
        capture_stream(stdout, log_path.clone(), "OUT");
    }
    if let Some(stderr) = child.stderr.take() {
        capture_stream(stderr, log_path, "ERR");
    }
    state.processes.lock().map_err(|e| e.to_string())?.insert(
        profile_id.to_owned(),
        ManagedProcess { child, pid, started_at: started_at.clone() },
    );
    Ok(ManagedTunnelStatus { profile_id: profile_id.to_owned(), pid, started_at, running: true, recovering: false, restart_attempts: 0, restart_exhausted: false })
}

fn reap_finished(processes: &mut HashMap<String, ManagedProcess>) {
    processes.retain(|_, process| !matches!(process.child.try_wait(), Ok(Some(_))));
}

#[tauri::command(async)]
pub fn list_managed_tunnels(state: State<'_, ManagerState>) -> Result<Vec<ManagedTunnelStatus>, String> {
    let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
    reap_finished(&mut processes);
    let recovery = state.recovery.lock().map_err(|e| e.to_string())?;
    let mut result: Vec<_> = processes.iter().map(|(id, process)| ManagedTunnelStatus {
        profile_id: id.clone(), pid: process.pid, started_at: process.started_at.clone(), running: true,
        recovering: false, restart_attempts: recovery.get(id).map_or(0, |r| r.attempts), restart_exhausted: false,
    }).collect();
    result.extend(recovery.iter().filter(|(id, _)| !processes.contains_key(*id)).map(|(id, r)| ManagedTunnelStatus {
        profile_id: id.clone(), pid: 0, started_at: String::new(), running: false,
        recovering: !r.exhausted, restart_attempts: r.attempts, restart_exhausted: r.exhausted,
    }));
    Ok(result)
}

#[tauri::command(async)]
pub fn stop_tunnel(state: State<'_, ManagerState>, profile_id: String) -> Result<(), String> {
    validate_profile_id(&profile_id)?;
    let _guard = state.mutations.lock().map_err(|e| e.to_string())?;
    let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
    let had_recovery = state.recovery.lock().map_err(|e| e.to_string())?.remove(&profile_id).is_some();
    if let Some(process) = processes.get_mut(&profile_id) {
        if process.child.try_wait().map_err(|e| e.to_string())?.is_none() { stop_child(&mut process.child, process.pid)?; }
        processes.remove(&profile_id);
        return Ok(());
    }
    if had_recovery { return Ok(()); }
    Err("没有由管理软件启动的该隧道进程".into())
}

// Lock is automatically released by the OS on exit, including crashes. The file
// remains on disk intentionally; deleting a locked file can split lock ownership.
pub fn acquire_startup_state(identifier: &str) -> Result<Option<ManagerState>, String> {
    // Match Tauri's desktop PathResolver::app_config_dir without constructing
    // a WebView or entering an Objective-C event callback.
    let config = dirs::config_dir().ok_or("无法定位应用配置目录")?.join(identifier);
    fs::create_dir_all(&config).map_err(|e| e.to_string())?;
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(config.join("manager.lock")).map_err(|e| e.to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(Some(ManagerState { instance_lock: Mutex::new(Some(file)), ..Default::default() })),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(e) => Err(format!("无法获取管理器实例锁: {e}")),
    }
}

pub fn verify_startup_lock(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<ManagerState>();
    let guard = state.instance_lock.lock().map_err(|e| e.to_string())?;
    if guard.is_none() { return Err("管理器实例锁未持有".into()); }
    let expected = dirs::config_dir().ok_or("无法定位应用配置目录")?.join(&app.config().identifier);
    let (actual, _) = app_dirs(app)?;
    if expected != actual { return Err("配置目录与启动锁不一致".into()); }
    Ok(())
}

pub fn launch_supervisor(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(1));
        let state = app.state::<ManagerState>();
        if state.shutting_down.load(Ordering::Acquire) { break; }
        let Ok(_guard) = state.mutations.lock() else { break };
        if state.shutting_down.load(Ordering::Acquire) { break; }
        let due = {
            let Ok(mut processes) = state.processes.lock() else { break };
            reap_finished(&mut processes);
            let Ok(mut recovery) = state.recovery.lock() else { break };
            let now = Instant::now();
            recovery.iter_mut().filter_map(|(id, r)| {
                if processes.contains_key(id) { return None; }
                r.schedule(now);
                r.begin(now).then(|| id.clone())
            }).collect::<Vec<_>>()
        };
        for id in due {
            if state.shutting_down.load(Ordering::Acquire) { break; }
            if let Err(error) = start_tunnel_inner(&app, &state, &id) {
                if let Ok(path) = profile_log_path(&app, &id) { append_log(&path, "RECOVERY", &error); }
            }
        }
    });
}

pub fn shutdown_owned(app: &AppHandle) {
    let state = app.state::<ManagerState>();
    state.shutting_down.store(true, Ordering::Release);
    let Ok(_guard) = state.mutations.lock() else { return };
    if let Ok(mut recovery) = state.recovery.lock() { recovery.clear(); }
    if let Ok(mut processes) = state.processes.lock() {
        reap_finished(&mut processes);
        for (_, process) in processes.iter_mut() {
            let _ = stop_child(&mut process.child, process.pid);
        }
        reap_finished(&mut processes);
    };
}

fn log_priority(label: &str) -> Option<u8> {
    match label.to_ascii_lowercase().as_str() {
        "trace" | "debug" => Some(0),
        "info" => Some(1),
        "warn" | "warning" => Some(2),
        "error" | "fatal" => Some(3),
        _ => None,
    }
}

fn record_priority(line: &str) -> u8 {
    let Some((_, record)) = line.split_once(" [") else { return 1 };
    let Some((stream, message)) = record.split_once("] ") else { return 1 };
    let message = message.trim_start();
    if message.starts_with('{') {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(message) {
            if let Some(level) = value.get("level").and_then(|v| v.as_str()).and_then(log_priority) {
                return level;
            }
        }
    }
    let prefix = message.split_whitespace().next().unwrap_or("").trim_matches(&['[', ']', ':'][..]);
    log_priority(prefix).unwrap_or(match stream {
        "RECOVERY" => 3,
        "ERR" => 2,
        _ => 1,
    })
}

#[tauri::command(async)]
pub fn get_logs(app: AppHandle, profile_id: String, query: Option<String>) -> Result<Vec<String>, String> {
    let path = profile_log_path(&app, &profile_id)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let (config, _) = app_dirs(&app)?;
    let minimum = log_priority(&load_settings(&config)?.log_level).unwrap_or(1);
    let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let offset = size.saturating_sub(MAX_LOG_BYTES);
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(MAX_LOG_BYTES).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    drop(_guard);
    let contents = String::from_utf8_lossy(&bytes);
    let contents = if offset > 0 { contents.split_once('\n').map(|(_, rest)| rest).unwrap_or("") } else { &contents };
    let needle = query.unwrap_or_default().to_lowercase();
    let mut lines = contents
        .lines()
        .rev()
        .filter(|line| record_priority(line) >= minimum)
        .map(redact_sensitive)
        .filter(|line| needle.is_empty() || line.to_lowercase().contains(&needle))
        .take(1000)
        .collect::<Vec<_>>();
    lines.reverse();
    Ok(lines)
}

#[tauri::command(async)]
pub fn clear_logs(app: AppHandle, profile_id: String) -> Result<(), String> {
    let path = profile_log_path(&app, &profile_id)?;
    let _guard = LOG_LOCK.lock().map_err(|e| e.to_string())?;
    fs::write(&path, "").map_err(|e| e.to_string())?;
    let previous = path.with_extension("log.1");
    if previous.exists() { fs::remove_file(previous).map_err(|e| e.to_string())?; }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn log_display_honors_explicit_severity_and_stream_defaults() {
        assert_eq!(record_priority(r#"now [OUT] {"level":"debug"}"#), 0);
        assert_eq!(record_priority("now [OUT] process started"), 1);
        assert_eq!(record_priority("now [ERR] unstructured stderr"), 2);
        assert_eq!(record_priority("now [OUT] ERROR: failed"), 3);
        assert_eq!(record_priority("now [RECOVERY] retry failed"), 3);
    }

    #[test]
    fn macos_system_proxy_parser_respects_enabled_http_https_and_socks_fallback() {
        let output = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.2
  SOCKSEnable : 1
  SOCKSPort : 7892
  SOCKSProxy : 127.0.0.3
}
"#;
        let (http, https) = parse_scutil_proxy_output(output);
        assert_eq!(http.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(https.as_deref(), Some("http://127.0.0.2:7891"));

        let socks_only = "<dictionary> {\n  SOCKSEnable : 1\n  SOCKSPort : 7892\n  SOCKSProxy : 127.0.0.3\n}";
        let (http, https) = parse_scutil_proxy_output(socks_only);
        assert_eq!(http.as_deref(), Some("socks5h://127.0.0.3:7892"));
        assert_eq!(https.as_deref(), Some("socks5h://127.0.0.3:7892"));

        let disabled = "<dictionary> {\n  HTTPEnable : 0\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n}";
        assert_eq!(parse_scutil_proxy_output(disabled), (None, None));
    }

    #[test]
    fn credential_status_is_exact_and_fail_closed() {
        assert_eq!(parse_credential_status("An API key is saved for this tunnel.").unwrap(), true);
        assert_eq!(parse_credential_status("No API key is saved for this tunnel.").unwrap(), false);
        assert_eq!(parse_credential_status("No API key is saved in macOS Keychain for this tunnel.").unwrap(), false);
        assert!(parse_credential_status("unknown response").is_err());
        assert!(parse_credential_status("An API key is saved for this tunnel.\nNo API key is saved for this tunnel.").is_err());
    }
    #[test]
    fn profile_ids_cannot_escape_storage() {
        assert!(validate_profile_id(&Uuid::new_v4().to_string()).is_ok());
        for value in ["../settings", "/tmp/foo", "..", "a/b", "a\\b", ""] {
            assert!(validate_profile_id(value).is_err());
        }
    }
    #[test]
    fn sensitive_logs_are_suppressed_and_plain_text_preserved() {
        for line in ["{\"api_key\":\"fixture\"}", "Authorization: Bearer fixture", "error: sk-fixture", "OPENAI_ACCESS_TOKEN=fixture"] {
            assert!(!redact_sensitive(line).contains("fixture"));
        }
        assert_eq!(redact_sensitive("normal  log"), "normal  log");
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn mac_admin_worker_uses_private_askpass_wrapper_and_removes_it_when_disabled() {
        use std::os::unix::fs::PermissionsExt;

        let base = std::env::temp_dir().join(format!("dc-mac-admin-{}", Uuid::new_v4()));
        let root = base.join("project with spaces");
        let config = base.join("manager config");
        let askpass = root.join("deploy/mac/desktop-commander-askpass.sh");
        let profile_id = Uuid::new_v4().to_string();
        let node = PathBuf::from("/Applications/Node Runtime/bin/node");
        let entry = root.join("dist/index.js");
        let preload = root.join("dist/runtime/tunnel-worker-env.js");
        fs::create_dir_all(askpass.parent().unwrap()).unwrap();
        fs::create_dir_all(entry.parent().unwrap()).unwrap();
        fs::create_dir_all(preload.parent().unwrap()).unwrap();
        fs::write(&askpass, "#!/bin/sh\nexit 1\n").unwrap();
        fs::set_permissions(&askpass, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(&entry, "").unwrap();
        fs::write(&preload, "").unwrap();

        let command =
            mac_worker_command(&root, &config, &profile_id, &node, &entry, &preload, true).unwrap();
        let wrapper = config
            .join("profiles")
            .join(format!("{profile_id}-root-worker.sh"));
        let wrapper_text = fs::read_to_string(&wrapper).unwrap();
        assert_eq!(command, shell_quote(&wrapper.to_string_lossy()));
        assert!(wrapper_text.starts_with("#!/bin/sh\nset -eu\n"));
        assert!(!wrapper_text.contains("\\n"));
        let shell_syntax = Command::new("/bin/sh")
            .arg("-n")
            .arg(&wrapper)
            .status()
            .unwrap();
        assert!(shell_syntax.success(), "generated Root Worker wrapper must pass sh -n");
        assert!(wrapper_text.contains("sudo -A"));
        assert!(wrapper_text.contains("HOME=/var/root USER=root LOGNAME=root"));
        assert!(wrapper_text.contains("OPENAI_ACCESS_TOKEN"));
        assert!(wrapper_text.contains("desktop-commander-askpass.sh"));
        assert_eq!(
            fs::metadata(&wrapper).unwrap().permissions().mode() & 0o777,
            0o700
        );

        let normal =
            mac_worker_command(&root, &config, &profile_id, &node, &entry, &preload, false)
                .unwrap();
        assert!(normal.contains("/usr/bin/env"));
        assert!(!normal.contains("sudo"));
        assert!(!wrapper.exists());
        fs::remove_dir_all(base).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_admin_worker_fails_closed_when_askpass_is_missing() {
        let base = std::env::temp_dir().join(format!("dc-mac-admin-missing-{}", Uuid::new_v4()));
        let root = base.join("project");
        let config = base.join("config");
        fs::create_dir_all(&root).unwrap();
        let profile_id = Uuid::new_v4().to_string();
        let error = mac_worker_command(
            &root,
            &config,
            &profile_id,
            Path::new("/usr/bin/node"),
            &root.join("dist/index.js"),
            &root.join("dist/runtime/tunnel-worker-env.js"),
            true,
        )
        .unwrap_err();
        assert!(error.contains("授权脚本不存在"));
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn settings_default_is_usable() {
        let settings = Settings::default();
        assert_eq!(settings.node_path, "node");
        assert_eq!(settings.log_level, "info");
        assert!(!settings.run_as_admin);
    }

    #[test]
    fn legacy_settings_default_admin_mode_to_disabled() {
        let legacy = serde_json::json!({
            "defaultProjectRoot": "C:/fixture",
            "nodePath": "node",
            "tunnelClientPath": "",
            "logLevel": "info"
        });
        let settings: Settings = serde_json::from_value(legacy).unwrap();
        assert!(!settings.run_as_admin);
    }

    #[test]
    fn admin_mode_setting_round_trips() {
        let mut settings = Settings::default();
        settings.run_as_admin = true;
        let value = serde_json::to_value(&settings).unwrap();
        assert_eq!(value.get("runAsAdmin").and_then(Value::as_bool), Some(true));
        let restored: Settings = serde_json::from_value(value).unwrap();
        assert!(restored.run_as_admin);
    }
    #[test]
    fn atomic_json_and_duplicate_profiles() {
        let dir = std::env::temp_dir().join(format!("dc-manager-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = profiles_path(&dir);
        let profile = Profile { id: Uuid::new_v4().to_string(), tunnel_id: "tunnel_fixture".into(), ..Default::default() };
        write_json(&path, &vec![profile.clone()]).unwrap();
        assert_eq!(load_profiles(&dir).unwrap().len(), 1);
        write_json(&path, &vec![profile.clone(), profile]).unwrap();
        assert!(load_profiles(&dir).is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn log_rotation_is_bounded() {
        let dir = std::env::temp_dir().join(format!("dc-manager-log-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("fixture.log");
        fs::File::create(&path).unwrap().set_len(MAX_LOG_BYTES).unwrap();
        append_log(&path, "OUT", "new record");
        assert!(fs::metadata(&path).unwrap().len() < MAX_LOG_BYTES);
        assert_eq!(fs::metadata(path.with_extension("log.1")).unwrap().len(), MAX_LOG_BYTES);
        assert!(fs::read_to_string(&path).unwrap().contains("new record"));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn restart_backoff_is_bounded_and_resets_after_stability() {
        let mut now = Instant::now();
        let mut r = Recovery::new(now);
        for delay in [2, 4, 8, 16, 32] {
            r.schedule(now);
            assert!(!r.begin(now));
            now += Duration::from_secs(delay);
            assert!(r.begin(now));
        }
        r.schedule(now);
        assert!(r.exhausted);
        assert_eq!(r.attempts, 5);
        let mut r = Recovery::new(now);
        r.attempts = 4;
        r.schedule(now + STABLE_FOR);
        assert_eq!(r.attempts, 0);
    }
    #[test]
    fn os_file_lock_excludes_second_handle() {
        let path = std::env::temp_dir().join(format!("dc-manager-lock-{}", Uuid::new_v4()));
        let one = OpenOptions::new().read(true).write(true).create_new(true).open(&path).unwrap();
        let two = OpenOptions::new().read(true).write(true).open(&path).unwrap();
        one.try_lock().unwrap();
        assert!(two.try_lock().is_err());
        // macOS may retain the advisory lock while another descriptor for the
        // same file is still open in this process. Reacquire through a fresh
        // descriptor only after both old handles have been closed, matching
        // the Manager's real next-process startup path.
        drop(one);
        drop(two);
        let three = OpenOptions::new().read(true).write(true).open(&path).unwrap();
        three.try_lock().unwrap();
        drop(three);
        fs::remove_file(path).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn managed_stop_and_reap_fixture_children() {
        use std::os::unix::process::CommandExt;
        let mut child = background_command("/bin/sleep").arg("60").process_group(0).spawn().unwrap();
        let pid = child.id();
        stop_child(&mut child, pid).unwrap();
        assert!(child.try_wait().unwrap().is_some());
        let child = background_command("/usr/bin/true").spawn().unwrap();
        let pid = child.id();
        let mut processes = HashMap::from([("fixture".into(), ManagedProcess { child, pid, started_at: String::new() })]);
        for _ in 0..100 {
            reap_finished(&mut processes);
            if processes.is_empty() { break; }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(processes.is_empty());
    }

    #[test]
    fn oversized_line_is_discarded_and_stream_recovers() {
        let dir = std::env::temp_dir().join(format!("dc-manager-stream-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("fixture.log");
        let mut data = vec![b'x'; MAX_LOG_LINE * 4];
        data.extend_from_slice(b"\nnormal next line\n");
        drain_stream(data.as_slice(), &path, "OUT");
        let contents = fs::read_to_string(&path).unwrap();
        assert!(contents.contains("超长日志已省略"));
        assert!(contents.contains("normal next line"));
        assert!(contents.len() < 1024);
        fs::remove_dir_all(dir).unwrap();
    }
}

// Verify the actual child console window, not merely the command flags.
#[cfg(all(test, windows))]
mod background_process_tests {
    #[test]
    fn child_console_is_not_visible() {
        let script = r#"
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class DcConsoleFixture {
 [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
}
'@
$h=[DcConsoleFixture]::GetConsoleWindow()
if($h -ne [IntPtr]::Zero -and [DcConsoleFixture]::IsWindowVisible($h)){exit 9}
Write-Output 'NO_VISIBLE_CONSOLE'
"#;
        let result = super::background_command("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script])
            .output().unwrap();
        assert!(result.status.success(), "{:?}", result.status);
        assert!(String::from_utf8_lossy(&result.stdout).contains("NO_VISIBLE_CONSOLE"));
    }
}
