import { resolveSessionStorePathCore } from "../config/sessions/paths.js";
import fs from "node:fs/promises";

export async function readNightclawUrgentGoals(cfg: any): Promise<{ id: string; text: string }[]> {
  try {
    const storePath = resolveSessionStorePathCore(cfg?.session?.store, { agentId: "main" });
    const raw = JSON.parse(await fs.readFile(storePath, "utf8"));
    const goals: { id: string; text: string }[] = [];
    for (const entry of Object.values(raw ?? {})) {
      const goal = (entry as any)?.goal;
      if (goal && (goal.status === "active" || goal.status === "blocked")) {
        goals.push({ id: goal.id, text: goal.objective });
      }
    }
    return goals;
  } catch {
    return [];
  }
}
