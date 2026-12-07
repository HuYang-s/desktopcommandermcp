export interface Profile {
  id: string;
  name: string;
  tunnelId: string;
  projectRoot: string;
  tunnelClientPath: string | null;
  nodePath: string | null;
  autoRestart: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Settings {
  defaultProjectRoot: string;
  nodePath: string;
  tunnelClientPath: string;
  logLevel: string;
  runAsAdmin: boolean;
}

export interface Bootstrap {
  platform: string;
  architecture: string;
  appVersion: string;
  workerVersion: string;
  gitCommit: string;
  buildTimestamp: string;
  configDir: string;
  logsDir: string;
  profiles: Profile[];
  settings: Settings;
  expectedTools: string[];
}

export interface McpIdentity {
  server: string | null;
  version?: string | null;
  version_ok?: boolean | null;
  initialized: boolean;
  identity_ok: boolean;
  tool_count: number | null;
  inventory_complete: boolean;
  exact_tool_names: boolean | null;
  tools_ok: boolean | null;
  failure: string | null;
  ok: boolean;
  error: string | null;
}

export interface TunnelInstance {
  pid: number;
  port: number;
  mcp: McpIdentity;
  transport?: { live: boolean; ready: boolean; poll_age_seconds: number | null; poll_fresh: boolean; ok: boolean; failures?: string[] } | null;
  managed: boolean;
  profileId: string | null;
  startedAt: string | null;
}

export interface CredentialStatus {
  saved: boolean;
  message: string;
}

export interface ManagedTunnelStatus {
  profileId: string;
  pid: number;
  startedAt: string;
  running: boolean;
  recovering: boolean;
  restartAttempts: number;
  restartExhausted: boolean;
}
