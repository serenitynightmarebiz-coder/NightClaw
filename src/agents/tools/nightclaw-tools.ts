import { Type } from "typebox";
import path from "node:path";
import { loadConfig } from "../../config/config.js";
import { resolveStateDir } from "../../config/paths.js";
import { runExec } from "../../process/exec.js";
import { resolveNightclawInstallRoot } from "../../cli/gateway-cli/nightclaw-boot-guard.js";
import {
  assertNightclawChangeAllowed,
  publishNightclawRelease,
  readNightclawCurrentRelease,
  rollbackNightclawRelease,
} from "../../update/nightclaw-release.js";
import { createNightclawRemoteDeps } from "../../infra/nightclaw-remote-runtime.js";
import {
  disableNightclawRemote,
  enableNightclawRemote,
  formatNightclawRemoteStatus,
  getNightclawRemoteStatus,
  rotateNightclawRemotePassword,
} from "../../infra/nightclaw-remote.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult, readStringArrayParam, readToolStringParam } from "./common.js";

const RemoteSchema = Type.Object({
  action: Type.Union([
    Type.Literal("status"),
    Type.Literal("on"),
    Type.Literal("off"),
    Type.Literal("rotate"),
  ]),
});

const ReleaseSchema = Type.Object({
  action: Type.Union([
    Type.Literal("status"),
    Type.Literal("publish"),
    Type.Literal("rollback"),
  ]),
  build_dir: Type.Optional(Type.String()),
  release_id: Type.Optional(Type.String()),
  changed_paths: Type.Optional(Type.Array(Type.String())),
  owner_approved: Type.Optional(Type.Boolean()),
  install_root: Type.Optional(Type.String()),
});

export function createNightclawRemoteTool(): AnyAgentTool {
  return {
    label: "NightClaw Remote",
    name: "nightclaw_remote",
    displaySummary: "Manage the owner-only NightClaw remote link",
    description:
      "Show, enable, disable, or rotate the owner-only HTTPS Control UI link. Enabling requires Tailscale Funnel and password auth.",
    parameters: RemoteSchema,
    execute: async (_toolCallId, args) => {
      const params = args as Record<string, unknown>;
      const action = readToolStringParam(params, "action", { required: true });
      const deps = createNightclawRemoteDeps();
      if (action === "status") {
        const config = await deps.readConfig();
        const password = await deps.readPassword();
        let dnsName: string | undefined;
        try {
          const probe = await deps.probeTailscale();
          dnsName = probe.dnsName;
        } catch {
          dnsName = undefined;
        }
        return jsonResult({
          status: getNightclawRemoteStatus({
            config,
            passwordConfigured: Boolean(password),
            ...(dnsName ? { dnsName } : {}),
          }),
          text: formatNightclawRemoteStatus(
            getNightclawRemoteStatus({
              config,
              passwordConfigured: Boolean(password),
              ...(dnsName ? { dnsName } : {}),
            }),
          ),
        });
      }
      if (action === "on") {
        const result = await enableNightclawRemote(deps);
        return jsonResult(result);
      }
      if (action === "off") {
        const status = await disableNightclawRemote(deps);
        return jsonResult(status);
      }
      if (action === "rotate") {
        const result = await rotateNightclawRemotePassword(deps);
        return jsonResult(result);
      }
      throw new Error("action must be one of status, on, off, rotate");
    },
  };
}

export function createNightclawReleaseTool(): AnyAgentTool {
  return {
    label: "NightClaw Release",
    name: "nightclaw_release",
    displaySummary: "Inspect, publish, or roll back a NightClaw release",
    description:
      "Manage staged NightClaw releases. Publishing requires verified build paths and owner approval for protected safety files.",
    parameters: ReleaseSchema,
    execute: async (_toolCallId, args) => {
      const params = args as Record<string, unknown>;
      const action = readToolStringParam(params, "action", { required: true });
      const installRoot = path.resolve(
        readToolStringParam(params, "install_root") ??
          resolveNightclawInstallRoot() ??
          path.join(resolveStateDir(), ".."),
      );

      if (action === "status") {
        return jsonResult({
          installRoot,
          activeReleaseId: await readNightclawCurrentRelease(installRoot),
        });
      }

      if (action === "rollback") {
        const result = await rollbackNightclawRelease({
          installRoot,
          supervisor: {
            restart: async (releaseId: string) => {
              await runExec("openclaw", ["gateway", "restart"], { timeoutMs: 60_000 });
              void releaseId;
            },
          },
        });
        return jsonResult(result);
      }

      if (action === "publish") {
        const buildDir = readToolStringParam(params, "build_dir", { required: true });
        const changedPaths =
          readStringArrayParam(params, "changed_paths", { allowEmpty: true }) ?? [];
        const ownerApproved = params.owner_approved === true;
        if (changedPaths.length > 0) {
          assertNightclawChangeAllowed(changedPaths, { ownerApproved });
        }
        const config = await loadConfig();
        const livePort = Number(config.gateway?.port ?? 18789);
        const releaseId =
          readToolStringParam(params, "release_id") ?? `nightclaw-${Date.now()}`;
        const result = await publishNightclawRelease({
          installRoot,
          buildDir,
          releaseId,
          livePort: Number.isFinite(livePort) ? livePort : 18789,
          healthCheck: async (context) => {
            const { spawn } = await import("node:child_process");
            const { setTimeout: wait } = await import("node:timers/promises");
            const candidates = [
              path.join(context.releaseDir, "openclaw.mjs"),
              path.join(context.releaseDir, "entry.js"),
              path.join(context.releaseDir, "index.js"),
              path.join(context.releaseDir, "dist", "entry.js"),
            ];
            const entry = candidates.find((candidate) => {
              try {
                return (require("node:fs") as typeof import("node:fs")).existsSync(candidate);
              } catch {
                return false;
              }
            });
            if (!entry) {
              return { ok: false, error: "release build has no runnable entry" };
            }
            const child = spawn(process.execPath, [entry, "gateway", "run", "--port", String(context.port), "--allow-unconfigured", "--bind", "loopback"], {
              env: { ...process.env, OPENCLAW_STATE_DIR: context.stateDir },
              stdio: "ignore",
            });
            let ok = false;
            for (let attempt = 0; attempt < 30; attempt += 1) {
              await wait(1_000);
              try {
                const response = await fetch(`http://127.0.0.1:${context.port}/healthz`);
                if (response.ok) {
                  ok = true;
                  break;
                }
              } catch {
                // Keep polling until the isolated gateway is ready.
              }
            }
            child.kill();
            return ok ? { ok: true } : { ok: false, error: "isolated health check failed" };
          },
          supervisor: {
            restart: async () => {
              await runExec("openclaw", ["gateway", "restart"], { timeoutMs: 60_000 });
            },
          },
          snapshotSources: [resolveStateDir()],
        });
        return jsonResult(result);
      }

      throw new Error("action must be one of status, publish, rollback");
    },
  };
}

const NightclawSchema = Type.Object({
  action: Type.Optional(Type.String({ description: "NightClaw subcommand, for example copywriting, dream, qa, or window-copy" })),
  command: Type.Optional(Type.String({ description: "Alias for action" })),
  feature: Type.Optional(Type.String({ description: "Alias for action" })),
  operation: Type.Optional(Type.String({ description: "Alias for action" })),
  args: Type.Optional(Type.Array(Type.String(), { description: "Arguments passed to the nightclaw CLI" })),
  argv: Type.Optional(Type.Array(Type.String(), { description: "Alias for args" })),
  arguments: Type.Optional(Type.Array(Type.String(), { description: "Alias for args" })),
});

export function createNightclawTool(): AnyAgentTool {
  return {
    label: "NightClaw",
    name: "nightclaw",
    displaySummary: "Run NightClaw CLI features such as copywriting, dreaming, QA reports, and window copy",
    description:
      "Run a NightClaw CLI feature. Pass action plus args, for example action=copywriting args=[\"summary\"].",
    parameters: NightclawSchema,
    execute: async (_toolCallId, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      const action =
        readToolStringParam(params, "action") ??
        readToolStringParam(params, "command") ??
        readToolStringParam(params, "feature") ??
        readToolStringParam(params, "operation");
      const argv =
        readStringArrayParam(params, "args", { allowEmpty: true }) ??
        readStringArrayParam(params, "argv", { allowEmpty: true }) ??
        readStringArrayParam(params, "arguments", { allowEmpty: true }) ??
        [];
      const fullArgs = [...(action ? [action] : []), ...argv];
      if (fullArgs.length === 0) {
        throw new Error("nightclaw: action or args are required");
      }
      const result = await runExec("nightclaw", fullArgs, { timeoutMs: 120_000 });
      return jsonResult({
        args: fullArgs,
        stdout: result.stdout,
        stderr: result.stderr,
      });
    },
  };
}
