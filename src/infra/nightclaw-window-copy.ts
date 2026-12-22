export type WindowCopyDriver = {
  readText(windowId: string): Promise<string>;
  typeText(windowId: string, text: string): Promise<void>;
  sleep(milliseconds: number): Promise<void>;
};

export type WindowCopyResult = {
  text: string;
  words: number;
  typedWords: number;
  source?: "driver" | "fallback";
};

export function extractTextFromWindowState(state: unknown): string {
  const collected: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) {
        collected.push(trimmed);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry);
      }
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (/text|value|label|name|content|title/i.test(key)) {
          visit(entry);
        } else if (typeof entry === "object" && entry !== null) {
          visit(entry);
        }
      }
    }
  };
  visit(state);
  return collected.join(" ").replace(/\s+/gu, " ").trim();
}

export function typingDelayMs(wordsPerMinute: number = 40): number {
  const safeWpm = Math.max(10, Math.min(200, wordsPerMinute));
  return Math.round(60000 / (safeWpm * 5));
}

export function splitIntoWords(text: string): string[] {
  return text.split(/\s+/u).filter(Boolean);
}

export async function copyTextBetweenWindows(params: {
  from: string;
  to: string;
  wordsPerMinute?: number;
  driver: WindowCopyDriver;
  fallback?: WindowCopyDriver;
}): Promise<WindowCopyResult> {
  let sourceText: string;
  let source: "driver" | "fallback" = "driver";
  try {
    sourceText = await params.driver.readText(params.from);
  } catch (error) {
    if (!params.fallback) {
      throw error;
    }
    sourceText = await params.fallback.readText(params.from);
    source = "fallback";
  }
  let parsed: unknown = sourceText;
  try {
    parsed = JSON.parse(sourceText);
  } catch {
    parsed = sourceText;
  }
  const text = extractTextFromWindowState(parsed);
  const words = splitIntoWords(text);
  const delay = typingDelayMs(params.wordsPerMinute ?? 40);
  let typedWords = 0;
  for (const word of words) {
    try {
      await params.driver.typeText(params.to, `${word} `);
    } catch (error) {
      if (!params.fallback) {
        throw error;
      }
      await params.fallback.typeText(params.to, `${word} `);
      source = "fallback";
    }
    typedWords += 1;
    await (source === "fallback" ? (params.fallback?.sleep ?? params.driver.sleep) : params.driver.sleep)(delay);
  }
  return { text, words: words.length, typedWords, source };
}