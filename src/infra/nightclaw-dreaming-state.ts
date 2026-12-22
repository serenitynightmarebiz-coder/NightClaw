import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DreamingCard, DreamingFact } from "./nightclaw-dreaming.js";

export function resolveNightclawDreamingStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.OPENCLAW_STATE_DIR?.trim();
  return path.resolve(explicit || path.join(os.homedir(), ".openclaw"));
}

async function readJsonArray<T>(file: string): Promise<T[]> {
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function readDreamingFacts(stateDir: string): Promise<DreamingFact[]> {
  return readJsonArray<DreamingFact>(path.join(stateDir, "nightclaw-dreaming-facts.json"));
}

export async function writeDreamingFacts(stateDir: string, facts: DreamingFact[]): Promise<void> {
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(stateDir, "nightclaw-dreaming-facts.json"), JSON.stringify(facts, null, 2), "utf8");
}

export async function readDreamingCards(stateDir: string): Promise<DreamingCard[]> {
  return readJsonArray<DreamingCard>(path.join(stateDir, "nightclaw-dreaming-cards.json"));
}

export async function writeDreamingCards(stateDir: string, cards: DreamingCard[]): Promise<void> {
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(stateDir, "nightclaw-dreaming-cards.json"), JSON.stringify(cards, null, 2), "utf8");
}

export async function readDreamingQuirks(stateDir: string): Promise<string[]> {
  return readJsonArray<string>(path.join(stateDir, "nightclaw-dreaming-quirks.json"));
}

export async function appendDreamingQuirk(stateDir: string, line: string): Promise<void> {
  const current = await readDreamingQuirks(stateDir);
  if (current.includes(line)) {
    return;
  }
  current.push(line);
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(stateDir, "nightclaw-dreaming-quirks.json"), JSON.stringify(current, null, 2), "utf8");
}

export { crypto };


export async function readUrgentGoals(stateDir: string): Promise<string[]> {
  return readJsonArray<string>(path.join(stateDir, "nightclaw-urgent-goals.json"));
}
