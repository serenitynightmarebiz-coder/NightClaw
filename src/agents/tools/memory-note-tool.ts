import { Type } from "typebox";
import { root as fsRoot } from "../../infra/fs-safe.js";
import type { AnyAgentTool } from "./common.js";
import { textResult, ToolInputError } from "./common.js";

const Schema = Type.Object(
  {
    note: Type.String({ minLength: 1, maxLength: 2000 }),
  },
  { additionalProperties: false },
);

export function createMemoryNoteTool(workspaceDir: string): AnyAgentTool {
  return {
    name: "memory_note",
    label: "Memory Note",
    description:
      "Append a short progress note (what you did, what is left, gotchas) to memory/progress.md so it survives a sleep or break. Use during long tasks, not only at the end.",
    parameters: Schema,
    execute: async (_toolCallId, rawArgs) => {
      const note = (rawArgs as { note?: unknown })?.note;
      if (typeof note !== "string" || !note.trim()) {
        throw new ToolInputError("note is required");
      }
      const root = await fsRoot(workspaceDir);
      const relativePath = "memory/progress.md";
      const stamp = new Date().toISOString();
      const entry = `\n- ${stamp}: ${note.trim()}\n`;
      await root.append(relativePath, entry, { mkdir: true, prependNewlineIfNeeded: true });
      return textResult(`Appended note to ${relativePath}.`, { path: relativePath });
    },
  };
}
