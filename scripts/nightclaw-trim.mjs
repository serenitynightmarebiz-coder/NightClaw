#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

class TrimError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}:${detail}` : code);
    this.code = code;
  }
}

function runGit(root, args) {
  return spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function gitStdout(root, args) {
  const result = runGit(root, args);
  if (result.status !== 0) {
    throw new TrimError("git-failed", `${args.join(" ")} (${result.stderr.trim()})`);
  }
  return result.stdout;
}

function validateRelativePath(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TrimError("unsafe-path", `${label}:empty`);
  }
  if (
    value.includes("\\") ||
    value.includes("\0") ||
    value.startsWith("/") ||
    path.isAbsolute(value) ||
    /^[A-Za-z]:/.test(value)
  ) {
    throw new TrimError("unsafe-path", value);
  }
  const parts = value.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) {
    throw new TrimError("unsafe-path", value);
  }
}

function validateName(value, label) {
  validateRelativePath(value, label);
  if (value.includes("/")) {
    throw new TrimError("unsafe-path", value);
  }
}

function readManifest(root) {
  const manifestPath = path.join(root, "nightclaw.manifest.json");
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, "utf8");
  } catch {
    throw new TrimError("manifest-missing", manifestPath);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new TrimError("manifest-invalid", manifestPath);
  }
  if (!manifest || manifest.schemaVersion !== 1) {
    throw new TrimError("manifest-invalid", "schemaVersion");
  }
  const arrays = ["keepExtensions", "keepSkills", "removePaths", "generatedPaths"];
  for (const key of arrays) {
    if (!Array.isArray(manifest[key]) || manifest[key].some((entry) => typeof entry !== "string")) {
      throw new TrimError("manifest-invalid", key);
    }
  }
  for (const name of [...manifest.keepExtensions, ...manifest.keepSkills]) {
    validateName(name, "keep-name");
  }
  for (const value of [...manifest.removePaths, ...manifest.generatedPaths]) {
    validateRelativePath(value, "remove-path");
  }
  for (const value of manifest.generatedPaths) {
    if (value.includes("/") || value === ".git" || value === "node_modules") {
      throw new TrimError("unsafe-path", value);
    }
  }
  return manifest;
}

function assertNoSymlink(root, relativePath) {
  const parts = relativePath.split("/");
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === "ENOENT") {
        return;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new TrimError("symlink-not-allowed", parts.slice(0, index + 1).join("/"));
    }
  }
}

function hasExtensionMetadata(root, name) {
  const extensionDirectory = path.join(root, "extensions", name);
  return (
    fs.existsSync(path.join(extensionDirectory, "package.json")) ||
    fs.existsSync(path.join(extensionDirectory, "openclaw.plugin.json"))
  );
}

function listDirectoryNames(directory) {
  if (!fs.existsSync(directory)) {
    return [];
  }
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function listFiles(root, relativePath, extraArgs = []) {
  const output = gitStdout(root, [
    "ls-files",
    "-z",
    ...extraArgs,
    "--",
    relativePath,
  ]);
  return output.split("\0").filter(Boolean);
}

function countBytes(root, relativePaths) {
  let bytes = 0;
  for (const relativePath of relativePaths) {
    try {
      const stat = fs.lstatSync(path.join(root, relativePath));
      if (stat.isFile()) {
        bytes += stat.size;
      }
    } catch {
      // A tracked file can be missing from the working tree; git status reports that separately.
    }
  }
  return bytes;
}

function describeEntry(root, relativePath, kind) {
  const trackedFiles = listFiles(root, relativePath);
  const untrackedFiles = listFiles(root, relativePath, ["--others", "--exclude-standard"]);
  const ignoredFiles = listFiles(root, relativePath, [
    "--others",
    "--ignored",
    "--exclude-standard",
  ]);
  return {
    path: relativePath,
    kind,
    trackedFiles: trackedFiles.length,
    untrackedFiles: untrackedFiles.length,
    ignoredFiles: ignoredFiles.length,
    bytes: countBytes(root, [...new Set([...trackedFiles, ...untrackedFiles, ...ignoredFiles])]),
  };
}

function isSafeGeneratedArtifact(removalPath, filePath) {
  const prefix = `${removalPath}/`;
  if (!filePath.startsWith(prefix)) {
    return false;
  }
  const segments = filePath.slice(prefix.length).split("/");
  if (segments.includes("node_modules")) {
    return true;
  }
  return (
    /^apps\/(android|ios)$/.test(removalPath) &&
    segments.some((segment) => segment === "build" || segment === ".gradle" || segment === ".cxx")
  );
}

export function buildTrimPlan({ root, manifest, includeGenerated = false }) {
  const resolvedRoot = fs.realpathSync(path.resolve(root));
  const topLevel = runGit(resolvedRoot, ["rev-parse", "--show-toplevel"]);
  if (topLevel.status !== 0) {
    throw new TrimError("not-git-root", resolvedRoot);
  }
  let gitRoot;
  try {
    gitRoot = fs.realpathSync(topLevel.stdout.trim());
  } catch {
    throw new TrimError("not-git-root", resolvedRoot);
  }
  if (gitRoot !== resolvedRoot) {
    throw new TrimError("not-git-root", resolvedRoot);
  }

  const manifestData = manifest ?? readManifest(resolvedRoot);
  const entries = new Map();
  const addPath = (relativePath, kind) => {
    validateRelativePath(relativePath, "remove-path");
    assertNoSymlink(resolvedRoot, relativePath);
    if (!fs.existsSync(path.join(resolvedRoot, relativePath))) {
      return;
    }
    if (!entries.has(relativePath)) {
      entries.set(relativePath, describeEntry(resolvedRoot, relativePath, kind));
    }
  };

  const keepExtensions = new Set(manifestData.keepExtensions);
  for (const name of keepExtensions) {
    if (!hasExtensionMetadata(resolvedRoot, name)) {
      throw new TrimError("missing-keep-extension", name);
    }
  }
  const extensionsDirectory = path.join(resolvedRoot, "extensions");
  for (const name of listDirectoryNames(extensionsDirectory)) {
    if (!keepExtensions.has(name) && hasExtensionMetadata(resolvedRoot, name)) {
      addPath(`extensions/${name}`, "extension");
    }
  }

  const keepSkills = new Set(manifestData.keepSkills);
  const skillsDirectory = path.join(resolvedRoot, "skills");
  for (const name of listDirectoryNames(skillsDirectory)) {
    if (!keepSkills.has(name) && fs.existsSync(path.join(skillsDirectory, name, "SKILL.md"))) {
      addPath(`skills/${name}`, "skill");
    }
  }

  for (const relativePath of manifestData.removePaths) {
    addPath(relativePath, "path");
  }
  if (includeGenerated) {
    for (const relativePath of manifestData.generatedPaths) {
      addPath(relativePath, "generated");
    }
  }
  return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path));
}

export function applyTrimPlan({ root, plan, includeGenerated = false }) {
  const resolvedRoot = fs.realpathSync(path.resolve(root));
  const sourceEntries = plan.filter((entry) => entry.kind !== "generated");
  const generatedEntries = plan.filter((entry) => entry.kind === "generated");
  const cleanupEntries = [];

  for (const entry of sourceEntries) {
    if (entry.untrackedFiles > 0) {
      throw new TrimError("untracked-files", entry.path);
    }
    if ((entry.ignoredFiles ?? 0) > 0) {
      if (!includeGenerated) {
        throw new TrimError("untracked-files", entry.path);
      }
      const ignoredFiles = listFiles(resolvedRoot, entry.path, [
        "--others",
        "--ignored",
        "--exclude-standard",
      ]);
      if (ignoredFiles.some((file) => !isSafeGeneratedArtifact(entry.path, file))) {
        throw new TrimError("untracked-files", entry.path);
      }
      cleanupEntries.push(entry);
    }
    const status = gitStdout(resolvedRoot, ["status", "--porcelain", "--", entry.path]);
    for (const line of status.split("\n")) {
      if (!line) {
        continue;
      }
      // Staged deletions under a removal path are the trim's own previous
      // git rm output; any other working-tree change blocks the apply.
      if (line.slice(0, 2) !== "D ") {
        throw new TrimError("dirty-path", entry.path);
      }
    }
  }

  const trackedEntries = sourceEntries.filter((entry) => entry.trackedFiles > 0);
  for (let offset = 0; offset < trackedEntries.length; offset += 100) {
    const chunk = trackedEntries.slice(offset, offset + 100).map((entry) => entry.path);
    const result = runGit(resolvedRoot, ["rm", "-r", "--quiet", "--", ...chunk]);
    if (result.status !== 0) {
      throw new TrimError("git-rm-failed", result.stderr.trim());
    }
  }

  for (const entry of cleanupEntries) {
    fs.rmSync(path.join(resolvedRoot, entry.path), { recursive: true, force: true });
  }

  for (const entry of generatedEntries) {
    validateName(entry.path, "generated-path");
    if (entry.path === ".git" || entry.path === "node_modules") {
      throw new TrimError("unsafe-path", entry.path);
    }
    assertNoSymlink(resolvedRoot, entry.path);
    fs.rmSync(path.join(resolvedRoot, entry.path), { recursive: true, force: true });
  }
}

function parseArguments(argv) {
  const options = {
    root: process.cwd(),
    apply: false,
    generated: false,
    json: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--apply") {
      options.apply = true;
    } else if (argument === "--generated") {
      options.generated = true;
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--root") {
      const value = argv[index + 1];
      if (!value) {
        throw new TrimError("missing-argument", "--root");
      }
      options.root = value;
      index += 1;
    } else {
      throw new TrimError("unknown-argument", argument);
    }
  }
  return options;
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const root = fs.realpathSync(path.resolve(options.root));
  const manifest = readManifest(root);
  const plan = buildTrimPlan({ root, manifest, includeGenerated: options.generated });
  if (options.apply) {
    applyTrimPlan({ root, plan, includeGenerated: options.generated });
  }
  if (options.json) {
    process.stdout.write(`${JSON.stringify({ applied: options.apply, remove: plan }, null, 2)}\n`);
    return;
  }
  for (const entry of plan) {
    process.stdout.write(
      `${options.apply ? "removed" : "would remove"} ${entry.kind} ${entry.path} ` +
        `(${entry.trackedFiles} tracked, ${entry.untrackedFiles} untracked, ${entry.bytes} bytes)\n`,
    );
  }
  process.stdout.write(
    `${options.apply ? "Removed" : "Would remove"} ${plan.length} entries.\n`,
  );
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    main();
  } catch (error) {
    if (error instanceof TrimError) {
      process.stderr.write(`error: ${error.message}\n`);
      process.exit(1);
    }
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
