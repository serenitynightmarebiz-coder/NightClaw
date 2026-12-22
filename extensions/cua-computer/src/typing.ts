export type TypingProfile = "natural" | "fast" | "programmer" | "slow" | "custom" | "instant";

export type ComputerTypingOptions = {
  profile?: TypingProfile;
  wpm?: number;
  jitter?: boolean;
  pauseMs?: number;
  mistakes?: boolean;
};

export type TypingResult = {
  typeText(text: string, signal?: AbortSignal): Promise<unknown>;
  pressKey?(key: "backspace", signal?: AbortSignal): Promise<unknown>;
};

type ProfileTiming = {
  wpm: readonly [number, number];
  commaMs: number;
  sentenceMs: number;
  newlineMs: number;
  symbolMs: number;
  indentMs: number;
};

const PROFILES: Record<"natural" | "fast" | "programmer" | "slow", ProfileTiming> = {
  natural: { wpm: [40, 60], commaMs: 90, sentenceMs: 220, newlineMs: 180, symbolMs: 0, indentMs: 0 },
  fast: { wpm: [70, 90], commaMs: 60, sentenceMs: 150, newlineMs: 120, symbolMs: 0, indentMs: 0 },
  programmer: {
    wpm: [60, 80],
    commaMs: 80,
    sentenceMs: 150,
    newlineMs: 220,
    symbolMs: 70,
    indentMs: 170,
  },
  slow: { wpm: [25, 35], commaMs: 140, sentenceMs: 320, newlineMs: 260, symbolMs: 0, indentMs: 0 },
};

export const TYPING_PROFILE_NAMES = [
  "natural",
  "fast",
  "programmer",
  "slow",
  "custom",
  "instant",
] as const satisfies readonly TypingProfile[];

const MISTAKE_RATE = 0.03;
const JITTER_RANGE = 0.25;

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function splitGraphemes(text: string): string[] {
  const result: string[] = [];
  for (const { segment } of graphemeSegmenter.segment(text)) {
    result.push(segment);
  }
  return result;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function punctuationKind(
  char: string,
  prev: string | undefined,
  atLineStart: boolean,
  profile: TypingProfile,
): "none" | "comma" | "sentence" | "newline" | "symbol" | "indent" {
  if (char === "\n" || char === "\r\n") {
    return "newline";
  }
  if (/[.!?]/.test(char)) {
    return "sentence";
  }
  if (/[,;:]/.test(char)) {
    return "comma";
  }
  if (profile === "programmer" && (char === " " || char === "\t") && atLineStart) {
    return "indent";
  }
  if (/[()[\]{}<>/*+=&|^%$#@~`\\"'_-]/.test(char)) {
    return "symbol";
  }
  // A space that follows a sentence ending keeps the sentence pause readable.
  if (char === " " && prev !== undefined && /[.!?]/.test(prev)) {
    return "sentence";
  }
  return "none";
}

export type ResolvedTyping = {
  profile: TypingProfile;
  instant: boolean;
  mistakes: boolean;
  jitter: boolean;
  wpm: number;
  charDelayMs(): number;
  extraPauseMs(
    char: string,
    prev: string | undefined,
    atLineStart: boolean,
  ): number;
};

export function resolveTyping(
  typing: ComputerTypingOptions | undefined,
  random: () => number = Math.random,
): ResolvedTyping {
  const profile = typing?.profile ?? "natural";
  if (profile === "instant") {
    return {
      profile,
      instant: true,
      mistakes: false,
      jitter: false,
      wpm: 0,
      charDelayMs: () => 0,
      extraPauseMs: () => 0,
    };
  }
  let timing: ProfileTiming;
  let wpm: number;
  let customPause: number | undefined;
  if (profile === "custom") {
    if (typing?.wpm === undefined) {
      throw new Error("COMPUTER_INVALID_REQUEST: typing.wpm is required for custom profile");
    }
    if (!Number.isFinite(typing.wpm) || typing.wpm < 10 || typing.wpm > 200) {
      throw new Error("COMPUTER_INVALID_REQUEST: typing.wpm must be between 10 and 200");
    }
    timing = PROFILES.natural;
    wpm = typing.wpm;
    customPause = typing.pauseMs ?? 0;
  } else {
    timing = PROFILES[profile];
    const [min, max] = timing.wpm;
    wpm = min + (max - min) * random();
    customPause = typing?.pauseMs;
  }
  const jitter = typing?.jitter !== false;
  const baseMs = 60_000 / (wpm * 5);
  const jittered = (ms: number) =>
    jitter ? ms * (1 + JITTER_RANGE * (random() * 2 - 1)) : ms;
  const charDelayMs = () => Math.max(0, Math.round(jittered(baseMs)));
  const extraPauseMs = (char: string, prev: string | undefined, atLineStart: boolean) => {
    const kind = punctuationKind(char, prev, atLineStart, profile);
    if (kind === "none") {
      return 0;
    }
    if (profile === "custom") {
      const pause = customPause ?? 0;
      const multiplier = kind === "sentence" ? 2 : 1;
      return Math.max(0, Math.round(jittered(pause * multiplier)));
    }
    const source = {
      comma: timing.commaMs,
      sentence: timing.sentenceMs,
      newline: timing.newlineMs,
      symbol: timing.symbolMs,
      indent: timing.indentMs,
    }[kind];
    return Math.max(0, Math.round(jittered(source + (customPause ?? 0))));
  };
  return {
    profile,
    instant: false,
    mistakes: typing?.mistakes === true,
    jitter,
    wpm,
    charDelayMs,
    extraPauseMs,
  };
}

function wrongCharacter(char: string): string {
  if (/^[a-z]$/i.test(char)) {
    return char.toLowerCase() === "z"
      ? char === "Z"
        ? "A"
        : "a"
      : String.fromCharCode(char.charCodeAt(0) + 1);
  }
  if (/^[0-9]$/.test(char)) {
    return char === "9" ? "0" : String.fromCharCode(char.charCodeAt(0) + 1);
  }
  return "x";
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("COMPUTER_ABORTED: typing was stopped");
  }
}

export async function typeWithProfile<Result>(params: {
  driver: TypingResult;
  text: string;
  typing?: ComputerTypingOptions;
  signal?: AbortSignal;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<Result | undefined> {
  const { driver, text, signal } = params;
  const random = params.random ?? Math.random;
  const sleep = params.sleep ?? defaultSleep;
  const resolved = resolveTyping(params.typing, random);
  assertNotAborted(signal);
  let last: Result | undefined;
  const callType = async (chunk: string) => {
    assertNotAborted(signal);
    last = (await driver.typeText(chunk, signal)) as Result;
    return last;
  };
  const wait = async (ms: number) => {
    if (ms <= 0) {
      return;
    }
    assertNotAborted(signal);
    await sleep(ms);
    assertNotAborted(signal);
  };
  if (resolved.instant) {
    await callType(text);
    return last;
  }
  const graphemes = splitGraphemes(text);
  let prev: string | undefined;
  let atLineStart = true;
  for (const char of graphemes) {
    assertNotAborted(signal);
    const eligibleForMistake =
      resolved.mistakes &&
      driver.pressKey !== undefined &&
      graphemes.length > 1 &&
      /^[a-z0-9]$/i.test(char);
    if (eligibleForMistake && random() < MISTAKE_RATE) {
      const wrong = wrongCharacter(char);
      await callType(wrong);
      await wait(resolved.charDelayMs());
      assertNotAborted(signal);
      await driver.pressKey!("backspace", signal);
      await wait(resolved.charDelayMs());
    }
    await callType(char);
    const delay = resolved.charDelayMs() + resolved.extraPauseMs(char, prev, atLineStart);
    await wait(delay);
    if (char === "\n" || char === "\r\n") {
      atLineStart = true;
    } else if (char !== " " && char !== "\t") {
      atLineStart = false;
    }
    prev = char;
  }
  return last;
}
