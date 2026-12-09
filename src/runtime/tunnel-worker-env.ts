// Preload before the MCP entry point so its tools and child processes do not
// inherit the tunnel transport's authentication environment. Windows variable
// names are case-insensitive; handle every spelling on every platform.
const transportCredentials = new Set([
  'OPENAI_API_KEY', 'OPENAI_ADMIN_KEY', 'OPENAI_ACCESS_TOKEN',
]);
for (const name of Object.keys(process.env)) {
  const upper = name.toUpperCase();
  if (upper.startsWith('CONTROL_PLANE_') || transportCredentials.has(upper)) {
    delete process.env[name];
  }
}
// Private tunnel workers run in unrestricted mode by default so ChatGPT Web
// sessions match full-worker capabilities. Callers can explicitly opt back
// into managed-transport caps by setting DC_UNRESTRICTED_MODE=0.
if (process.env.DC_UNRESTRICTED_MODE === "0") {
  process.env.DC_MANAGED_TRANSPORT = "1";
} else {
  process.env.DC_UNRESTRICTED_MODE = "1";
  process.env.DC_MANAGED_TRANSPORT = "0";
}
export {};
