import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { NightclawCopywritingWorkspace } from "./nightclaw-copywriting.js";

async function workspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-copy-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "copywriting.json");
  let now = 100;
  const store = await NightclawCopywritingWorkspace.open({ filePath, now: () => (now += 10) });
  return { filePath, store };
}

describe("NightClaw copywriting workspace", () => {
  it("stores brand voice, audience, brief, research links, and draft versions on disk", async () => {
    const { filePath, store } = await workspace();
    const voice = store.upsertBrandVoice({
      name: "NightClaw plain voice",
      voice: "Short, direct sentences with active verbs",
      tone: "calm and practical",
      bannedWords: ["leverage", "revolutionize"],
      preferredTerms: { utilize: "use" },
    });
    const audience = store.upsertAudience({
      name: "Busy developers",
      needs: ["deploy in minutes"],
      painPoints: ["slow setup"],
      language: "English",
    });
    const source = store.addSource({
      title: "Install guide",
      url: "https://docs.example.com/install",
      note: "Official setup steps",
    });
    const project = store.createBrief({
      title: "Launch post",
      goal: "Get developers to try the installer",
      platform: "x",
      voiceId: voice.id,
      audienceId: audience.id,
      keyMessages: ["one command install"],
      sourceIds: [source.id],
    });
    expect(project.brief.voiceId).toBe(voice.id);
    store.addDraft(project.id, { text: "First draft" });
    store.addDraft(project.id, { text: "Second draft", notes: "tightened the opening" });
    await store.save();

    const reloaded = await NightclawCopywritingWorkspace.open({ filePath });
    expect(reloaded.listBrandVoices()).toHaveLength(1);
    expect(reloaded.listAudiences()).toHaveLength(1);
    expect(reloaded.listSources()[0]?.url).toBe("https://docs.example.com/install");
    expect(reloaded.getProject(project.id).drafts).toMatchObject([
      { version: 1, text: "First draft" },
      { version: 2, text: "Second draft", notes: "tightened the opening" },
    ]);
  });

  it("validates that brief references exist", async () => {
    const { store } = await workspace();
    expect(() => store.createBrief({ title: "x", goal: "y", platform: "x", voiceId: "missing" })).toThrow(
      /unknown brand voice/,
    );
    expect(() => store.createBrief({ title: "x", goal: "y", platform: "x", audienceId: "missing" })).toThrow(
      /unknown audience/,
    );
    expect(() => store.createBrief({ title: "x", goal: "y", platform: "x", sourceIds: ["missing"] })).toThrow(
      /unknown research source/,
    );
    expect(() => store.addSource({ title: "bad", url: "file:///etc/passwd" })).toThrow(/http or https/);
  });

  it("fact-checks claims against linked research sources", async () => {
    const { store } = await workspace();
    const linked = store.addSource({ title: "Spec", url: "https://example.com/spec" });
    const unlinked = store.addSource({ title: "Other", url: "https://example.com/other" });
    const project = store.createBrief({
      title: "Post",
      goal: "Announce v2",
      platform: "linkedin",
      sourceIds: [linked.id],
    });
    const findings = store.runFactCheck(project.id, [
      { claim: "v2 is out", sourceUrl: "https://example.com/spec" },
      { claim: "v2 doubles speed", sourceUrl: unlinked.url },
      { claim: "users love v2" },
    ]);
    expect(findings.map((entry) => entry.status)).toEqual(["supported", "unsupported", "needs-source"]);
    expect(store.getProject(project.id).factChecks).toEqual(findings);
    expect(() => store.runFactCheck(project.id, [])).toThrow(/at least one claim/);
  });

  it("renders platform-specific output with voice rules and character limits", async () => {
    const { store } = await workspace();
    const voice = store.upsertBrandVoice({
      name: "Plain",
      voice: "Plain",
      tone: "Direct",
      bannedWords: ["leverage"],
      preferredTerms: { utilize: "use" },
    });
    const project = store.createBrief({ title: "X post", goal: "Share", platform: "x", voiceId: voice.id });
    expect(() => store.renderPlatformOutput(project.id, "x")).toThrow(/no draft/);
    store.addDraft(project.id, {
      text: "We leverage our tools to utilize one command. " + "a".repeat(300),
    });
    const x = store.renderPlatformOutput(project.id, "x");
    expect(x.text).not.toMatch(/leverage/);
    expect(x.text).toContain("use one command");
    expect(x.limit).toBe(280);
    expect(x.withinLimit).toBe(true);
    expect(x.trimmed).toBe(true);
    expect(x.characterCount).toBeLessThanOrEqual(280);
    expect(x.text.endsWith("…")).toBe(true);
    const blog = store.renderPlatformOutput(project.id, "blog");
    expect(blog.trimmed).toBe(false);
    expect(blog.withinLimit).toBe(true);
    expect(blog.limit).toBeUndefined();
    expect(blog.version).toBe(1);
    const x2 = store.renderPlatformOutput(project.id, "x");
    expect(x2.version).toBe(2);
    expect(store.getProject(project.id).outputs).toHaveLength(3);
  });
});

describe("typing style copying", () => {
  it("learns punctuation, words, and sentence statistics from a sample", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-style-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const store = await NightclawCopywritingWorkspace.open({
      filePath: path.join(dir, "style.sqlite"),
      now: () => 100,
    });
    const profile = store.learnTypingStyle({
      name: "Buffy style",
      text: "Hello, world! This is a test. Hello again.",
    });
    expect(profile.punctuation[","]).toBe(1);
    expect(profile.punctuation["!"]).toBe(1);
    expect(profile.topWords).toContain("hello");
    expect(profile.averageSentenceLength).toBeGreaterThan(0);
    expect(store.listTypingStyles()).toHaveLength(1);
    store.close();
  });
});

describe("typing style rendering", () => {
  it("lowercases rendered text for a low-capitalization style", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-style-render-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const store = await NightclawCopywritingWorkspace.open({
      filePath: path.join(dir, "style.sqlite"),
      now: () => 100,
    });
    const style = store.learnTypingStyle({
      name: "lower",
      text: "hello, world. this is a test.",
    });
    const project = store.createBrief({
      title: "Post",
      goal: "g",
      platform: "blog",
      typingStyleId: style.id,
    });
    store.addDraft(project.id, { text: "HELLO, WORLD!  THIS IS A TEST." });
    const output = store.renderPlatformOutput(project.id, "blog");
    expect(output.text).toBe("hello, world! this is a test.");
    store.close();
  });

  it("capitalizes sentence starts for a high-capitalization style", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-style-render-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const store = await NightclawCopywritingWorkspace.open({
      filePath: path.join(dir, "style.sqlite"),
      now: () => 100,
    });
    const style = store.learnTypingStyle({
      name: "upper",
      text: "HELLO, WORLD! THIS IS A TEST.",
    });
    const project = store.createBrief({
      title: "Post",
      goal: "g",
      platform: "blog",
      typingStyleId: style.id,
    });
    store.addDraft(project.id, { text: "hello, world. this is a test." });
    const output = store.renderPlatformOutput(project.id, "blog");
    expect(output.text).toBe("Hello, world. This is a test.");
    store.close();
  });

  it("normalizes punctuation spacing in rendered text", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-style-render-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const store = await NightclawCopywritingWorkspace.open({
      filePath: path.join(dir, "style.sqlite"),
      now: () => 100,
    });
    const style = store.learnTypingStyle({
      name: "punct",
      text: "hello, world.",
    });
    const project = store.createBrief({
      title: "Post",
      goal: "g",
      platform: "blog",
      typingStyleId: style.id,
    });
    store.addDraft(project.id, { text: "Hello ,world .  This is a test ." });
    const output = store.renderPlatformOutput(project.id, "blog");
    expect(output.text).toBe("hello, world. this is a test.");
    store.close();
  });

  it("reports styleMatch in fact-check findings when a typing style is set", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-style-fact-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const store = await NightclawCopywritingWorkspace.open({
      filePath: path.join(dir, "style.sqlite"),
      now: () => 100,
    });
    const style = store.learnTypingStyle({
      name: "words",
      text: "hello world test",
    });
    const linked = store.addSource({ title: "Spec", url: "https://example.com/spec" });
    const project = store.createBrief({
      title: "Post",
      goal: "g",
      platform: "blog",
      sourceIds: [linked.id],
      typingStyleId: style.id,
    });
    const findings = store.runFactCheck(project.id, [
      { claim: "hello world", sourceUrl: "https://example.com/spec" },
      { claim: "goodbye", sourceUrl: "https://example.com/spec" },
    ]);
    expect(findings[0]?.styleMatch).toBe(true);
    expect(findings[1]?.styleMatch).toBe(false);
    store.close();
  });

  it("omits styleMatch when no typing style is set", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-style-fact-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const store = await NightclawCopywritingWorkspace.open({
      filePath: path.join(dir, "style.sqlite"),
      now: () => 100,
    });
    const linked = store.addSource({ title: "Spec", url: "https://example.com/spec" });
    const project = store.createBrief({
      title: "Post",
      goal: "g",
      platform: "blog",
      sourceIds: [linked.id],
    });
    const findings = store.runFactCheck(project.id, [
      { claim: "hello world", sourceUrl: "https://example.com/spec" },
    ]);
    expect(findings[0]?.styleMatch).toBeUndefined();
    store.close();
  });
});
