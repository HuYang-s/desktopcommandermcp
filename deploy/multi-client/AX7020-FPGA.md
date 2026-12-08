# AX7020 FPGA tools for Gemini Web MCP

The AX7020 is exposed as a separate hardware capability, not as an unrestricted Desktop Commander shell device.

## Architecture

Gemini Web OAuth/MCP gateway (Mac, Streamable HTTP over the existing HTTPS Funnel)
-> authenticated `/ax7020/agent/{poll,result}` request queue
-> AX7020 PetaLinux outbound HTTPS agent
-> `parallelctl_m7p2.py` / M7P2 PL control API
-> J10/J11 GPIO, PWM, XADC and DMA input capture.

The AX7020 agent initiates outbound HTTPS only. No inbound SSH, HTTP, raw register or arbitrary shell endpoint is opened on the board. The gateway and agent authenticate each message with a per-device HMAC-SHA256 key, timestamp and one-use nonce. Tool calls are bounded, queued and audited without logging arguments or results.

## OAuth permission

AX7020 FPGA access is a separate opt-in OAuth permission. A client must have both the full Desktop Commander grant and the AX7020 FPGA checkbox enabled. Existing OAuth refresh grants do not acquire the new permission automatically; the client must be disconnected/re-authorized and explicitly select it.

## MCP tools

- `get_fpga_agent_status`
- `get_fpga_inventory`
- `get_fpga_status`
- `read_fpga_gpio`
- `write_fpga_gpio`
- `set_fpga_pwm`
- `stop_fpga_outputs`
- `get_fpga_xadc`
- `capture_fpga_inputs`

The pin map is sourced from `pinmap-per2.json`. Channels 35, 37, 51 and 54 remain quarantined pending board-level electrical review. Channel 66 remains a hardware-permit input and is never exposed as an ordinary GPIO output.

## Output policy

`mode=logical` runs a bounded PL task without enabling the physical pad. `mode=physical` requires the independent stable CH66 hardware permit and the existing task-scoped output lease/heartbeat. The M7P2 watchdog remains enabled. GPIO/PWM task duration is 1-3000 ms; PWM period is 20-20000 us. No indefinite output or raw register writes are exposed.

## Board service

The PetaLinux agent runs as the transient systemd service `ax7020-fpga-agent.service`, launched by the already-enabled `ax7020-pl-autoload.service` when `/home/root/pl-control/.fpga-agent-enabled` exists. The boot hook starts it after the M7P2 production profile and DMA overlay pass the existing boot checks; the transient service uses `Restart=always`. This avoids changing the read-only PetaLinux `/etc` mount. The agent runs as root because the existing M7P2 control API accesses PL MMIO and DMA sysfs; its command surface is restricted to the fixed operations above. The private board config is `/home/root/pl-control/ax7020-fpga-agent.json` (root-owned, mode 0600). The gateway config is `ax7020-agent.json` in the web gateway's private state directory (owned by the gateway user, mode 0600).

## Tests

Run:

```bash
npm run test:ax7020-fpga
```

The tests cover OAuth permission separation, Gemini-compatible tool schemas, HMAC authentication, nonce replay rejection, task queue dispatch, refresh-token persistence, reserved-pin rejection and fail-closed physical-output behavior.
