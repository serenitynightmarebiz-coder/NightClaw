export type DreamingQuietHours = {
  startHour: number;
  endHour: number;
};

export type DreamingFact = {
  id: string;
  text: string;
  updatedAt: number;
  source?: string;
};

export type DreamingCard = {
  id: string;
  title: string;
  status: string;
  notes?: string;
  goalId?: string;
  updatedAt: number;
  completedAt?: number;
  archivedAt?: number;
};

export type DreamingPassInput = {
  now: number;
  quietHours: DreamingQuietHours;
  ownerActive: () => boolean | Promise<boolean>;
  urgentGoalActive: () => boolean | Promise<boolean>;
  facts: readonly DreamingFact[];
  completedCards: readonly DreamingCard[];
  activeGoalIds?: ReadonlySet<string>;
  activeCardIds?: ReadonlySet<string>;
  maxFactsPerPass?: number;
  maxCardsPerPass?: number;
  archiveCompletedAfterMs?: number;
  signal?: AbortSignal;
  withResourceGuard?: <T>(run: () => Promise<T>) => Promise<T>;
  writeFact?: (fact: { text: string; mergedFrom: string[]; updatedAt: number }) => Promise<void> | void;
  deleteFact?: (id: string) => Promise<void> | void;
  summarizeCard?: (card: DreamingCard, summary: string) => Promise<void> | void;
  archiveCard?: (id: string, reason: string) => Promise<void> | void;
  writeQuirk?: (line: string) => Promise<void> | void;
  existingQuirks?: readonly string[];
  readQuirks?: () => Promise<readonly string[]> | readonly string[];
};

export type DreamingPassResult = {
  status: "completed" | "skipped";
  reason?: string;
  factsKept: number;
  factsDeduplicated: number;
  factsDroppedUnsafe: number;
  cardsSummarized: number;
  cardsArchived: number;
  quirks: string[];
  bounded: boolean;
};

const SECRET_PATTERN =
  /(?:password|passwd|api[_-]?key|secret|bearer\s+[a-z0-9._-]+|sk-[a-z0-9]{8,}|gh[pousr]_[a-z0-9]{8,}|token\s*[:=]\s*\S+)/iu;
const TOOL_OUTPUT_PATTERN = /(?:^\s*\[tool|tool output|stdout:|stderr:|exit code\s*[:=])/imu;
const MAX_FACT_CHARS = 240;

export function isQuietHour(now: number, quietHours: DreamingQuietHours): boolean {
  const hour = new Date(now).getHours();
  const start = ((Math.trunc(quietHours.startHour) % 24) + 24) % 24;
  const end = ((Math.trunc(quietHours.endHour) % 24) + 24) % 24;
  if (start === end) {
    return true;
  }
  if (start < end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}

export function sanitizeDreamingFact(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }
  if (SECRET_PATTERN.test(trimmed) || TOOL_OUTPUT_PATTERN.test(trimmed)) {
    return undefined;
  }
  const collapsed = trimmed.replace(/\s+/gu, " ");
  return collapsed.length > MAX_FACT_CHARS ? `${collapsed.slice(0, MAX_FACT_CHARS - 1)}…` : collapsed;
}

function factKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/gu, " ").trim();
}

export async function runDreamingPass(input: DreamingPassInput): Promise<DreamingPassResult> {
  const result: DreamingPassResult = {
    status: "completed",
    factsKept: 0,
    factsDeduplicated: 0,
    factsDroppedUnsafe: 0,
    cardsSummarized: 0,
    cardsArchived: 0,
    quirks: [],
    bounded: true,
  };
  const abortReason = async (): Promise<string | undefined> => {
    if (input.signal?.aborted) {
      return "dreaming pass was aborted";
    }
    try {
      if (await input.urgentGoalActive()) {
        return "urgent goal became active";
      }
      if (await input.ownerActive()) {
        return "owner input arrived";
      }
    } catch {
      return "activity check failed";
    }
    return undefined;
  };
  const skip = (reason: string): DreamingPassResult => ({ ...result, status: "skipped", reason });
  const allowed = isQuietHour(input.now, input.quietHours);
  if (!allowed) {
    return skip("outside configured quiet hours");
  }
  const early = await abortReason();
  if (early) {
    return skip(early);
  }
  const run = async (): Promise<DreamingPassResult> => {
    const seen = new Map<string, string>();
    const existingQuirks = input.existingQuirks ?? (await input.readQuirks?.()) ?? [];
    const existingQuirkKeys = new Set((existingQuirks ?? []).map((q) => factKey(q)));
    const addQuirk = async (candidate: string): Promise<void> => {
      if (result.quirks.length >= 5) {
        return;
      }
      const reason = await abortReason();
      if (reason) {
        return;
      }
      const safe = sanitizeDreamingFact(candidate);
      if (!safe) {
        return;
      }
      const line = safe.replace(/\n/gu, " ").slice(0, 120);
      if (!line) {
        return;
      }
      const key = factKey(line);
      if (existingQuirkKeys.has(key)) {
        return;
      }
      existingQuirkKeys.add(key);
      result.quirks.push(line);
      await input.writeQuirk?.(line);
    };
    const maxFacts = Math.max(1, input.maxFactsPerPass ?? 25);
    let processedFacts = 0;
    for (const fact of input.facts) {
      if (processedFacts >= maxFacts) {
        break;
      }
      const reason = await abortReason();
      if (reason) {
        return skip(reason);
      }
      const safe = sanitizeDreamingFact(fact.text);
      if (!safe) {
        result.factsDroppedUnsafe += 1;
        await input.deleteFact?.(fact.id);
        continue;
      }
      processedFacts += 1;
      const key = factKey(safe);
      const existingId = seen.get(key);
      if (existingId) {
        result.factsDeduplicated += 1;
        await input.deleteFact?.(fact.id);
        continue;
      }
      seen.set(key, fact.id);
      result.factsKept += 1;
      await addQuirk(safe);
      if (safe !== fact.text.trim()) {
        await input.writeFact?.({ text: safe, mergedFrom: [fact.id], updatedAt: input.now });
        await input.deleteFact?.(fact.id);
      }
    }

    const activeGoals = input.activeGoalIds ?? new Set<string>();
    const activeCards = input.activeCardIds ?? new Set<string>();
    const archiveAfter = input.archiveCompletedAfterMs ?? 7 * 24 * 60 * 60 * 1000;
    const maxCards = Math.max(1, input.maxCardsPerPass ?? 25);
    let processedCards = 0;
    const seenCards = new Set<string>();
    for (const card of input.completedCards) {
      if (processedCards >= maxCards) {
        break;
      }
      if (!["done", "completed", "closed"].includes(card.status.toLowerCase())) {
        continue;
      }
      if (card.archivedAt || activeCards.has(card.id)) {
        continue;
      }
      if (seenCards.has(card.id)) {
        continue;
      }
      seenCards.add(card.id);
      processedCards += 1;
      const reason = await abortReason();
      if (reason) {
        return skip(reason);
      }
      const goalLinked = card.goalId !== undefined && activeGoals.has(card.goalId);
      const summary = sanitizeDreamingFact(card.title) ?? card.id;
      await input.summarizeCard?.(card, summary);
      result.cardsSummarized += 1;
      await addQuirk(summary);
      if (goalLinked) {
        continue;
      }
      const completedAt = card.completedAt ?? card.updatedAt;
      if (input.now - completedAt >= archiveAfter) {
        await input.archiveCard?.(card.id, "dreaming: completed task noise archived");
        result.cardsArchived += 1;
      }
    }
    return result;
  };
  if (input.withResourceGuard) {
    return await input.withResourceGuard(run);
  }
  return await run();
}
