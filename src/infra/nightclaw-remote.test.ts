import { describe, expect, it, vi } from "vitest";
import {
  disableNightclawRemote,
  enableNightclawRemote,
  formatNightclawRemoteStatus,
  generateNightclawRemotePassword,
  getNightclawRemoteStatus,
  nightclawRemoteSetupStep,
  probeNightclawTailscale,
  rotateNightclawRemotePassword,
  type NightclawRemoteConfigPatch,
  type NightclawRemoteConfigView,
  type NightclawRemoteDeps,
} from "./nightclaw-remote.js";

function fakeDeps(overrides: Partial<NightclawRemoteDeps> = {}) {
  let config: NightclawRemoteConfigView = { gateway: { bind: "loopback", auth: { mode: "token" } } };
  let password: string | undefined;
  const writes: NightclawRemoteConfigPatch[] = [];
  const passwords: string[] = [];
  const revokeDeviceTokens = vi.fn(async () => {});
  const deps: NightclawRemoteDeps = {
    readConfig: () => config,
    writeConfig: async (patch) => {
      writes.push(patch);
      config = {
        gateway: {
          ...config.gateway,
          ...patch.gateway,
          auth: { ...config.gateway?.auth, ...patch.gateway.auth },
          tailscale: { ...config.gateway?.tailscale, ...patch.gateway.tailscale },
        },
      };
    },
    readPassword: () => password,
    writePassword: async (value) => {
      password = value;
      passwords.push(value);
    },
    deletePassword: async () => {
      password = undefined;
    },
    probeTailscale: async () => ({ state: "ready", dnsName: "night.tailnet.ts.net" }),
    revokeDeviceTokens,
    ...overrides,
  };
  return {
    deps,
    writes,
    passwords,
    revokeDeviceTokens,
    getConfig: () => config,
    getPassword: () => password,
  };
}

describe("nightclaw remote link", () => {
  it("generates a strong password of at least 20 characters", () => {
    const password = generateNightclawRemotePassword();
    expect(password.length).toBeGreaterThanOrEqual(20);
    expect(password).toMatch(/^[A-Za-z0-9_-]+$/u);
  });

  it("enables Funnel with password auth, keeps loopback, and never puts the password in the URL", async () => {
    const fake = fakeDeps();
    const result = await enableNightclawRemote(fake.deps);

    expect(result).toMatchObject({
      ok: true,
      url: "https://night.tailnet.ts.net",
      authMode: "password",
      bind: "loopback",
      passwordGenerated: true,
    });
    if (!result.ok) {
      throw new Error("expected enabled");
    }
    expect(result.password).toBe(fake.getPassword());
    expect(result.url).not.toContain(result.password!);
    expect(fake.getConfig().gateway).toMatchObject({
      bind: "loopback",
      auth: { mode: "password" },
      tailscale: { mode: "funnel" },
    });
    expect(JSON.stringify(fake.getConfig())).not.toContain(result.password!);
    expect(fake.writes.at(-1)?.gateway.bind).toBe("loopback");
  });

  it("reuses an existing strong password and does not show it again", async () => {
    const existing = "existing-password-that-is-long-enough";
    const fake = fakeDeps({ readPassword: () => existing });

    const result = await enableNightclawRemote(fake.deps);

    expect(result).toMatchObject({ ok: true, passwordGenerated: false });
    expect(result.ok && "password" in result).toBe(false);
    expect(fake.passwords).toEqual([]);
  });

  it("refuses when Tailscale needs one-time setup and changes nothing", async () => {
    for (const state of ["missing", "logged-out", "funnel-disabled"] as const) {
      const fake = fakeDeps({ probeTailscale: async () => ({ state }) });
      const result = await enableNightclawRemote(fake.deps);
      expect(result).toEqual({ ok: false, state, setup: nightclawRemoteSetupStep(state) });
      expect(fake.writes).toEqual([]);
      expect(fake.passwords).toEqual([]);
    }
  });

  it("reports status without the password", async () => {
    const fake = fakeDeps();
    await enableNightclawRemote(fake.deps);
    const password = fake.getPassword()!;
    const status = getNightclawRemoteStatus({
      config: fake.getConfig(),
      passwordConfigured: true,
      dnsName: "night.tailnet.ts.net",
    });

    expect(status).toEqual({
      enabled: true,
      url: "https://night.tailnet.ts.net",
      authMode: "password",
      bind: "loopback",
      passwordConfigured: true,
      tailscaleMode: "funnel",
    });
    expect(JSON.stringify(status)).not.toContain(password);
    expect(formatNightclawRemoteStatus(status)).not.toContain(password);
    expect(formatNightclawRemoteStatus(status)).toContain("Remote access: on");
  });

  it("rotates the password and refuses when remote access is off", async () => {
    const off = fakeDeps();
    expect(await rotateNightclawRemotePassword(off.deps)).toEqual({
      ok: false,
      reason: "remote access is not enabled with password auth on loopback",
    });

    const fake = fakeDeps();
    await enableNightclawRemote(fake.deps);
    const first = fake.getPassword();
    const rotated = await rotateNightclawRemotePassword(fake.deps);
    expect(rotated).toMatchObject({ ok: true });
    if (rotated.ok) {
      expect(rotated.password).not.toBe(first);
      expect(rotated.password.length).toBeGreaterThanOrEqual(20);
      expect(fake.getPassword()).toBe(rotated.password);
    }
  });

  it("disables Funnel, revokes device tokens, and clears the password", async () => {
    const fake = fakeDeps();
    await enableNightclawRemote(fake.deps);

    const status = await disableNightclawRemote(fake.deps);

    expect(status).toMatchObject({ enabled: false, tailscaleMode: "off", passwordConfigured: false });
    expect(fake.revokeDeviceTokens).toHaveBeenCalledTimes(1);
    expect(fake.getConfig().gateway?.tailscale?.mode).toBe("off");
    expect(fake.getConfig().gateway?.bind).toBe("loopback");
    expect(fake.getPassword()).toBeUndefined();
  });

  it("probes Tailscale states without installing anything", async () => {
    expect(await probeNightclawTailscale(async () => ({ stdout: "" }))).toEqual({
      state: "logged-out",
    });
    const missing = Object.assign(new Error("not found"), { code: "ENOENT" });
    expect(
      await probeNightclawTailscale(async () => {
        throw missing;
      }),
    ).toEqual({ state: "missing" });
    expect(
      await probeNightclawTailscale(async (command, args) => {
        if (args[0] === "status") {
          return { stdout: JSON.stringify({ Self: { DNSName: "host.ts.net." }, BackendState: "Running" }) };
        }
        return { stdout: "{}" };
      }),
    ).toEqual({ state: "ready", dnsName: "host.ts.net" });
    expect(
      await probeNightclawTailscale(async (command, args) => {
        if (args[0] === "status") {
          return { stdout: JSON.stringify({ Self: { DNSName: "host.ts.net." }, BackendState: "Running" }) };
        }
        throw new Error("funnel disabled");
      }),
    ).toEqual({ state: "funnel-disabled", dnsName: "host.ts.net" });
  });
});
