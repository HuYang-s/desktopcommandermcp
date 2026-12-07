import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Clock3,
  Command,
  Cpu,
  FileCheck2,
  FolderOpen,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  Network,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import type {
  Bootstrap,
  CredentialStatus,
  ManagedTunnelStatus,
  Profile,
  Settings,
  TunnelInstance,
} from "./types";

type Page = "dashboard" | "tunnels" | "diagnostics" | "credentials" | "logs" | "settings" | "clients";

const pageLabels: Record<Page, string> = {
  dashboard: "总览",
  tunnels: "隧道管理",
  diagnostics: "诊断中心",
  credentials: "凭据管理",
  logs: "运行日志",
  settings: "设置",
  clients: "AI 客户端",
};

const navItems: { id: Page; icon: typeof LayoutDashboard; label: string }[] = [
  { id: "dashboard", icon: LayoutDashboard, label: "总览" },
  { id: "tunnels", icon: Network, label: "隧道管理" },
  { id: "diagnostics", icon: Activity, label: "诊断中心" },
  { id: "credentials", icon: LockKeyhole, label: "凭据管理" },
  { id: "logs", icon: Terminal, label: "运行日志" },
  { id: "clients", icon: Command, label: "AI 客户端" },
  { id: "settings", icon: SettingsIcon, label: "设置" },
];

function platformLabel(platform?: string) {
  if (platform === "macos") return "macOS";
  if (platform === "windows") return "Windows";
  if (platform === "linux") return "Linux";
  return platform || "本机";
}

function errorText(error: unknown) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "操作失败";
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [instances, setInstances] = useState<TunnelInstance[]>([]);
  const [managedTunnels, setManagedTunnels] = useState<ManagedTunnelStatus[]>([]);
  const refreshVersion = useRef(0);
  const credentialVersion = useRef(0);
  const logsVersion = useRef(0);
  const [settingsDraft, setSettingsDraft] = useState<Settings | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [page, setPage] = useState<Page>("dashboard");
  const [windowVisible, setWindowVisible] = useState(!document.hidden);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<Profile | null>(null);
  const [profileName, setProfileName] = useState("本机 Desktop Commander");
  const [tunnelId, setTunnelId] = useState("");
  const [projectRoot, setProjectRoot] = useState("");
  const [clientPath, setClientPath] = useState("");
  const [nodePath, setNodePath] = useState("");
  const [autoRestart, setAutoRestart] = useState(false);
  const [credential, setCredential] = useState<CredentialStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [diagnostic, setDiagnostic] = useState<Record<string, unknown> | null>(null);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logQuery, setLogQuery] = useState("");

  // Only a clean dashboard may be discarded. Never destroy a window
  // containing a profile editor, credential input, dirty settings, or an
  // active user operation. Backend tunnel supervision is independent.
  const canHibernate = Boolean(bootstrap && settingsDraft && page === "dashboard" &&
    !busy && !refreshing && !editorOpen && !apiKey &&
    JSON.stringify(settingsDraft) === JSON.stringify(bootstrap.settings) &&
    selectedProfileId === (bootstrap.profiles[0]?.id || ""));
  useEffect(() => {
    void invoke("set_window_idle_for_hibernate", { idle: canHibernate }).catch(() => {});
  }, [canHibernate]);

  const selectedProfile = useMemo(
    () => bootstrap?.profiles.find((profile) => profile.id === selectedProfileId) ?? null,
    [bootstrap, selectedProfileId],
  );

  const loadBootstrap = useCallback(async () => {
    const result = await invoke<Bootstrap>("get_bootstrap");
    setBootstrap(result);
    setSelectedProfileId((current) => result.profiles.some((p) => p.id === current) ? current : result.profiles[0]?.id || "");
    setSettingsDraft((current) => current ?? result.settings);
  }, []);

  const refreshInstances = useCallback(async (profileId?: string) => {
    const version = ++refreshVersion.current;
    const [managed, discovered] = await Promise.allSettled([
      invoke<ManagedTunnelStatus[]>("list_managed_tunnels"),
      invoke<TunnelInstance[]>("discover_tunnels", { profileId: profileId || selectedProfileId || null }),
    ]);
    if (version !== refreshVersion.current) return;
    if (managed.status === "fulfilled") setManagedTunnels(managed.value);
    else throw managed.reason;
    if (discovered.status === "fulfilled") setInstances(discovered.value);
    else { setInstances([]); throw discovered.reason; }
  }, [selectedProfileId]);

  const refreshAll = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setBusy(true);
    setError("");
    try {
      await loadBootstrap();
      await refreshInstances();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
      setRefreshing(false);
    }
  }, [loadBootstrap, refreshInstances]);

  const refreshCredential = useCallback(async (profileId: string) => {
    const version = ++credentialVersion.current;
    setCredential(null);
    if (!profileId) return;
    try {
      const result = await invoke<CredentialStatus>("get_credential_status", { profileId });
      if (version === credentialVersion.current) setCredential(result);
    } catch (caught) {
      if (version === credentialVersion.current) setError(errorText(caught));
    }
  }, []);

  const refreshLogs = useCallback(async (profileId: string, query = "") => {
    const version = ++logsVersion.current;
    if (!profileId) { setLogLines([]); return; }
    try {
      const result = await invoke<string[]>("get_logs", { profileId, query: query || null });
      if (version === logsVersion.current) setLogLines(result);
    } catch (caught) {
      if (version === logsVersion.current) setError(errorText(caught));
    }
  }, []);

  // Native tray hide/show is authoritative when the platform does not emit
  // document.visibilitychange for a hidden native window.
  useEffect(() => {
    let disposed = false;
    const visibilityChanged = () => setWindowVisible(!document.hidden);
    document.addEventListener("visibilitychange", visibilityChanged);
    const unsubscribe = listen<boolean>("manager-window-visible", (event) => {
      if (!disposed) setWindowVisible(event.payload);
    });
    void unsubscribe.catch(() => {});
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", visibilityChanged);
      void unsubscribe.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  useEffect(() => { void refreshAll(); }, [refreshAll]);

  useEffect(() => {
    setApiKey("");
    setShowKey(false);
    setDiagnostic(null);
    setLogLines([]);
    void refreshCredential(selectedProfileId);
    return () => { credentialVersion.current++; };
  }, [selectedProfileId, refreshCredential]);

  useEffect(() => {
    if (!windowVisible || page !== "logs" || !selectedProfileId) {
      logsVersion.current++;
      setLogLines((current) => current.length ? [] : current);
      return;
    }
    const timer = window.setTimeout(() => { void refreshLogs(selectedProfileId, logQuery); }, 200);
    return () => { window.clearTimeout(timer); logsVersion.current++; };
  }, [windowVisible, page, selectedProfileId, refreshLogs, logQuery]);

  useEffect(() => {
    if (!windowVisible) return;
    let cancelled = false;
    let timer: number;
    const tick = async () => {
      try { await refreshInstances(); }
      catch (caught) { if (!cancelled) setError(errorText(caught)); }
      finally { if (!cancelled) timer = window.setTimeout(tick, 15000); }
    };
    timer = window.setTimeout(tick, 15000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [windowVisible, refreshInstances]);

  useEffect(() => {
    if (!windowVisible || page !== "logs" || !selectedProfileId) return;
    let cancelled = false;
    let timer: number;
    const tick = async () => {
      await refreshLogs(selectedProfileId, logQuery);
      if (!cancelled) timer = window.setTimeout(tick, 3000);
    };
    timer = window.setTimeout(tick, 3000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [windowVisible, page, selectedProfileId, logQuery, refreshLogs]);

  function openNewProfile() {
    setEditingProfile(null);
    setProfileName("本机 Desktop Commander");
    setTunnelId("");
    setProjectRoot(bootstrap?.settings.defaultProjectRoot ?? "");
    setClientPath(bootstrap?.settings.tunnelClientPath ?? "");
    setNodePath(bootstrap?.settings.nodePath ?? "node");
    setAutoRestart(false);
    setEditorOpen(true);
  }

  function openEditProfile(profile: Profile) {
    setEditingProfile(profile);
    setProfileName(profile.name);
    setTunnelId(profile.tunnelId);
    setProjectRoot(profile.projectRoot);
    setClientPath(profile.tunnelClientPath ?? "");
    setNodePath(profile.nodePath ?? "");
    setAutoRestart(profile.autoRestart);
    setEditorOpen(true);
  }

  async function saveProfile() {
    setBusy(true);
    setError("");
    try {
      const saved = await invoke<Profile>("save_profile", {
        input: {
          id: editingProfile?.id ?? null,
          name: profileName,
          tunnelId,
          projectRoot,
          tunnelClientPath: clientPath || null,
          nodePath: nodePath || null,
          autoRestart,
        },
      });
      await loadBootstrap();
      setSelectedProfileId(saved.id);
      setEditorOpen(false);
      setNotice("隧道配置已保存");
      await refreshInstances(saved.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function removeProfile(profile: Profile) {
    if (!window.confirm("删除配置“" + profile.name + "”？系统凭据会保留，需要时可单独删除。")) return;
    setBusy(true);
    try {
      await invoke("delete_profile", { profileId: profile.id });
      await loadBootstrap();
      setSelectedProfileId((current) => current === profile.id ? "" : current);
      setNotice("配置已删除");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings() {
    if (!bootstrap || !settingsDraft) return;
    setBusy(true);
    try {
      const saved = await invoke<Settings>("save_settings", { settings: settingsDraft });
      setBootstrap({ ...bootstrap, settings: saved });
      setSettingsDraft(saved);
      setNotice("设置已保存");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function saveApiKey() {
    if (!selectedProfile || !apiKey) return;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<CredentialStatus>("save_credential", {
        profileId: selectedProfile.id,
        apiKey,
      });
      setCredential(result);
      setNotice("API Key 已保存到系统凭据库");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setApiKey("");
      setShowKey(false);
      setBusy(false);
    }
  }

  async function deleteApiKey() {
    if (!selectedProfile || !window.confirm("删除该 Tunnel ID 在系统凭据库中保存的 API Key？")) return;
    setBusy(true);
    try {
      const result = await invoke<CredentialStatus>("delete_credential", { profileId: selectedProfile.id });
      setCredential(result);
      setNotice("系统凭据已删除");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function startTunnel(profile: Profile) {
    setBusy(true);
    setError("");
    try {
      const result = await invoke<ManagedTunnelStatus>("start_tunnel", { profileId: profile.id });
      setNotice("隧道启动中，进程 PID " + result.pid);
      await refreshInstances(profile.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function stopTunnel(profile: Profile) {
    if (!window.confirm("停止由管理软件启动的隧道“" + profile.name + "”？")) return;
    setBusy(true);
    try {
      await invoke("stop_tunnel", { profileId: profile.id });
      setNotice("隧道已停止");
      await refreshInstances(profile.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function diagnose(instance: TunnelInstance) {
    if (!selectedProfile) {
      setError("请先添加或选择一个隧道配置");
      return;
    }
    setBusy(true);
    setDiagnostic(null);
    try {
      const result = await invoke<Record<string, unknown>>("diagnose_tunnel", {
        profileId: selectedProfile.id,
        pid: instance.pid,
        port: instance.port,
      });
      setDiagnostic(result);
      setPage("diagnostics");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function clearLogs() {
    if (!selectedProfile || !window.confirm("清空当前配置的运行日志？")) return;
    try {
      await invoke("clear_logs", { profileId: selectedProfile.id });
      setLogLines([]);
      setNotice("日志已清空");
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  function exportLogs() {
    if (!selectedProfile || logLines.length === 0) return;
    const safeName = selectedProfile.name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "desktop-commander";
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const blob = new Blob([logLines.join("\n") + "\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${safeName}-${timestamp}.log`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setNotice("日志文件已导出");
  }

  const healthyCount = instances.filter((instance) => instance.mcp.ok && instance.mcp.server === "desktop-commander" && instance.mcp.exact_tool_names === true).length;

  if (!bootstrap) {
    return (
      <div className="loading-screen">
        <div className="loading-mark"><Command size={28} /></div>
        <strong>Desktop Commander Manager</strong>
        <span>正在连接本机管理服务…</span>
        {error && <p className="loading-error">{error}</p>}
        <button className="button button-secondary" onClick={() => void refreshAll()}>重新连接</button>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><Command size={21} strokeWidth={2.3} /></div>
          <div><strong>Desktop Commander</strong><span>MANAGER</span></div>
        </div>
        <div className="workspace-label">工作空间</div>
        <nav className="main-nav">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} className={page === item.id ? "nav-item active" : "nav-item"} onClick={() => setPage(item.id)}>
                <Icon size={18} strokeWidth={1.9} />
                <span>{item.label}</span>
                {item.id === "tunnels" && instances.length > 0 && <small>{instances.length}</small>}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-connection">
          <div className="connection-icon"><Cpu size={17} /></div>
          <div><strong>{platformLabel(bootstrap.platform)}</strong><span>{bootstrap.architecture}</span></div>
          <span className="online-dot" />
        </div>
        <div className="sidebar-footer" title={`构建时间（Unix）：${bootstrap.buildTimestamp}`}>Manager v{bootstrap.appVersion} · Worker v{bootstrap.workerVersion}<small>Commit {bootstrap.gitCommit}</small></div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div><span className="eyebrow">DESKTOP COMMANDER / {page.toUpperCase()}</span><h1>{pageLabels[page]}</h1></div>
          <div className="topbar-actions">
            <div className="host-pill"><span className="online-dot" />本机服务</div>
            <button className="icon-button" title="刷新状态" onClick={() => void refreshAll(true)} disabled={refreshing || busy}>
              <RefreshCw size={17} className={refreshing ? "spin" : ""} />
            </button>
          </div>
        </header>

        {(error || notice) && (
          <div className={error ? "toast toast-error" : "toast toast-success"}>
            {error ? <AlertCircle size={17} /> : <CheckCircle2 size={17} />}
            <span>{error || notice}</span>
            <button onClick={() => { setError(""); setNotice(""); }}><X size={16} /></button>
          </div>
        )}

        <div className="content-area">
          {page === "dashboard" && (
            <>
              <section className="welcome-row">
                <div><h2>设备运行概况</h2><p>查看本机隧道、MCP 服务身份和工具完整性。</p></div>
                <button className="button button-primary" onClick={openNewProfile}><Plus size={16} />添加隧道配置</button>
              </section>
              <section className="hero-status">
                <div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" />
                <div className="hero-status-main">
                  <div className="hero-icon"><Network size={24} /></div>
                  <div><span className="hero-kicker">LOCAL CONNECTION</span><h2>{instances.length > 0 ? "发现本机隧道实例" : "等待隧道连接"}</h2><p>{platformLabel(bootstrap.platform)} · {bootstrap.architecture} · 自动刷新间隔 15 秒</p></div>
                </div>
                <div className="hero-status-side"><strong>{instances.length.toString().padStart(2, "0")}</strong><span>检测到的实例</span><div className="hero-status-line"><span className="online-dot" />本机诊断服务可用</div></div>
              </section>
              <section className="metric-grid">
                <MetricCard icon={Network} label="隧道实例" value={String(instances.length)} note="当前回环监听" />
                <MetricCard icon={ShieldCheck} label="Desktop Commander" value={String(healthyCount)} note="身份及精确工具清单通过" tone="green" />
                <MetricCard icon={Command} label="工具清单" value="25 / 25" note="预期工具名称" tone="blue" />
                <MetricCard icon={LockKeyhole} label="已保存凭据" value={credential?.saved ? "已保存" : "待配置"} note={selectedProfile?.name ?? "选择隧道配置"} tone={credential?.saved ? "green" : "amber"} />
              </section>
              <section className="dashboard-columns">
                <div className="panel-card instance-card">
                  <div className="section-heading"><div><h3>连接实例</h3><p>本机 tunnel-client 回环监听</p></div><button className="text-button" onClick={() => setPage("tunnels")}>管理隧道 <ChevronRight size={15} /></button></div>
                  {instances.length === 0 ? <EmptyState title="暂未发现运行中的隧道" detail="添加配置并保存 API Key 后，可以从隧道管理启动连接。" action="添加配置" onAction={openNewProfile} /> : (
                    <div className="instance-list">
                      {instances.map((instance) => <InstanceRow key={instance.pid + ":" + instance.port} instance={instance} onDiagnose={() => void diagnose(instance)} />)}
                    </div>
                  )}
                </div>
                <div className="panel-card quick-card">
                  <div className="section-heading"><div><h3>快速操作</h3><p>常用管理入口</p></div><Zap size={18} className="muted-icon" /></div>
                  <button className="quick-action" onClick={() => setPage("diagnostics")}><div className="quick-icon violet"><Activity size={17} /></div><span><strong>运行连接诊断</strong><small>检查服务身份、轮询和 25 个工具</small></span><ChevronRight size={17} /></button>
                  <button className="quick-action" onClick={() => setPage("credentials")}><div className="quick-icon amber"><KeyRound size={17} /></div><span><strong>管理 API Key</strong><small>使用系统凭据库安全保存</small></span><ChevronRight size={17} /></button>
                  <button className="quick-action" onClick={() => setPage("logs")}><div className="quick-icon blue"><Terminal size={17} /></div><span><strong>查看运行日志</strong><small>检索隧道启动和错误信息</small></span><ChevronRight size={17} /></button>
                </div>
              </section>
              <section className="notice-strip"><ShieldCheck size={18} /><div><strong>实例身份验证已启用</strong><span>只有由本管理器启动的进程会显示停止操作。其他 MCP 实例仅展示诊断信息。</span></div></section>
            </>
          )}

          {page === "tunnels" && (
            <>
              <section className="welcome-row"><div><h2>隧道配置</h2><p>为每台设备分别配置 Tunnel ID、项目目录和客户端路径。</p></div><button className="button button-primary" onClick={openNewProfile}><Plus size={16} />新建配置</button></section>
              {bootstrap.profiles.length === 0 ? <div className="panel-card"><EmptyState title="还没有隧道配置" detail="添加一条本机配置后，即可管理凭据、启动隧道和查看日志。" action="创建第一条配置" onAction={openNewProfile} /></div> : (
                <div className="profile-grid">
                  {bootstrap.profiles.map((profile) => {
                    const runtime = managedTunnels.find((item) => item.profileId === profile.id);
                    const running = runtime?.running;
                    const active = running || runtime?.recovering || runtime?.restartExhausted;
                    const ready = instances.some((item) => item.managed && item.profileId === profile.id && item.mcp.ok && item.mcp.exact_tool_names === true && item.transport?.ok === true);
                    const external = instances.some((item) => item.mcp.server === "desktop-commander" && !item.managed);
                    return (
                      <article className={selectedProfileId === profile.id ? "profile-card selected" : "profile-card"} key={profile.id}>
                        <div className="profile-card-top"><div className="profile-symbol"><Network size={19} /></div><span className={running ? "status-chip status-live" : "status-chip"}><span />{ready ? "MCP 就绪" : running ? "进程运行 / 待就绪" : runtime?.restartExhausted ? "恢复次数已用尽" : runtime?.recovering ? "等待自动恢复" : "已配置"}</span></div>
                        <h3>{profile.name}</h3><p className="profile-id">{profile.tunnelId}</p>
                        <div className="profile-meta"><span><FolderOpen size={14} />{profile.projectRoot}</span><span><Clock3 size={14} />更新于 {formatDate(profile.updatedAt)}</span><span>{profile.autoRestart ? "异常退出自动恢复 · 最多5次" : "自动恢复已关闭"}{runtime?.restartAttempts ? " · 已尝试 " + runtime.restartAttempts + " 次" : ""}</span></div>
                        <div className="profile-actions">
                          {active ? <button className="button button-danger-outline" onClick={() => void stopTunnel(profile)} disabled={busy}><Square size={14} />{runtime?.recovering || runtime?.restartExhausted ? "取消恢复" : "停止"}</button> : <button className="button button-primary" onClick={() => void startTunnel(profile)} disabled={busy || external}><Zap size={14} />启动隧道</button>}
                          <button className="button button-secondary" onClick={() => { setSelectedProfileId(profile.id); setPage("credentials"); }}><KeyRound size={14} />凭据</button>
                          <button className="icon-button small" title="编辑配置" onClick={() => openEditProfile(profile)}><SettingsIcon size={16} /></button>
                          <button className="icon-button small danger-icon" title="删除配置" onClick={() => void removeProfile(profile)}><Trash2 size={16} /></button>
                        </div>
                        {external && !running && <div className="inline-warning"><AlertCircle size={14} />检测到其他 Desktop Commander 实例，启动前请确认其来源。</div>}
                      </article>
                    );
                  })}
                </div>
              )}
              <div className="panel-card section-gap"><div className="section-heading"><div><h3>当前设备实例</h3><p>由系统进程和 MCP 健康接口联合发现</p></div><button className="button button-secondary" onClick={() => void refreshInstances()}><RefreshCw size={15} />刷新</button></div>{instances.length ? <div className="instance-list">{instances.map((instance) => <InstanceRow key={instance.pid + ":" + instance.port} instance={instance} onDiagnose={() => void diagnose(instance)} />)}</div> : <p className="muted-empty">没有检测到隧道监听。</p>}</div>
            </>
          )}

          {page === "diagnostics" && (
            <>
              <section className="welcome-row"><div><h2>连接诊断</h2><p>验证监听端口归属、MCP 身份、控制面轮询和完整工具名称。</p></div><button className="button button-secondary" onClick={() => void refreshInstances()}><RefreshCw size={15} />重新扫描</button></section>
              <div className="panel-card"><div className="section-heading"><div><h3>发现的隧道实例</h3><p>诊断目标身份为 desktop-commander 0.3.4</p></div><span className="count-badge">{instances.length} 个实例</span></div>
                {instances.length ? <div className="diagnostic-list">{instances.map((instance) => <div className="diagnostic-row" key={instance.pid + ":" + instance.port}><div className="diagnostic-status">{instance.mcp.ok && instance.mcp.server === "desktop-commander" ? <CheckCircle2 size={20} /> : <AlertCircle size={20} />}</div><div className="diagnostic-main"><strong>{instance.mcp.server || "未知 MCP 服务"}</strong><span>PID {instance.pid} · 127.0.0.1:{instance.port} · {instance.mcp.inventory_complete ? String(instance.mcp.tool_count) + " 个工具" : "工具清单未验证"}</span></div><span className={instance.managed ? "managed-label" : "external-label"}>{instance.managed ? "本管理器启动" : "外部实例"}</span><button className="button button-secondary" onClick={() => void diagnose(instance)} disabled={busy || !selectedProfile}><FileCheck2 size={15} />完整诊断</button></div>)}</div> : <EmptyState title="没有可诊断的隧道实例" detail="启动隧道后，系统会在此列出监听进程。" />}
              </div>
              <div className="panel-card section-gap"><div className="section-heading"><div><h3>诊断报告</h3><p>最近一次完整诊断结果</p></div>{diagnostic && <span className={diagnostic.diagnostic_ok === true ? "status-chip status-live" : "status-chip status-failed"}>{diagnostic.diagnostic_ok === true ? "通过" : "未通过"}</span>}</div>{diagnostic ? <pre className="json-report">{JSON.stringify(diagnostic, null, 2)}</pre> : <div className="diagnostic-placeholder"><Activity size={23} /><strong>尚未运行完整诊断</strong><span>选择上方实例并点击“完整诊断”。</span></div>}</div>
              <div className="panel-card section-gap"><div className="section-heading"><div><h3>Desktop Commander 工具清单</h3><p>精确匹配 25 个公开工具名称，忽略顺序</p></div><span className="tool-total">{bootstrap.expectedTools.length} 个预期工具</span></div><div className="tool-grid">{bootstrap.expectedTools.map((name) => <span className="tool-pill" key={name}>{name}</span>)}</div></div>
            </>
          )}

          {page === "credentials" && (
            <>
              <section className="welcome-row"><div><h2>系统凭据库</h2><p>API Key 按 Tunnel ID 隔离，保存到当前操作系统的凭据存储。</p></div><span className="secure-badge"><LockKeyhole size={15} />{bootstrap.platform === "linux" ? "本机权限保护（未加密）" : "本机加密存储"}</span></section>
              <div className="credential-layout">
                <div className="panel-card credential-card"><div className="credential-emblem"><KeyRound size={24} /></div><h3>隧道运行凭据</h3><p className="credential-copy">密钥通过本机安全接口写入系统凭据库。管理器不会将密钥写入隧道配置或日志。</p>
                  <label className="field-label">选择隧道配置</label><select className="field-input" value={selectedProfileId} onChange={(event) => setSelectedProfileId(event.target.value)}><option value="">请选择配置</option>{bootstrap.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · {profile.tunnelId}</option>)}</select>
                  {selectedProfile && <div className={credential?.saved ? "credential-state saved" : "credential-state missing"}>{credential?.saved ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}<div><strong>{credential?.saved ? "凭据已保存" : "尚未保存 API Key"}</strong><span>{credential?.message ?? "正在检查系统凭据库…"}</span></div></div>}
                  <label className="field-label">API Key</label><div className="secret-input-wrap"><input className="field-input secret-input" type={showKey ? "text" : "password"} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="粘贴新的 Tunnel Runtime API Key" autoComplete="new-password" /><button className="secret-toggle" onClick={() => setShowKey((value) => !value)} type="button">{showKey ? "隐藏" : "显示"}</button></div>
                  <div className="credential-actions"><button className="button button-primary" onClick={() => void saveApiKey()} disabled={!selectedProfile || !apiKey || busy}><LockKeyhole size={15} />保存到系统凭据库</button><button className="button button-danger-outline" onClick={() => void deleteApiKey()} disabled={!selectedProfile || !credential?.saved || busy}><Trash2 size={15} />删除</button></div>
                  <div className="field-hint">保存后输入框会立即清空。每个 Tunnel ID 独立保存，可随时更新或删除。</div>
                </div>
                <div className="credential-aside"><div className="panel-card"><div className="aside-icon green"><ShieldCheck size={20} /></div><h3>macOS</h3><p>使用 Keychain 的 Generic Password 项目，服务名为 com.desktopcommandermcp.tunnel。</p></div><div className="panel-card"><div className="aside-icon blue"><LockKeyhole size={20} /></div><h3>Windows</h3><p>使用 Windows Credential Manager 的 Generic Credential，按 Tunnel ID 分别存储。</p></div><div className="panel-card"><div className="aside-icon blue"><LockKeyhole size={20} /></div><h3>Linux</h3><p>使用独立用户的 0700 目录和 0600 凭据文件。文件未加密，请使用磁盘加密及专用账号。</p></div><div className="notice-strip compact"><CircleHelp size={17} /><div><strong>密钥轮换</strong><span>历史聊天中曾出现过 API Key。请先在服务端轮换，再在此保存新密钥。</span></div></div></div>
              </div>
            </>
          )}

          {page === "logs" && (
            <>
              <section className="welcome-row"><div><h2>运行日志</h2><p>按隧道配置查看启动输出和错误信息，敏感字段会进行脱敏。</p></div><button className="button button-danger-outline" onClick={() => void clearLogs()} disabled={!selectedProfile}><Trash2 size={15} />清空日志</button></section>
              <div className="panel-card log-card"><div className="log-toolbar"><select className="field-input log-select" value={selectedProfileId} onChange={(event) => setSelectedProfileId(event.target.value)}><option value="">选择隧道配置</option>{bootstrap.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select><div className="search-input"><Search size={16} /><input value={logQuery} onChange={(event) => setLogQuery(event.target.value)} placeholder="搜索日志内容…" /></div><button className="button button-secondary" onClick={exportLogs} disabled={logLines.length === 0}><ArrowDownToLine size={15} />导出</button><button className="icon-button" onClick={() => void refreshLogs(selectedProfileId, logQuery)}><RefreshCw size={16} /></button></div><div className="log-output">{logLines.length ? logLines.map((line, index) => <div className="log-line" key={index}><span>{line.slice(0, 24)}</span><code>{line.slice(25)}</code></div>) : <div className="diagnostic-placeholder"><Terminal size={22} /><strong>暂无日志</strong><span>由管理器启动的隧道日志会显示在这里。</span></div>}</div><div className="log-footer"><span>{logLines.length} 条记录 · 最多显示最近 1000 条匹配记录</span><span>自动脱敏</span></div></div>
            </>
          )}

          {page === "clients" && (
            <>
              <section className="welcome-row"><div><h2>多 AI 客户端连接</h2><p>本机标准 MCP 与 OpenAI 隧道并行，不共享平台凭据。</p></div></section>
              <div className="panel-card settings-card">
                <h3>ChatGPT</h3><p>使用原来的隧道管理页面和 OpenAI 凭据。</p>
                <button className="button button-secondary" onClick={() => setPage("tunnels")}>管理 ChatGPT 隧道</button>
              </div>
              <div className="panel-card settings-card">
                <h3>Claude Desktop / Claude Code / Gemini CLI / 其他本机 MCP 客户端</h3>
                <p>在本机项目目录运行以下命令生成 stdio 配置，将 mcpServers 中的 desktop-commander-local 条目合并到客户端配置。使用本机账户权限，不要开启跳过工具确认。</p>
                <div className="path-block"><span>项目目录</span><code>{selectedProfile?.projectRoot || bootstrap.settings.defaultProjectRoot || "请先设置项目目录"}</code></div>
                <div className="path-block"><span>生成配置命令（在项目根目录运行）</span><code>node deploy/multi-client/local-config.mjs</code></div>
                <p>Claude Code 和 Gemini CLI 可使用各自的 mcp add 命令注册，详细说明见 deploy/multi-client/README.md。</p>
              </div>
              <div className="panel-card settings-card">
                <h3>Claude / Gemini 网页版 · 多设备接入</h3>
                <p>网页接入层支持 OAuth 发现、动态客户端注册、PKCE、一次性配对、加密持久化及撤销授权。配置私网设备代理后，可发现 Mac / Windows 在线状态、系统硬件摘要，并按设备读取、搜索专门共享目录。高级模式支持实时性能、进程和软件清单，以及本机审批的目录创建、文本复制和诊断报告。扩展授权可启用二进制文件分块读取、审批复制、撤销待办与操作历史；旧授权权限不变。独立可选任务和桌面权限支持受控诊断子进程、取消任务、跨设备文本复制、打开共享文件夹/计算器与本机审批截图。本机审批入口升级为控制中心，支持待办、执行中、历史筛选及本机主动取消任务。新增本机应用识别与激活、固定诊断任务模板创建。文本写入须在目标电脑本机审批；不开放任意终端命令。公网 HTTPS、后台服务与本机审批入口按部署指南配置。</p><div className="path-block"><span>部署指南（项目目录）</span><code>deploy/multi-client/WEB-CONNECTORS.md</code></div><div className="path-block"><span>本机 OAuth 网关启动命令（需先配置环境）</span><code>node deploy/multi-client/web-gateway.mjs</code></div>
              </div>
            </>
          )}

          {page === "settings" && (
            <>
              <section className="welcome-row"><div><h2>管理器设置</h2><p>配置本机项目目录、运行时和默认日志行为。</p></div><button className="button button-primary" onClick={() => void saveSettings()} disabled={busy}><Check size={16} />保存设置</button></section>
              <div className="settings-layout"><div className="panel-card settings-card"><div className="section-heading"><div><h3>运行环境</h3><p>Desktop Commander MCP 项目和依赖路径</p></div><Cpu size={18} className="muted-icon" /></div><label className="field-label">默认项目目录</label><input className="field-input" value={settingsDraft?.defaultProjectRoot ?? ""} onChange={(event) => setSettingsDraft((d) => d ? { ...d, defaultProjectRoot: event.target.value } : d)} placeholder="/path/to/desktopcommandermcp" /><div className="field-hint">目录中需要包含 deploy/check-tunnel-health.mjs 和 dist/index.js。</div><label className="field-label">Node.js 可执行文件</label><input className="field-input" value={settingsDraft?.nodePath ?? ""} onChange={(event) => setSettingsDraft((d) => d ? { ...d, nodePath: event.target.value } : d)} placeholder="node 或绝对路径" /><label className="field-label">OpenAI Tunnel Client 路径</label><input className="field-input" value={settingsDraft?.tunnelClientPath ?? ""} onChange={(event) => setSettingsDraft((d) => d ? { ...d, tunnelClientPath: event.target.value } : d)} placeholder="留空时自动查找项目旁的官方客户端" />{bootstrap.platform === "windows" && (
                <>
                  <label className="field-label">
                    <input
                      type="checkbox"
                      checked={settingsDraft?.runAsAdmin ?? false}
                      onChange={(event) => setSettingsDraft((d) => d ? { ...d, runAsAdmin: event.target.checked } : d)}
                    />
                    以管理员权限运行 MCP Worker
                  </label>
                  <div className="field-hint">启用后仅 MCP Worker 通过 gsudo 提权；管理器和 Tunnel Client 仍以当前用户运行。首次提权或授权缓存失效时，Windows 可能要求确认。请仅对可信项目启用。</div>
                </>
              )}
              {bootstrap.platform === "macos" && (
                <>
                  <label className="field-label">
                    <input
                      type="checkbox"
                      checked={settingsDraft?.runAsAdmin ?? false}
                      onChange={(event) => setSettingsDraft((d) => d ? { ...d, runAsAdmin: event.target.checked } : d)}
                    />
                    以 Root 权限运行 MCP Worker
                  </label>
                  <div className="field-hint">仅 MCP Worker 通过 macOS sudo 提权；管理器和 Tunnel Client 仍以当前用户运行。需要授权时会弹出系统密码输入框，密码不会保存；授权缓存有效期遵循 macOS sudo 系统策略。Root Worker 可访问系统级文件、进程和配置，请仅对可信项目启用。</div>
                </>
              )}
              <label className="field-label">日志面板最低显示级别</label><select className="field-input" value={settingsDraft?.logLevel ?? "info"} onChange={(event) => setSettingsDraft((d) => d ? { ...d, logLevel: event.target.value } : d)}><option value="info">Info</option><option value="debug">Debug</option><option value="warn">Warn</option><option value="error">Error</option></select></div><div className="panel-card settings-card"><div className="section-heading"><div><h3>本地存储位置</h3><p>管理器配置与运行日志保存在当前用户目录</p></div><FolderOpen size={18} className="muted-icon" /></div><div className="path-block"><span>配置目录</span><code>{bootstrap.configDir}</code></div><div className="path-block"><span>日志目录</span><code>{bootstrap.logsDir}</code></div><div className="settings-note"><ShieldCheck size={17} /><span>API Key 由操作系统凭据库管理，不保存在上述目录。</span></div></div></div>
            </>
          )}
        </div>
      </main>

      {editorOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditorOpen(false); }}>
          <div className="modal-card"><div className="modal-heading"><div><span className="eyebrow">TUNNEL PROFILE</span><h2>{editingProfile ? "编辑隧道配置" : "添加隧道配置"}</h2></div><button className="icon-button" onClick={() => setEditorOpen(false)}><X size={18} /></button></div><label className="field-label">配置名称</label><input className="field-input" value={profileName} onChange={(event) => setProfileName(event.target.value)} placeholder="例如 MacBook Pro" /><label className="field-label">Tunnel ID</label><input className="field-input" value={tunnelId} onChange={(event) => setTunnelId(event.target.value)} placeholder="tunnel_xxxxxxxxxxxxx" spellCheck={false} /><label className="field-label">Desktop Commander 项目目录</label><input className="field-input" value={projectRoot} onChange={(event) => setProjectRoot(event.target.value)} placeholder="/path/to/desktopcommandermcp" /><label className="field-label">Tunnel Client 路径 <span>可选</span></label><input className="field-input" value={clientPath} onChange={(event) => setClientPath(event.target.value)} placeholder="自动查找官方客户端" /><label className="field-label">Node.js 路径 <span>可选</span></label><input className="field-input" value={nodePath} onChange={(event) => setNodePath(event.target.value)} placeholder="node" /><label className="field-label"><input type="checkbox" checked={autoRestart} onChange={(event) => setAutoRestart(event.target.checked)} /> 管理器运行期间，异常退出后自动恢复（最多5次）</label><div className="modal-note"><ShieldCheck size={16} />API Key 单独保存；关闭窗口仅保留系统托盘图标，点击图标可重新打开。明确退出管理器才会停止自管隧道。</div><div className="modal-actions"><button className="button button-secondary" onClick={() => setEditorOpen(false)}>取消</button><button className="button button-primary" onClick={() => void saveProfile()} disabled={busy || !profileName.trim() || !tunnelId.trim() || !projectRoot.trim()}>{busy ? "保存中…" : "保存配置"}<ChevronRight size={16} /></button></div></div>
        </div>
      )}
    </div>
  );
}

function MetricCard({ icon: Icon, label, value, note, tone = "neutral" }: { icon: typeof LayoutDashboard; label: string; value: string; note: string; tone?: string }) {
  return <div className="metric-card"><div className={"metric-icon " + tone}><Icon size={18} /></div><span className="metric-label">{label}</span><strong>{value}</strong><small>{note}</small></div>;
}

function InstanceRow({ instance, onDiagnose }: { instance: TunnelInstance; onDiagnose: () => void }) {
  const isTarget = instance.mcp.server === "desktop-commander";
  const versionFailed = instance.mcp.version_ok === false;
  const healthy = isTarget && instance.mcp.ok && instance.transport?.ok === true && !versionFailed;
  const transportFailures = instance.transport?.failures ?? [];
  const statusLabel = !instance.mcp.server ? (instance.mcp.failure === "mcp_not_initialized" ? "MCP 未初始化" : "MCP 身份未确认")
    : !isTarget ? "外部实例"
    : versionFailed ? (instance.mcp.version ? "版本不一致" : "版本未上报")
    : instance.mcp.failure === "tool_inventory_unverified" ? "工具清单未验证"
    : instance.mcp.failure === "unexpected_tool_count" || instance.mcp.failure === "unexpected_tool_names" ? "工具清单不匹配"
    : instance.mcp.failure === "mcp_not_initialized" ? "MCP 未初始化"
    : transportFailures.includes("liveness_failed") ? "存活探测失败"
    : transportFailures.includes("readiness_failed") ? "通道未就绪"
    : transportFailures.includes("metrics_unavailable") ? "轮询指标不可读"
    : transportFailures.includes("poll_timestamp_unverified") ? "轮询时间未验证"
    : transportFailures.includes("poll_stale") ? "控制通道轮询过期"
    : instance.transport?.ok === false ? "传输异常"
    : healthy ? "健康" : "待诊断";
  return <div className="instance-row"><div className={isTarget ? "instance-symbol target" : "instance-symbol"}>{isTarget ? <Command size={17} /> : <Terminal size={17} />}</div><div className="instance-main"><strong>{instance.mcp.server || "未知 MCP 服务"}</strong><span>PID {instance.pid} <i /> 127.0.0.1:{instance.port}{instance.mcp.version ? " · Worker v" + instance.mcp.version : " · Worker 版本未上报"}{instance.transport?.poll_age_seconds != null ? " · 最近轮询 " + instance.transport.poll_age_seconds + "秒前" : ""}</span></div><span className={healthy ? "status-chip status-live" : "status-chip status-muted"}><span />{statusLabel}</span><button className="text-button" onClick={onDiagnose}>诊断 <ChevronRight size={14} /></button></div>;
}

function EmptyState({ title, detail, action, onAction }: { title: string; detail: string; action?: string; onAction?: () => void }) {
  return <div className="empty-state"><div className="empty-icon"><Network size={22} /></div><strong>{title}</strong><span>{detail}</span>{action && onAction && <button className="button button-secondary" onClick={onAction}><Plus size={15} />{action}</button>}</div>;
}

export default App;
