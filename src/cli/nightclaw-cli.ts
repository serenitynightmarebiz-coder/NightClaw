import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command } from "commander";
import { loadConfig } from "../config/config.js";
import { createNightclawCheckpoint, readNightclawCheckpoint, resolveNightclawResume, writeNightclawCheckpoint } from "../infra/nightclaw-checkpoint.js";
import { runDreamingPass, type DreamingFact, type DreamingCard } from "../infra/nightclaw-dreaming.js";
import {
  appendDreamingQuirk,
  readDreamingCards,
  readDreamingQuirks,
  readDreamingFacts,
  resolveNightclawDreamingStateDir,
  writeDreamingCards,
  writeDreamingFacts,
} from "../infra/nightclaw-dreaming-state.js";
import { runNightclawRuntimeEntry } from "../infra/nightclaw-runtime-entry.js";
import { NightclawCopywritingWorkspace } from "../infra/nightclaw-copywriting.js";
import { copyTextBetweenWindows } from "../infra/nightclaw-window-copy.js";
import {
  compareHumanQaReports,
  formatHumanQaResult,
  readHumanQaReport,
  type HumanQaScenario,
} from "../infra/nightclaw-qa-report.js";
import { getNightclawResourceGuard } from "../infra/nightclaw-resource-guard.js";
import {
  applySelfHygiene,
  planSelfHygiene,
  type SelfHygieneInput,
} from "../infra/nightclaw-self-hygiene.js";
import {
  disableNightclawRemote,
  enableNightclawRemote,
  formatNightclawRemoteStatus,
  getNightclawRemoteStatus,
  probeNightclawTailscale,
  rotateNightclawRemotePassword,
} from "../infra/nightclaw-remote.js";
import { createNightclawRemoteDeps } from "../infra/nightclaw-remote-runtime.js";
import { runExec } from "../process/exec.js";
import {
  readNightclawCurrentRelease,
  rollbackNightclawRelease,
} from "../update/nightclaw-release.js";

async function collectHygieneInput(ownerEnabledCleanup: boolean): Promise<SelfHygieneInput> {
  const now = Date.now();
  const { stdout } = await runExec("ps", ["-eo", "pid=,ppid=,comm=,args="], { timeoutMs: 5_000 });
  const processes = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const match = /^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(line);
      if (!match) {
        return [];
      }
      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      const name = match[3] ?? "";
      const commandLine = match[4] ?? "";
      const ownedByNightclaw = /nightclaw|openclaw/iu.test(`${name} ${commandLine}`);
      if (pid === process.pid) {
        return [];
      }
      return [
        {
          pid,
          name,
          commandLine,
          ownedByNightclaw,
          orphaned: ownedByNightclaw && ppid === 1,
        },
      ];
    });
  const tempFiles: SelfHygieneInput["tempFiles"][number][] = [];
  const logs: SelfHygieneInput["logs"][number][] = [];
  const tempDir = os.tmpdir();
  let entries: Array<{ name: string }> = [];
  try {
    entries = (await fs.readdir(tempDir, { withFileTypes: true })).slice(0, 500);
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const name = String(entry.name);
    if (!/^(?:nightclaw|openclaw)[-_]/iu.test(name)) {
      continue;
    }
    const fullPath = path.join(tempDir, name);
    try {
      const info = await fs.stat(fullPath);
      if (/\.log$/iu.test(name)) {
        logs.push({ path: fullPath, sizeBytes: info.size });
      } else {
        tempFiles.push({ path: fullPath, ageMs: now - info.mtimeMs, ownedByNightclaw: true });
      }
    } catch {
      // The entry disappeared while the command was running.
    }
  }
  return { processes, tempFiles, logs, now, ownerEnabledCleanup };
}

async function printRemoteStatus(json: boolean): Promise<void> {
  const config = await loadConfig();
  const password = await createNightclawRemoteDeps().readPassword();
  let dnsName: string | undefined;
  try {
    const probe = await probeNightclawTailscale((command, args) => runExec(command, args));
    dnsName = probe.dnsName;
  } catch {}
  const status = getNightclawRemoteStatus({
    config,
    passwordConfigured: Boolean(password),
    ...(dnsName ? { dnsName } : {}),
  });
  console.log(json ? JSON.stringify(status) : formatNightclawRemoteStatus(status));
}

export function registerNightclawCli(program: Command): void {
  const nightclaw = program
    .command("nightclaw")
    .description("NightClaw owner remote access and self-release helpers");

  const remote = nightclaw
    .command("remote")
    .description("Owner-only Control UI link over Tailscale Funnel with password auth");

  remote
    .command("status")
    .description("Show remote access state without the password")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      await printRemoteStatus(options.json === true);
    });

  remote
    .command("on")
    .description("Enable the owner-only public HTTPS link")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const result = await enableNightclawRemote(createNightclawRemoteDeps());
      if (!result.ok) {
        if (options.json === true) {
          console.log(JSON.stringify(result));
        } else {
          console.error(result.setup);
        }
        process.exitCode = 1;
        return;
      }
      if (options.json === true) {
        console.log(JSON.stringify(result));
        return;
      }
      console.log(`Remote access is on: ${result.url}`);
      console.log("Gateway bind: loopback. Auth mode: password. Password is never put in the URL.");
      if (result.passwordGenerated && result.password) {
        console.log(`Password (shown once, store it safely): ${result.password}`);
      } else {
        console.log("Using the existing gateway password.");
      }
    });

  remote
    .command("off")
    .description("Disable Funnel, revoke paired browser tokens, and clear the password")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const status = await disableNightclawRemote(createNightclawRemoteDeps());
      console.log(options.json === true ? JSON.stringify(status) : formatNightclawRemoteStatus(status));
    });

  remote
    .command("rotate")
    .description("Rotate the remote access password")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const result = await rotateNightclawRemotePassword(createNightclawRemoteDeps());
      if (!result.ok) {
        if (options.json === true) {
          console.log(JSON.stringify(result));
        } else {
          console.error(result.reason);
        }
        process.exitCode = 1;
        return;
      }
      if (options.json === true) {
        console.log(JSON.stringify(result));
        return;
      }
      console.log("Remote password rotated. Pair browsers again if needed.");
      console.log(`New password (shown once, store it safely): ${result.password}`);
    });

  const release = nightclaw
    .command("release")
    .description("Inspect or roll back a NightClaw staged release");

  release
    .command("status")
    .description("Show the active release")
    .option("--install-root <dir>", "Install directory with current and releases/", ".")
    .option("--json", "Print JSON")
    .action(async (options: { installRoot: string; json?: boolean }) => {
      const installRoot = path.resolve(options.installRoot);
      const active = await readNightclawCurrentRelease(installRoot);
      const payload = { installRoot, activeReleaseId: active ?? null };
      console.log(options.json === true ? JSON.stringify(payload) : `Active release: ${active ?? "unknown"}`);
    });

  release
    .command("rollback")
    .description("Point current back to the previous release and restart the Gateway")
    .option("--install-root <dir>", "Install directory with current and releases/", ".")
    .option("--json", "Print JSON")
    .action(async (options: { installRoot: string; json?: boolean }) => {
      const installRoot = path.resolve(options.installRoot);
      const result = await rollbackNightclawRelease({
        installRoot,
        supervisor: {
          restart: async () => {
            await runExec("openclaw", ["gateway", "restart"], { timeoutMs: 60_000 });
          },
        },
      });
      console.log(options.json === true ? JSON.stringify(result) : JSON.stringify(result));
      if (!result.rolledBack) {
        process.exitCode = 1;
      }
    });

  nightclaw
    .command("budget")
    .description("Show the shared NightClaw resource admission policy and memory budget")
    .option("--json", "Print JSON")
    .action((options: { json?: boolean }) => {
      const guard = getNightclawResourceGuard();
      const payload = {
        admissionPolicy: guard.admissionPolicy(),
        currentJob: guard.current() ?? null,
        pendingJobs: guard.pending(),
      };
      console.log(options.json === true ? JSON.stringify(payload) : JSON.stringify(payload, null, 2));
    });

  nightclaw
    .command("hygiene")
    .description("Plan or apply cleanup of stale NightClaw temp files, logs, and orphan processes")
    .option("--apply", "Apply cleanup for owner-approved NightClaw-owned items")
    .option("--json", "Print JSON")
    .action(async (options: { apply?: boolean; json?: boolean }) => {
      const plan = planSelfHygiene(await collectHygieneInput(options.apply === true));
      const applied =
        options.apply === true
          ? await applySelfHygiene(plan, {
              stopProcess: async (pid) => {
                process.kill(pid, "SIGTERM");
              },
              removeFile: async (target) => {
                await fs.rm(target, { recursive: true, force: true });
              },
              rotateLog: async (target) => {
                await fs.rename(target, `${target}.1`);
              },
            })
          : undefined;
      const payload = { plan, ...(applied ? { applied } : {}) };
      console.log(options.json === true ? JSON.stringify(payload) : JSON.stringify(payload, null, 2));
    });

  nightclaw
    .command("dream")
    .description("Run one NightClaw idle dreaming pass from JSON fact and card files")
    .option("--facts <file>", "JSON array of dreaming facts")
    .option("--cards <file>", "JSON array of completed dreaming cards")
    .option("--quiet-start <hour>", "Quiet-hours start hour", "1")
    .option("--quiet-end <hour>", "Quiet-hours end hour", "5")
    .option("--json", "Print JSON")
    .action(async (options: { facts?: string; cards?: string; quietStart: string; quietEnd: string; json?: boolean }) => {
      const stateDir = resolveNightclawDreamingStateDir();
      const facts: DreamingFact[] = options.facts
        ? (JSON.parse(await fs.readFile(path.resolve(options.facts), "utf8")) as DreamingFact[])
        : await readDreamingFacts(stateDir);
      const cards: DreamingCard[] = options.cards
        ? (JSON.parse(await fs.readFile(path.resolve(options.cards), "utf8")) as DreamingCard[])
        : await readDreamingCards(stateDir);
      const result = await runDreamingPass({
        now: Date.now(),
        quietHours: { startHour: Number(options.quietStart), endHour: Number(options.quietEnd) },
        ownerActive: () => false,
        urgentGoalActive: async () => false,
        facts,
        completedCards: cards,
        writeFact: async (entry) => {
          const current = await readDreamingFacts(stateDir);
          const merged = new Set(entry.mergedFrom);
          const next = current.filter((fact) => !merged.has(fact.id) || fact.text === entry.text);
          next.push({ id: crypto.randomUUID(), text: entry.text, updatedAt: entry.updatedAt });
          await writeDreamingFacts(stateDir, next);
        },
        deleteFact: async (id) => {
          const current = await readDreamingFacts(stateDir);
          await writeDreamingFacts(stateDir, current.filter((fact) => fact.id !== id));
        },
        summarizeCard: async (card, summary) => {
          const current = await readDreamingCards(stateDir);
          const index = current.findIndex((entry) => entry.id === card.id);
          if (index >= 0) {
            const existing = current[index];
            if (existing) {
              current[index] = { ...existing, notes: summary };
              await writeDreamingCards(stateDir, current);
            }
          }
        },
        archiveCard: async (id, reason) => {
          const current = await readDreamingCards(stateDir);
          const index = current.findIndex((entry) => entry.id === id);
          if (index >= 0) {
            const existing = current[index];
            if (existing) {
              current[index] = { ...existing, archivedAt: Date.now(), notes: [existing.notes, reason].filter(Boolean).join(" ") };
              await writeDreamingCards(stateDir, current);
            }
          }
        },
        writeQuirk: async (line) => {
          await appendDreamingQuirk(stateDir, line);
        },
        readQuirks: () => readDreamingQuirks(stateDir),
      });
      console.log(options.json === true ? JSON.stringify(result) : JSON.stringify(result, null, 2));
    });

  nightclaw
    .command("experiment")
    .description("Run a NightClaw shadow-workspace experiment using shell apply and test commands")
    .requiredOption("--repo <dir>", "Repository directory")
    .option("--base <ref>", "Base ref", "HEAD")
    .requiredOption("--apply <command>", "Shell command to apply in the worktree")
    .requiredOption("--test <command>", "Shell command to test in the worktree")
    .option("--json", "Print JSON")
    .action(async (options: { repo: string; base: string; apply: string; test: string; json?: boolean }) => {
      const result = await runNightclawRuntimeEntry({
        repoDir: options.repo,
        baseRef: options.base,
        apply: options.apply,
        test: options.test,
      });
      console.log(options.json === true ? JSON.stringify(result) : JSON.stringify(result, null, 2));
      if (!result.ok) {
        process.exitCode = 1;
      }
    });

  nightclaw
    .command("dream-import")
    .description("Import dreaming input files from JSON exports")
    .option("--facts-file <file>", "JSON file with dreaming facts")
    .option("--cards-file <file>", "JSON file with completed Workboard cards")
    .option("--urgent-goals-file <file>", "JSON file with urgent goals")
    .option("--state-dir <dir>", "Dreaming state directory")
    .action(async (options: { factsFile?: string; cardsFile?: string; urgentGoalsFile?: string; stateDir?: string }) => {
      const { resolveNightclawDreamingStateDir } = await import("../infra/nightclaw-dreaming-state.js");
      const stateDir = options.stateDir ? path.resolve(options.stateDir) : resolveNightclawDreamingStateDir();
      const { mkdirSync } = await import("node:fs");
      mkdirSync(stateDir, { recursive: true });
      if (options.factsFile) {
        const facts = JSON.parse(await fs.readFile(path.resolve(options.factsFile), "utf8"));
        await fs.writeFile(path.join(stateDir, "nightclaw-dreaming-facts.json"), JSON.stringify(facts, null, 2), "utf8");
      }
      if (options.cardsFile) {
        const cards = JSON.parse(await fs.readFile(path.resolve(options.cardsFile), "utf8"));
        await fs.writeFile(path.join(stateDir, "nightclaw-dreaming-cards.json"), JSON.stringify(cards, null, 2), "utf8");
      }
      if (options.urgentGoalsFile) {
        const goals = JSON.parse(await fs.readFile(path.resolve(options.urgentGoalsFile), "utf8"));
        await fs.writeFile(path.join(stateDir, "nightclaw-urgent-goals.json"), JSON.stringify(goals, null, 2), "utf8");
      }
      console.log(`synced dreaming inputs into ${stateDir}`);
    });

  const qa = nightclaw
    .command("qa")
    .description("Compare saved human-style QA reports to detect regressions");

  qa.command("compare")
    .description("Compare a current QA report with a baseline report")
    .requiredOption("--baseline <file>", "Baseline report.json")
    .requiredOption("--current <file>", "Current report.json")
    .option("--json", "Print JSON")
    .action(async (options: { baseline: string; current: string; json?: boolean }) => {
      const [baseline, current] = await Promise.all([
        readHumanQaReport(path.resolve(options.baseline)),
        readHumanQaReport(path.resolve(options.current)),
      ]);
      const comparison = compareHumanQaReports(baseline, current);
      if (options.json === true) {
        console.log(JSON.stringify({ baselineReportId: baseline.id, currentReportId: current.id, comparison }));
      } else {
        console.log(
          [
            `baseline=${baseline.id} current=${current.id}`,
            `newFailures=${comparison.newFailures.join(",") || "none"} fixed=${comparison.fixedFailures.join(",") || "none"}`,
            `changedScreenshots=${comparison.changedScreenshots.join(",") || "none"} regression=${comparison.regression}`,
          ].join("\n"),
        );
      }
      if (comparison.regression) {
        process.exitCode = 1;
      }
    });

  qa
    .command("run")
    .description("Run a human-style QA scenario and write report.json")
    .requiredOption("--scenario <file>", "Scenario JSON file")
    .requiredOption("--out <dir>", "Output directory")
    .option("--json", "Print JSON")
    .action(async (options: { scenario: string; out: string; json?: boolean }) => {
      const scenario = JSON.parse(await fs.readFile(path.resolve(options.scenario), "utf8")) as HumanQaScenario;
      const { runHumanQaScenario } = await import("../infra/nightclaw-qa-report.js");
      const report = await runHumanQaScenario({
        scenario,
        outputDir: path.resolve(options.out),
        execute: async (step) => {
          try {
            const { stdout } = await runExec("sh", ["-c", step.action], { timeoutMs: 60_000 });
            return { observed: stdout.trim(), ok: true };
          } catch (error) {
            return { observed: String(error), ok: false, error: String(error) };
          }
        },
      });
      await fs.mkdir(path.resolve(options.out), { recursive: true });
      await fs.writeFile(path.join(path.resolve(options.out), "report.json"), JSON.stringify(report, null, 2), "utf8");
      if (options.json === true) {
        console.log(JSON.stringify(report));
      } else {
        console.log(`status=${report.status} steps=${report.steps.length} failures=${report.failures.length}`);
      }
      if (report.status === "failed") {
        process.exitCode = 1;
      }
    });

  qa.command("show")
    .description("Print a saved QA report summary")
    .requiredOption("--report <file>", "Report report.json")
    .option("--json", "Print JSON")
    .action(async (options: { report: string; json?: boolean }) => {
      const report = await readHumanQaReport(path.resolve(options.report));
      console.log(options.json === true ? JSON.stringify(report) : formatHumanQaResult(report, path.resolve(options.report)));
      if (report.status === "failed") {
        process.exitCode = 1;
      }
    });

  const copywriting = nightclaw
    .command("copywriting")
    .description("Inspect or edit the NightClaw copywriting workspace");

  copywriting
    .command("summary")
    .description("Print counts and project ids from the copywriting workspace")
    .option("--file <file>", "Copywriting SQLite store path")
    .option("--json", "Print JSON")
    .action(async (options: { file?: string; json?: boolean }) => {
      const store = await NightclawCopywritingWorkspace.open(
        options.file ? { filePath: path.resolve(options.file) } : {},
      );
      const payload = {
        brandVoices: store.listBrandVoices().length,
        audiences: store.listAudiences().length,
        sources: store.listSources().length,
        projects: store.listProjects().map((project) => project.id),
      };
      console.log(options.json === true ? JSON.stringify(payload) : JSON.stringify(payload, null, 2));
      store.close();
    });

  copywriting
    .command("add-voice")
    .description("Create or update a brand voice profile")
    .requiredOption("--name <name>", "Brand voice name")
    .requiredOption("--voice <voice>", "Brand voice description")
    .requiredOption("--tone <tone>", "Brand voice tone")
    .option("--file <file>", "Copywriting SQLite store path")
    .option("--id <id>", "Brand voice id")
    .option("--json", "Print JSON")
    .action(async (options: { name: string; voice: string; tone: string; file?: string; id?: string; json?: boolean }) => {
      const store = await NightclawCopywritingWorkspace.open(
        options.file ? { filePath: path.resolve(options.file) } : {},
      );
      const profile = store.upsertBrandVoice({
        ...(options.id ? { id: options.id } : {}),
        name: options.name,
        voice: options.voice,
        tone: options.tone,
      });
      await store.save();
      console.log(options.json === true ? JSON.stringify(profile) : JSON.stringify(profile, null, 2));
      store.close();
    });

  copywriting
    .command("learn-style")
    .description("Learn a typing style profile from a text sample")
    .requiredOption("--name <name>", "Typing style name")
    .requiredOption("--sample <file>", "Text sample file")
    .option("--file <file>", "Copywriting SQLite store path")
    .option("--id <id>", "Typing style id")
    .option("--json", "Print JSON")
    .action(async (options: { name: string; sample: string; file?: string; id?: string; json?: boolean }) => {
      const store = await NightclawCopywritingWorkspace.open(
        options.file ? { filePath: path.resolve(options.file) } : {},
      );
      const sample = await fs.readFile(path.resolve(options.sample), "utf8");
      const profile = store.learnTypingStyle({
        ...(options.id ? { id: options.id } : {}),
        name: options.name,
        text: sample,
      });
      await store.save();
      console.log(options.json === true ? JSON.stringify(profile) : JSON.stringify(profile, null, 2));
      store.close();
    });

  copywriting
    .command("brief")
    .description("Create a copywriting brief (project)")
    .requiredOption("--title <title>", "Brief title")
    .requiredOption("--goal <goal>", "Brief goal")
    .requiredOption("--platform <platform>", "Target platform")
    .option("--file <file>", "Copywriting SQLite store path")
    .option("--id <id>", "Project id")
    .option("--voice-id <id>", "Brand voice id")
    .option("--audience-id <id>", "Audience id")
    .option("--typing-style-id <id>", "Typing style id")
    .option("--json", "Print JSON")
    .action(async (options: { title: string; goal: string; platform: string; file?: string; id?: string; voiceId?: string; audienceId?: string; typingStyleId?: string; json?: boolean }) => {
      const store = await NightclawCopywritingWorkspace.open(options.file ? { filePath: path.resolve(options.file) } : {});
      const project = store.createBrief({
        ...(options.id ? { id: options.id } : {}),
        title: options.title,
        goal: options.goal,
        platform: options.platform,
        ...(options.voiceId ? { voiceId: options.voiceId } : {}),
        ...(options.audienceId ? { audienceId: options.audienceId } : {}),
        ...(options.typingStyleId ? { typingStyleId: options.typingStyleId } : {}),
      });
      await store.save();
      console.log(options.json === true ? JSON.stringify(project) : JSON.stringify(project, null, 2));
      store.close();
    });

  copywriting
    .command("draft")
    .description("Append a draft version to a project")
    .requiredOption("--project <id>", "Project id")
    .requiredOption("--text <text>", "Draft text")
    .option("--file <file>", "Copywriting SQLite store path")
    .option("--notes <notes>", "Draft notes")
    .option("--json", "Print JSON")
    .action(async (options: { project: string; text: string; file?: string; notes?: string; json?: boolean }) => {
      const store = await NightclawCopywritingWorkspace.open(options.file ? { filePath: path.resolve(options.file) } : {});
      const draft = store.addDraft(options.project, { text: options.text, ...(options.notes ? { notes: options.notes } : {}) });
      await store.save();
      console.log(options.json === true ? JSON.stringify(draft) : JSON.stringify(draft, null, 2));
      store.close();
    });

  copywriting
    .command("fact-check")
    .description("Run fact checks on a project")
    .requiredOption("--project <id>", "Project id")
    .requiredOption("--claims <file>", "JSON file with claims array")
    .option("--file <file>", "Copywriting SQLite store path")
    .option("--json", "Print JSON")
    .action(async (options: { project: string; claims: string; file?: string; json?: boolean }) => {
      const store = await NightclawCopywritingWorkspace.open(options.file ? { filePath: path.resolve(options.file) } : {});
      const claims = JSON.parse(await fs.readFile(path.resolve(options.claims), "utf8"));
      const findings = store.runFactCheck(options.project, claims);
      await store.save();
      console.log(options.json === true ? JSON.stringify(findings) : JSON.stringify(findings, null, 2));
      store.close();
    });

  copywriting
    .command("render")
    .description("Render a platform output from the latest draft")
    .requiredOption("--project <id>", "Project id")
    .requiredOption("--platform <platform>", "Target platform")
    .option("--file <file>", "Copywriting SQLite store path")
    .option("--limit <number>", "Character limit")
    .option("--json", "Print JSON")
    .action(async (options: { project: string; platform: string; file?: string; limit?: string; json?: boolean }) => {
      const store = await NightclawCopywritingWorkspace.open(options.file ? { filePath: path.resolve(options.file) } : {});
      const output = store.renderPlatformOutput(options.project, options.platform, options.limit ? { limit: Number(options.limit) } : {});
      await store.save();
      console.log(options.json === true ? JSON.stringify(output) : JSON.stringify(output, null, 2));
      store.close();
    });

  nightclaw
    .command("window-copy")
    .description("Read text from one window and type it slowly into another window")
    .requiredOption("--from <id>", "Source window id")
    .requiredOption("--to <id>", "Target window id")
    .option("--wpm <number>", "Typing speed in words per minute", "40")
    .option("--json", "Print JSON")
    .action(async (options: { from: string; to: string; wpm: string; json?: boolean }) => {
      const stateDir = resolveNightclawDreamingStateDir();
      const fallbackDriver = {
        readText: async (windowId: string) => {
          const candidates = [
            path.join(stateDir, `window-${windowId}.json`),
            path.join(stateDir, `window-${windowId}.txt`),
          ];
          for (const candidate of candidates) {
            try {
              return await fs.readFile(candidate, "utf8");
            } catch {
              // Try the next fallback file.
            }
          }
          throw new Error(`window-copy: no saved state file for ${windowId}`);
        },
        typeText: async (windowId: string, text: string) => {
          await fs.mkdir(stateDir, { recursive: true });
          await fs.appendFile(path.join(stateDir, `window-${windowId}-typed.txt`), text, "utf8");
        },
        sleep: async (milliseconds: number) => {
          await new Promise((resolve) => setTimeout(resolve, milliseconds));
        },
      };
      const driver = {
        readText: async (windowId: string) => {
          const list = await runExec("cua-driver", ["call", "list_windows", "{}"], { timeoutMs: 60_000 });
          const parsed = JSON.parse(list.stdout) as { windows?: Array<{ pid?: number; window_id?: number }> };
          const match = (parsed.windows ?? []).find((entry) => String(entry.pid) === String(windowId) || String(entry.window_id) === String(windowId));
          const pid = match?.pid ?? Number(windowId);
          const { stdout } = await runExec("cua-driver", ["call", "get_window_state", JSON.stringify({ pid })], {
            timeoutMs: 60_000,
          });
          return stdout;
        },
        typeText: async (windowId: string, text: string) => {
          const list = await runExec("cua-driver", ["call", "list_windows", "{}"], { timeoutMs: 60_000 });
          const parsed = JSON.parse(list.stdout) as { windows?: Array<{ pid?: number; window_id?: number }> };
          const match = (parsed.windows ?? []).find((entry) => String(entry.pid) === String(windowId) || String(entry.window_id) === String(windowId));
          const pid = match?.pid ?? Number(windowId);
          try {
            await runExec("cua-driver", ["call", "bring_to_front", JSON.stringify({ pid })], { timeoutMs: 60_000 });
          } catch {
            // Best effort; type_text may still work.
          }
          await runExec(
            "cua-driver",
            ["call", "type_text", JSON.stringify({ text, pid, delivery_mode: "foreground" })],
            { timeoutMs: 60_000 },
          );
        },
        sleep: async (milliseconds: number) => {
          await new Promise((resolve) => setTimeout(resolve, milliseconds));
        },
      };
      const result = await copyTextBetweenWindows({
        from: options.from,
        to: options.to,
        wordsPerMinute: Number(options.wpm),
        driver,
        fallback: fallbackDriver,
      });
      console.log(options.json === true ? JSON.stringify(result) : JSON.stringify(result, null, 2));
    });

  const checkpoint = nightclaw
    .command("checkpoint")
    .description("Inspect NightClaw structured resume checkpoints");

  checkpoint
    .command("show")
    .description("Validate and print a checkpoint file")
    .requiredOption("--file <file>", "Checkpoint JSON file")
    .option("--json", "Print JSON")
    .action(async (options: { file: string; json?: boolean }) => {
      const loaded = await readNightclawCheckpoint(path.resolve(options.file));
      if (!loaded) {
        console.error(`No checkpoint at ${path.resolve(options.file)}`);
        process.exitCode = 1;
        return;
      }
      console.log(options.json === true ? JSON.stringify(loaded) : JSON.stringify(loaded, null, 2));
    });

  checkpoint
    .command("write")
    .description("Write a NightClaw checkpoint")
    .requiredOption("--file <file>", "Checkpoint JSON file")
    .requiredOption("--objective <text>", "Checkpoint objective")
    .option("--status <status>", "active|paused|blocked|done", "active")
    .option("--json", "Print JSON")
    .action(async (options: { file: string; objective: string; status?: string; json?: boolean }) => {
      const cp = createNightclawCheckpoint({
        objective: options.objective,
        status: (options.status as "active" | "paused" | "blocked" | "done") ?? "active",
      });
      await writeNightclawCheckpoint(path.resolve(options.file), cp);
      console.log(options.json === true ? JSON.stringify(cp) : `checkpoint=${cp.checkpointId} status=${cp.status}`);
    });

  checkpoint
    .command("resume")
    .description("Resolve a NightClaw checkpoint for resume")
    .requiredOption("--file <file>", "Checkpoint JSON file")
    .option("--json", "Print JSON")
    .action(async (options: { file: string; json?: boolean }) => {
      const loaded = await readNightclawCheckpoint(path.resolve(options.file));
      if (!loaded) {
        console.error(`No checkpoint at ${path.resolve(options.file)}`);
        process.exitCode = 1;
        return;
      }
      const result = await resolveNightclawResume({
        checkpoint: loaded,
        verify: async () => ({ stateOk: true }),
      });
      console.log(options.json === true ? JSON.stringify(result) : `canResume=${result.canResume} status=${result.checkpoint.status}`);
    });
}
