import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig, writeConfigFile } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import { listDevicePairing } from "./device-pairing.js";
import { revokeDeviceToken } from "./device-pairing-tokens.js";
import {
  type NightclawRemoteConfigPatch,
  type NightclawRemoteDeps,
  NIGHTCLAW_REMOTE_PASSWORD_ENV,
} from "./nightclaw-remote.js";
import { runExec } from "../process/exec.js";

function remotePasswordEnvPath(): string {
  return path.join(resolveStateDir(), "nightclaw-remote.env");
}

async function readStoredRemotePassword(): Promise<string | undefined> {
  const fromEnv = process.env[NIGHTCLAW_REMOTE_PASSWORD_ENV]?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const content = await fs.readFile(remotePasswordEnvPath(), "utf8");
    const match = new RegExp(`^${NIGHTCLAW_REMOTE_PASSWORD_ENV}=(.+)$`, "mu").exec(content);
    return match?.[1]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function writeStoredRemotePassword(password: string): Promise<void> {
  const file = remotePasswordEnvPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${crypto.randomBytes(4).toString("hex")}`;
  await fs.writeFile(temp, `${NIGHTCLAW_REMOTE_PASSWORD_ENV}=${password}\n`, { mode: 0o600 });
  await fs.rename(temp, file);
  process.env[NIGHTCLAW_REMOTE_PASSWORD_ENV] = password;
}

async function deleteStoredRemotePassword(): Promise<void> {
  delete process.env[NIGHTCLAW_REMOTE_PASSWORD_ENV];
  await fs.rm(remotePasswordEnvPath(), { force: true });
}

export function createNightclawRemoteDeps(): NightclawRemoteDeps {
  return {
    readConfig: async () => await loadConfig(),
    writeConfig: async (patch: NightclawRemoteConfigPatch) => {
      const config = await loadConfig();
      await writeConfigFile({
        ...config,
        gateway: {
          ...config.gateway,
          bind: "loopback",
          auth: { ...config.gateway?.auth, mode: "password" },
          tailscale: { ...config.gateway?.tailscale, mode: patch.gateway.tailscale.mode },
        },
      });
    },
    readPassword: readStoredRemotePassword,
    writePassword: writeStoredRemotePassword,
    deletePassword: deleteStoredRemotePassword,
    probeTailscale: async () => {
      try {
        const { probeNightclawTailscale } = await import("./nightclaw-remote.js");
        return await probeNightclawTailscale((command, args) => runExec(command, args));
      } catch {
        return { state: "missing" as const };
      }
    },
    revokeDeviceTokens: async () => {
      const pairing = listDevicePairing() as { paired?: Array<{ deviceId?: string }> };
      for (const device of pairing.paired ?? []) {
        if (!device.deviceId) {
          continue;
        }
        await revokeDeviceToken({ deviceId: device.deviceId, role: "operator" }).catch(
          () => undefined,
        );
      }
    },
  };
}
