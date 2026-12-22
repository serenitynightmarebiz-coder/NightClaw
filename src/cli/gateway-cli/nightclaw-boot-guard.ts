import path from "node:path";
import {
  confirmNightclawBootHealthy,
  recoverNightclawBootLoop,
} from "../../update/nightclaw-release.js";

export function resolveNightclawInstallRoot(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const raw = env.NIGHTCLAW_INSTALL_ROOT?.trim();
  return raw ? path.resolve(raw) : undefined;
}

export async function recoverNightclawBootOnExit(params: {
  installRoot: string;
  supervisorRestart: () => Promise<void>;
}): Promise<void> {
  try {
    await recoverNightclawBootLoop({
      installRoot: params.installRoot,
      processExited: true,
      supervisor: { restart: params.supervisorRestart },
    });
  } catch {
    // Boot recovery must not mask the original gateway failure.
  }
}

export function scheduleNightclawBootHealthyConfirmation(params: {
  installRoot: string;
  delayMs?: number;
}): NodeJS.Timeout {
  const timer = setTimeout(() => {
    void confirmNightclawBootHealthy({
      installRoot: params.installRoot,
      now: Date.now(),
    }).catch(() => undefined);
  }, params.delayMs ?? 60_000);
  timer.unref?.();
  return timer;
}
