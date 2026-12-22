import crypto from "node:crypto";

export const NIGHTCLAW_REMOTE_MIN_PASSWORD_LENGTH = 20;
export const NIGHTCLAW_REMOTE_PASSWORD_ENV = "OPENCLAW_GATEWAY_PASSWORD";

export type NightclawTailscaleState = "ready" | "missing" | "logged-out" | "funnel-disabled";

export type NightclawRemoteConfigView = {
  gateway?: {
    bind?: string;
    auth?: { mode?: string };
    tailscale?: { mode?: string };
  };
};

export type NightclawRemoteConfigPatch = {
  gateway: {
    bind: "loopback";
    auth: { mode: "password" };
    tailscale: { mode: "funnel" | "off" };
  };
};

export type NightclawRemoteStatus = {
  enabled: boolean;
  url?: string;
  authMode: string;
  bind: string;
  passwordConfigured: boolean;
  tailscaleMode: string;
};

export type NightclawRemoteDeps = {
  readConfig: () => Promise<NightclawRemoteConfigView> | NightclawRemoteConfigView;
  writeConfig: (patch: NightclawRemoteConfigPatch) => Promise<void>;
  readPassword: () => Promise<string | undefined> | string | undefined;
  writePassword: (password: string) => Promise<void>;
  deletePassword: () => Promise<void>;
  probeTailscale: () => Promise<{ state: NightclawTailscaleState; dnsName?: string }>;
  revokeDeviceTokens: () => Promise<void>;
  randomBytes?: (size: number) => Uint8Array;
};

export type NightclawRemoteEnableResult =
  | {
      ok: true;
      url: string;
      authMode: "password";
      bind: "loopback";
      passwordGenerated: boolean;
      password?: string;
    }
  | {
      ok: false;
      state: Exclude<NightclawTailscaleState, "ready">;
      setup: string;
    };

export function generateNightclawRemotePassword(
  randomBytes: (size: number) => Uint8Array = crypto.randomBytes,
): string {
  let password = "";
  while (password.length < NIGHTCLAW_REMOTE_MIN_PASSWORD_LENGTH) {
    password = Buffer.from(randomBytes(24)).toString("base64url");
  }
  return password;
}

export function nightclawRemoteSetupStep(state: Exclude<NightclawTailscaleState, "ready">): string {
  switch (state) {
    case "missing":
      return "Tailscale is not installed. Install Tailscale from https://tailscale.com/download, sign in, then run `nightclaw remote on` again. NightClaw does not install privileged software for you.";
    case "logged-out":
      return "Tailscale is not logged in. Run `sudo tailscale up` and sign in, then run `nightclaw remote on` again.";
    case "funnel-disabled":
      return "Tailscale Funnel is not enabled for this tailnet. Enable Funnel in the Tailscale admin console for this machine, then run `nightclaw remote on` again. Public HTTPS uses port 443.";
  }
}

function readGateway(config: NightclawRemoteConfigView) {
  return config.gateway ?? {};
}

export function getNightclawRemoteStatus(params: {
  config: NightclawRemoteConfigView;
  passwordConfigured: boolean;
  dnsName?: string;
}): NightclawRemoteStatus {
  const gateway = readGateway(params.config);
  const bind = gateway.bind ?? "loopback";
  const authMode = gateway.auth?.mode ?? "token";
  const tailscaleMode = gateway.tailscale?.mode ?? "off";
  const enabled = tailscaleMode === "funnel" && authMode === "password" && bind === "loopback";
  return {
    enabled,
    ...(enabled && params.dnsName ? { url: `https://${params.dnsName}` } : {}),
    authMode,
    bind,
    passwordConfigured: params.passwordConfigured,
    tailscaleMode,
  };
}

export async function enableNightclawRemote(
  deps: NightclawRemoteDeps,
): Promise<NightclawRemoteEnableResult> {
  const probe = await deps.probeTailscale();
  if (probe.state !== "ready") {
    return {
      ok: false,
      state: probe.state,
      setup: nightclawRemoteSetupStep(probe.state),
    };
  }
  if (!probe.dnsName) {
    return {
      ok: false,
      state: "logged-out",
      setup: nightclawRemoteSetupStep("logged-out"),
    };
  }
  const existing = await deps.readPassword();
  let generated: string | undefined;
  if (!existing || existing.length < NIGHTCLAW_REMOTE_MIN_PASSWORD_LENGTH) {
    generated = generateNightclawRemotePassword(deps.randomBytes);
    await deps.writePassword(generated);
  }
  await deps.writeConfig({
    gateway: {
      bind: "loopback",
      auth: { mode: "password" },
      tailscale: { mode: "funnel" },
    },
  });
  return {
    ok: true,
    url: `https://${probe.dnsName}`,
    authMode: "password",
    bind: "loopback",
    passwordGenerated: generated !== undefined,
    ...(generated !== undefined ? { password: generated } : {}),
  };
}

export async function disableNightclawRemote(
  deps: NightclawRemoteDeps,
): Promise<NightclawRemoteStatus> {
  await deps.writeConfig({
    gateway: {
      bind: "loopback",
      auth: { mode: "password" },
      tailscale: { mode: "off" },
    },
  });
  await deps.revokeDeviceTokens();
  await deps.deletePassword();
  return {
    enabled: false,
    authMode: "password",
    bind: "loopback",
    passwordConfigured: false,
    tailscaleMode: "off",
  };
}

export async function rotateNightclawRemotePassword(
  deps: NightclawRemoteDeps,
): Promise<{ ok: true; password: string } | { ok: false; reason: string }> {
  const config = await deps.readConfig();
  const gateway = readGateway(config);
  if (
    gateway.tailscale?.mode !== "funnel" ||
    gateway.auth?.mode !== "password" ||
    (gateway.bind ?? "loopback") !== "loopback"
  ) {
    return {
      ok: false,
      reason: "remote access is not enabled with password auth on loopback",
    };
  }
  const password = generateNightclawRemotePassword(deps.randomBytes);
  await deps.writePassword(password);
  return { ok: true, password };
}

export function formatNightclawRemoteStatus(status: NightclawRemoteStatus): string {
  return [
    `Remote access: ${status.enabled ? "on" : "off"}`,
    ...(status.url ? [`URL: ${status.url}`] : []),
    `Auth mode: ${status.authMode}`,
    `Gateway bind: ${status.bind}`,
    `Tailscale mode: ${status.tailscaleMode}`,
    `Password configured: ${status.passwordConfigured ? "yes" : "no"}`,
  ].join("\n");
}

export async function probeNightclawTailscale(
  exec: (command: string, args: string[]) => Promise<{ stdout: string }>,
): Promise<{ state: NightclawTailscaleState; dnsName?: string }> {
  try {
    const { stdout } = await exec("tailscale", ["status", "--json"]);
    const status = JSON.parse(stdout) as {
      Self?: { DNSName?: string };
      BackendState?: string;
    };
    const dnsName = status.Self?.DNSName?.replace(/\.$/u, "");
    if (!dnsName || (status.BackendState && status.BackendState !== "Running")) {
      return { state: "logged-out" };
    }
    try {
      await exec("tailscale", ["funnel", "status", "--json"]);
    } catch {
      return { state: "funnel-disabled", dnsName };
    }
    return { state: "ready", dnsName };
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") {
      return { state: "missing" };
    }
    return { state: "logged-out" };
  }
}
