import crypto from "node:crypto";
import fsSync from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";

export type BrandVoiceProfile = {
  id: string;
  name: string;
  voice: string;
  tone: string;
  readingLevel?: string;
  bannedWords: string[];
  preferredTerms: Record<string, string>;
  updatedAt: number;
};

export type AudienceProfile = {
  id: string;
  name: string;
  needs: string[];
  painPoints: string[];
  language?: string;
  updatedAt: number;
};

export type ResearchSource = {
  id: string;
  title: string;
  url: string;
  note?: string;
  addedAt: number;
};

export type CopyBrief = {
  id: string;
  title: string;
  goal: string;
  platform: string;
  voiceId?: string;
  audienceId?: string;
  typingStyleId?: string;
  keyMessages: string[];
  sourceIds: string[];
  createdAt: number;
  updatedAt: number;
};

export type CopyDraft = {
  version: number;
  text: string;
  notes?: string;
  createdAt: number;
};

export type FactCheckClaim = {
  claim: string;
  sourceUrl?: string;
};

export type FactCheckFinding = {
  claim: string;
  status: "supported" | "unsupported" | "needs-source";
  detail: string;
  sourceUrl?: string;
  styleMatch?: boolean;
};

export type PlatformOutput = {
  platform: string;
  version: number;
  text: string;
  characterCount: number;
  limit?: number;
  withinLimit: boolean;
  trimmed: boolean;
  createdAt: number;
};

export type CopyProject = {
  id: string;
  brief: CopyBrief;
  drafts: CopyDraft[];
  factChecks: FactCheckFinding[];
  factCheckedAt?: number;
  outputs: PlatformOutput[];
  createdAt: number;
  updatedAt: number;
};

export type TypingStyleProfile = {
  id: string;
  name: string;
  sampleLength: number;
  punctuation: Record<string, number>;
  topWords: string[];
  averageSentenceLength: number;
  averageWordLength: number;
  capitalizationRate: number;
  updatedAt: number;
};

export type CopywritingWorkspaceState = {
  version: 1;
  brandVoices: BrandVoiceProfile[];
  audiences: AudienceProfile[];
  sources: ResearchSource[];
  projects: CopyProject[];
  typingStyles: TypingStyleProfile[];
};

const PLATFORM_LIMITS: Record<string, number | undefined> = {
  x: 280,
  twitter: 280,
  instagram: 2_200,
  linkedin: 3_000,
  threads: 500,
  bluesky: 300,
  facebook: 63_206,
  email: undefined,
  blog: undefined,
  newsletter: undefined,
};

function clean(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`nightclaw copywriting: ${label} is required`);
  }
  return value.trim();
}

function optionalClean(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function cleanList(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean))]
    : [];
}

export function resolveCopywritingWorkspacePath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = optionalClean(env.NIGHTCLAW_COPYWRITING_FILE);
  if (explicit) {
    return path.resolve(explicit);
  }
  const stateDir = optionalClean(env.OPENCLAW_STATE_DIR) ?? path.join(os.homedir(), ".openclaw");
  return path.join(path.resolve(stateDir), "nightclaw-copywriting.json");
}

function emptyState(): CopywritingWorkspaceState {
  return { version: 1, brandVoices: [], audiences: [], sources: [], projects: [], typingStyles: [] };
}

function validateState(value: unknown): CopywritingWorkspaceState {
  if (!value || typeof value !== "object") {
    throw new Error("nightclaw copywriting: invalid workspace file");
  }
  const state = value as Partial<CopywritingWorkspaceState>;
  if (state.version !== 1) {
    throw new Error("nightclaw copywriting: unsupported workspace version");
  }
  if (
    !Array.isArray(state.brandVoices) ||
    !Array.isArray(state.audiences) ||
    !Array.isArray(state.sources) ||
    !Array.isArray(state.projects)
  ) {
    throw new Error("nightclaw copywriting: invalid workspace file");
  }
  if (!Array.isArray(state.typingStyles)) {
    state.typingStyles = [];
  }
  return state as CopywritingWorkspaceState;
}


function applyTypingStyle(text: string, style: TypingStyleProfile): string {
  let result = text.replace(/\s+/gu, " ").trim();
  if (style.capitalizationRate < 0.3) {
    result = result.toLowerCase();
  } else if (style.capitalizationRate > 0.7) {
    result = result.replace(/(^|[.!?]\s+)([a-z])/gu, (_match, prefix, letter) => `${prefix}${letter.toUpperCase()}`);
  }
  result = result.replace(/\s*([,;:.!?])\s*/gu, "$1 ").replace(/\s{2,}/gu, " ").trim();
  return result;
}

export class NightclawCopywritingWorkspace {
  private constructor(
    private readonly db: DatabaseSync,
    private state: CopywritingWorkspaceState,
    private readonly now: () => number,
  ) {}

  static async open(options: { filePath?: string; now?: () => number } = {}): Promise<NightclawCopywritingWorkspace> {
    const filePath = path.resolve(options.filePath ?? resolveCopywritingWorkspacePath());
    fsSync.mkdirSync(path.dirname(filePath), { recursive: true });

    // Migration path: an older JSON sidecar is converted into the SQLite store.
    let migratedState: CopywritingWorkspaceState | undefined;
    if (fsSync.existsSync(filePath)) {
      try {
        const raw = fsSync.readFileSync(filePath, "utf8");
        migratedState = validateState(JSON.parse(raw) as unknown);
        fsSync.renameSync(filePath, `${filePath}.migrated`);
      } catch {
        // The file is already SQLite or unreadable; open it as SQLite below.
      }
    }

    const db = new DatabaseSync(filePath);
    db.exec(
      "CREATE TABLE IF NOT EXISTS copywriting_state (version INTEGER PRIMARY KEY, data TEXT NOT NULL)",
    );
    if (migratedState) {
      db
        .prepare(
          "INSERT INTO copywriting_state (version, data) VALUES (1, ?) ON CONFLICT(version) DO UPDATE SET data = excluded.data",
        )
        .run(JSON.stringify(migratedState));
    }

    let state = emptyState();
    const row = db.prepare("SELECT data FROM copywriting_state WHERE version = 1").get() as
      | { data: string }
      | undefined;
    if (row) {
      state = validateState(JSON.parse(row.data) as unknown);
    }
    return new NightclawCopywritingWorkspace(db, state, options.now ?? Date.now);
  }

  async save(): Promise<void> {
    this.db
      .prepare(
        "INSERT INTO copywriting_state (version, data) VALUES (1, ?) ON CONFLICT(version) DO UPDATE SET data = excluded.data",
      )
      .run(JSON.stringify(this.state));
  }

  close(): void {
    this.db.close();
  }

  listBrandVoices(): readonly BrandVoiceProfile[] {
    return this.state.brandVoices;
  }

  listAudiences(): readonly AudienceProfile[] {
    return this.state.audiences;
  }

  listSources(): readonly ResearchSource[] {
    return this.state.sources;
  }

  listProjects(): readonly CopyProject[] {
    return this.state.projects;
  }

  listTypingStyles(): readonly TypingStyleProfile[] {
    return this.state.typingStyles;
  }

  getTypingStyle(id: string): TypingStyleProfile {
    const style = this.state.typingStyles.find((entry) => entry.id === id);
    if (!style) {
      throw new Error(`nightclaw copywriting: unknown typing style ${id}`);
    }
    return style;
  }

  setProjectTypingStyle(projectId: string, typingStyleId?: string): CopyProject {
    const project = this.project(projectId);
    const styleId = optionalClean(typingStyleId);
    if (styleId && !this.state.typingStyles.some((entry) => entry.id === styleId)) {
      throw new Error(`nightclaw copywriting: unknown typing style ${styleId}`);
    }
    if (styleId) {
      project.brief.typingStyleId = styleId;
    } else {
      delete project.brief.typingStyleId;
    }
    project.brief.updatedAt = this.now();
    project.updatedAt = project.brief.updatedAt;
    return project;
  }

  learnTypingStyle(input: { id?: string; name: string; text: string }): TypingStyleProfile {
    const name = clean(input.name, "typing style name");
    const text = clean(input.text, "typing style sample");
    const punctuationChars = [".", ",", "!", "?", ";", ":", "-", "(", ")", "'", '"', "…"];
    const punctuation: Record<string, number> = {};
    for (const char of punctuationChars) {
      punctuation[char] = 0;
    }
    for (const char of text) {
      if (Object.prototype.hasOwnProperty.call(punctuation, char)) {
        punctuation[char] = (punctuation[char] ?? 0) + 1;
      }
    }
    const words = text
      .toLowerCase()
      .replace(/[^a-z0-9\s'-]/gu, " ")
      .split(/\s+/u)
      .filter(Boolean);
    const counts = new Map<string, number>();
    for (const word of words) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    const topWords = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([word]) => word);
    const sentences = text
      .split(/[.!?]+/u)
      .map((entry) => entry.trim())
      .filter(Boolean);
    const averageSentenceLength =
      sentences.length === 0
        ? 0
        : Math.round((words.length / sentences.length) * 10) / 10;
    const averageWordLength =
      words.length === 0
        ? 0
        : Math.round((words.reduce((sum, word) => sum + word.length, 0) / words.length) * 10) / 10;
    const capitalLetters = [...text].filter((char) => char >= "A" && char <= "Z").length;
    const letters = [...text].filter((char) => /[A-Za-z]/u.test(char)).length;
    const capitalizationRate = letters === 0 ? 0 : Math.round((capitalLetters / letters) * 1000) / 1000;
    const id = optionalClean(input.id) ?? `style-${crypto.randomBytes(4).toString("hex")}`;
    const existing = this.state.typingStyles.find((entry) => entry.id === id);
    const profile: TypingStyleProfile = {
      id,
      name,
      sampleLength: text.length,
      punctuation,
      topWords,
      averageSentenceLength,
      averageWordLength,
      capitalizationRate,
      updatedAt: this.now(),
    };
    if (existing) {
      const index = this.state.typingStyles.findIndex((entry) => entry.id === id);
      if (index >= 0) {
        this.state.typingStyles[index] = profile;
      }
    } else {
      this.state.typingStyles.push(profile);
    }
    return profile;
  }

  upsertBrandVoice(input: {
    id?: string;
    name: string;
    voice: string;
    tone: string;
    readingLevel?: string;
    bannedWords?: readonly string[];
    preferredTerms?: Record<string, string>;
  }): BrandVoiceProfile {
    const id = optionalClean(input.id) ?? `voice-${crypto.randomBytes(4).toString("hex")}`;
    const existing = this.state.brandVoices.find((entry) => entry.id === id);
    const profile: BrandVoiceProfile = {
      id,
      name: clean(input.name, "brand voice name"),
      voice: clean(input.voice, "brand voice description"),
      tone: clean(input.tone, "brand voice tone"),
      ...(optionalClean(input.readingLevel) ? { readingLevel: optionalClean(input.readingLevel) } : {}),
      bannedWords: cleanList(input.bannedWords),
      preferredTerms: Object.fromEntries(
        Object.entries(input.preferredTerms ?? {})
          .map(([from, to]) => [from.trim(), typeof to === "string" ? to.trim() : ""] as const)
          .filter(([from, to]) => from && to),
      ),
      updatedAt: this.now(),
    };
    if (existing) {
      this.state.brandVoices[this.state.brandVoices.indexOf(existing)] = profile;
    } else {
      this.state.brandVoices.push(profile);
    }
    return profile;
  }

  upsertAudience(input: {
    id?: string;
    name: string;
    needs?: readonly string[];
    painPoints?: readonly string[];
    language?: string;
  }): AudienceProfile {
    const id = optionalClean(input.id) ?? `audience-${crypto.randomBytes(4).toString("hex")}`;
    const existing = this.state.audiences.find((entry) => entry.id === id);
    const profile: AudienceProfile = {
      id,
      name: clean(input.name, "audience name"),
      needs: cleanList(input.needs),
      painPoints: cleanList(input.painPoints),
      ...(optionalClean(input.language) ? { language: optionalClean(input.language) } : {}),
      updatedAt: this.now(),
    };
    if (existing) {
      this.state.audiences[this.state.audiences.indexOf(existing)] = profile;
    } else {
      this.state.audiences.push(profile);
    }
    return profile;
  }

  addSource(input: { id?: string; title: string; url: string; note?: string }): ResearchSource {
    const url = clean(input.url, "source url");
    if (!/^https?:\/\//iu.test(url)) {
      throw new Error("nightclaw copywriting: source url must use http or https");
    }
    const id = optionalClean(input.id) ?? `source-${crypto.randomBytes(4).toString("hex")}`;
    const existing = this.state.sources.find((entry) => entry.id === id);
    const source: ResearchSource = {
      id,
      title: clean(input.title, "source title"),
      url,
      ...(optionalClean(input.note) ? { note: optionalClean(input.note) } : {}),
      addedAt: existing?.addedAt ?? this.now(),
    };
    if (existing) {
      this.state.sources[this.state.sources.indexOf(existing)] = source;
    } else {
      this.state.sources.push(source);
    }
    return source;
  }

  createBrief(input: {
    id?: string;
    title: string;
    goal: string;
    platform: string;
    voiceId?: string;
    audienceId?: string;
    typingStyleId?: string;
    keyMessages?: readonly string[];
    sourceIds?: readonly string[];
  }): CopyProject {
    const voiceId = optionalClean(input.voiceId);
    if (voiceId && !this.state.brandVoices.some((entry) => entry.id === voiceId)) {
      throw new Error(`nightclaw copywriting: unknown brand voice ${voiceId}`);
    }
    const audienceId = optionalClean(input.audienceId);
    if (audienceId && !this.state.audiences.some((entry) => entry.id === audienceId)) {
      throw new Error(`nightclaw copywriting: unknown audience ${audienceId}`);
    }
    const typingStyleId = optionalClean(input.typingStyleId);
    if (typingStyleId && !this.state.typingStyles.some((entry) => entry.id === typingStyleId)) {
      throw new Error(`nightclaw copywriting: unknown typing style ${typingStyleId}`);
    }
    const sourceIds = cleanList(input.sourceIds);
    for (const sourceId of sourceIds) {
      if (!this.state.sources.some((entry) => entry.id === sourceId)) {
        throw new Error(`nightclaw copywriting: unknown research source ${sourceId}`);
      }
    }
    const now = this.now();
    const id = optionalClean(input.id) ?? `copy-${crypto.randomBytes(4).toString("hex")}`;
    if (this.state.projects.some((entry) => entry.id === id)) {
      throw new Error(`nightclaw copywriting: project ${id} already exists`);
    }
    const brief: CopyBrief = {
      id,
      title: clean(input.title, "brief title"),
      goal: clean(input.goal, "brief goal"),
      platform: clean(input.platform, "brief platform").toLowerCase(),
      ...(voiceId ? { voiceId } : {}),
      ...(audienceId ? { audienceId } : {}),
      ...(typingStyleId ? { typingStyleId } : {}),
      keyMessages: cleanList(input.keyMessages),
      sourceIds,
      createdAt: now,
      updatedAt: now,
    };
    const project: CopyProject = {
      id,
      brief,
      drafts: [],
      factChecks: [],
      outputs: [],
      createdAt: now,
      updatedAt: now,
    };
    this.state.projects.push(project);
    return project;
  }

  private project(projectId: string): CopyProject {
    const project = this.state.projects.find((entry) => entry.id === projectId);
    if (!project) {
      throw new Error(`nightclaw copywriting: unknown project ${projectId}`);
    }
    return project;
  }

  getProject(projectId: string): CopyProject {
    return this.project(projectId);
  }

  addDraft(projectId: string, input: { text: string; notes?: string }): CopyDraft {
    const project = this.project(projectId);
    const draft: CopyDraft = {
      version: project.drafts.length + 1,
      text: clean(input.text, "draft text"),
      ...(optionalClean(input.notes) ? { notes: optionalClean(input.notes) } : {}),
      createdAt: this.now(),
    };
    project.drafts.push(draft);
    project.updatedAt = draft.createdAt;
    return draft;
  }

  runFactCheck(projectId: string, claims: readonly FactCheckClaim[]): FactCheckFinding[] {
    const project = this.project(projectId);
    if (claims.length === 0) {
      throw new Error("nightclaw copywriting: fact check needs at least one claim");
    }
    const allowedSources = new Set(
      (project.brief.sourceIds.length > 0
        ? this.state.sources.filter((source) => project.brief.sourceIds.includes(source.id))
        : this.state.sources
      ).map((source) => source.url),
    );
    const style = project.brief.typingStyleId
      ? this.state.typingStyles.find((entry) => entry.id === project.brief.typingStyleId)
      : undefined;
    const findings = claims.map((entry): FactCheckFinding => {
      const claim = clean(entry.claim, "fact check claim");
      const sourceUrl = optionalClean(entry.sourceUrl);
      const styleMatch = style
        ? style.topWords.some((word) => claim.toLowerCase().includes(word))
        : undefined;
      if (!sourceUrl) {
        return {
          claim,
          status: "needs-source",
          detail: "no research source URL was provided for this claim",
          ...(styleMatch !== undefined ? { styleMatch } : {}),
        };
      }
      if (!/^https?:\/\//iu.test(sourceUrl) || !allowedSources.has(sourceUrl)) {
        return {
          claim,
          status: "unsupported",
          detail: "source URL is not linked in the brief or research workspace",
          sourceUrl,
          ...(styleMatch !== undefined ? { styleMatch } : {}),
        };
      }
      return {
        claim,
        status: "supported",
        detail: "source URL is linked in the brief or research workspace",
        sourceUrl,
        ...(styleMatch !== undefined ? { styleMatch } : {}),
      };
    });
    project.factChecks = findings;
    project.factCheckedAt = this.now();
    project.updatedAt = project.factCheckedAt;
    return findings;
  }

  renderPlatformOutput(
    projectId: string,
    platform: string,
    options: { limit?: number } = {},
  ): PlatformOutput {
    const project = this.project(projectId);
    const draft = project.drafts.at(-1);
    if (!draft) {
      throw new Error(`nightclaw copywriting: project ${projectId} has no draft to render`);
    }
    const normalizedPlatform = clean(platform, "platform").toLowerCase();
    const limit = options.limit ?? PLATFORM_LIMITS[normalizedPlatform];
    const voiceId = project.brief.voiceId;
    const voice = voiceId ? this.state.brandVoices.find((entry) => entry.id === voiceId) : undefined;
    let text = draft.text;
    if (voice) {
      for (const word of voice.bannedWords) {
        const pattern = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\b`, "giu");
        text = text.replace(pattern, "");
      }
      for (const [from, to] of Object.entries(voice.preferredTerms)) {
        const pattern = new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\b`, "giu");
        text = text.replace(pattern, to);
      }
      text = text.replace(/[ \t]{2,}/gu, " ").trim();
    }
    const typingStyle = project.brief.typingStyleId
      ? this.state.typingStyles.find((entry) => entry.id === project.brief.typingStyleId)
      : undefined;
    if (typingStyle) {
      text = applyTypingStyle(text, typingStyle);
    }
    let trimmed = false;
    if (typeof limit === "number" && limit > 0 && text.length > limit) {
      text = `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
      trimmed = true;
    }
    const output: PlatformOutput = {
      platform: normalizedPlatform,
      version: project.outputs.filter((entry) => entry.platform === normalizedPlatform).length + 1,
      text,
      characterCount: text.length,
      ...(typeof limit === "number" ? { limit } : {}),
      withinLimit: typeof limit === "number" ? text.length <= limit : true,
      trimmed,
      createdAt: this.now(),
    };
    project.outputs.push(output);
    project.updatedAt = output.createdAt;
    return output;
  }
}
