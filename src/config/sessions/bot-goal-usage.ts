import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveStateDir } from "../state-dir.js";

export type BotGoalDailyUsage = {
  date: string;
  tokens: number;
  runtimeMs: number;
  updatedAt: number;
};

const USAGE_FILE_NAME = "nightclaw-bot-goal-usage.json";

export function resolveBotGoalUsageDate(now: number): string {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function resolveBotGoalUsageFilePath(options: { stateDir?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const stateDir = options.stateDir ?? resolveStateDir(options.env ?? process.env, os.homedir);
  return path.join(stateDir, USAGE_FILE_NAME);
}

export function readBotGoalUsageToday(options: { now?: number; filePath?: string } = {}): BotGoalDailyUsage {
  const now = options.now ?? Date.now();
  const date = resolveBotGoalUsageDate(now);
  const empty: BotGoalDailyUsage = { date, tokens: 0, runtimeMs: 0, updatedAt: now };
  const filePath = options.filePath ?? resolveBotGoalUsageFilePath();
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return empty;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<BotGoalDailyUsage>;
    if (parsed.date !== date) {
      return empty;
    }
    return {
      date,
      tokens: Number.isFinite(parsed.tokens) && (parsed.tokens ?? 0) > 0 ? Math.floor(parsed.tokens as number) : 0,
      runtimeMs:
        Number.isFinite(parsed.runtimeMs) && (parsed.runtimeMs ?? 0) > 0
          ? Math.floor(parsed.runtimeMs as number)
          : 0,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : now,
    };
  } catch {
    return empty;
  }
}

export function recordBotGoalUsage(
  delta: { tokens?: number; runtimeMs?: number },
  options: { now?: number; filePath?: string } = {},
): BotGoalDailyUsage {
  const now = options.now ?? Date.now();
  const filePath = options.filePath ?? resolveBotGoalUsageFilePath();
  const current = readBotGoalUsageToday({ now, filePath });
  const next: BotGoalDailyUsage = {
    date: current.date,
    tokens: current.tokens + Math.max(0, Math.floor(delta.tokens ?? 0)),
    runtimeMs: current.runtimeMs + Math.max(0, Math.floor(delta.runtimeMs ?? 0)),
    updatedAt: now,
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(temp, JSON.stringify(next), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, filePath);
  return next;
}
