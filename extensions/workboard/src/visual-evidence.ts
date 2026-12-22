import type { WorkboardCard } from "@openclaw/workboard-contract";
import type { WorkboardMutationScope } from "./store-inputs.js";

export const VISUAL_EVIDENCE_NOTE_PREFIX = "nightclaw-visual-evidence:";
const MAX_EVIDENCE_BYTES = 2 * 1024 * 1024;
const SECRET_PATTERN =
  /(?:password|passwd|api[_-]?key|secret|bearer\s+[a-z0-9._-]+|sk-[a-z0-9]{8,}|gh[pousr]_[a-z0-9]{8,})/iu;

export type VisualEvidenceStore = {
  get(id: string): Promise<WorkboardCard | undefined>;
  addAttachment(
    id: string,
    input: { fileName: string; contentBase64: string; mimeType: string; note: string },
    scope?: WorkboardMutationScope,
  ): Promise<WorkboardCard>;
  addComment(id: string, input: { body: string }, scope?: WorkboardMutationScope): Promise<WorkboardCard>;
  listAttachments(id: string): Promise<{
    card: WorkboardCard;
    attachments: Array<{ id: string; note?: string; fileName: string }>;
  }>;
  deleteAttachment(
    id: string,
    attachmentId: string,
    scope?: WorkboardMutationScope,
  ): Promise<WorkboardCard>;
};

export type VisualEvidenceShot = {
  filename: string;
  pngBase64: string;
  capturedAt?: number;
};

export type AttachVisualEvidenceInput = {
  cardId: string;
  before: VisualEvidenceShot;
  after: VisualEvidenceShot;
  summary: string;
  screenText?: string;
};

export type AttachVisualEvidenceResult =
  | {
      attached: true;
      cardId: string;
      attachmentIds: string[];
      beforePath: string;
      afterPath: string;
      summary: string;
    }
  | { attached: false; reason: string };

function decodePngBase64(value: string): { bytes: Buffer } | undefined {
  const canonical = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(canonical)) {
    return undefined;
  }
  const bytes = Buffer.from(canonical, "base64");
  if (bytes.length === 0 || bytes.length > MAX_EVIDENCE_BYTES) {
    return undefined;
  }
  const pngSignature = "89504e470d0a1a0a";
  if (!bytes.subarray(0, 8).toString("hex").startsWith(pngSignature)) {
    return undefined;
  }
  return { bytes };
}

function safeSummary(value: string): string {
  const line = value.replace(/\s+/gu, " ").trim().slice(0, 500);
  if (!line) {
    return "visual change evidence";
  }
  return SECRET_PATTERN.test(line) ? "visual change evidence (summary redacted)" : line;
}

export async function attachVisualEvidence(
  store: VisualEvidenceStore,
  input: AttachVisualEvidenceInput,
  scope?: WorkboardMutationScope,
): Promise<AttachVisualEvidenceResult> {
  const card = await store.get(input.cardId);
  if (!card) {
    return { attached: false, reason: "card not found" };
  }
  if (card.metadata?.archivedAt) {
    return { attached: false, reason: "card is closed" };
  }
  if (input.screenText && SECRET_PATTERN.test(input.screenText)) {
    return {
      attached: false,
      reason: "possible secrets or credentials on screen; screenshot not attached",
    };
  }
  for (const shot of [input.before, input.after]) {
    if (!decodePngBase64(shot.pngBase64)) {
      return { attached: false, reason: `invalid or oversized PNG: ${shot.filename}` };
    }
  }
  const summary = safeSummary(input.summary);
  const beforePath = `attachments/${input.cardId}/${input.before.filename}`;
  const afterPath = `attachments/${input.cardId}/${input.after.filename}`;
  const beforeCard = await store.addAttachment(
    input.cardId,
    {
      fileName: input.before.filename,
      contentBase64: input.before.pngBase64.trim(),
      mimeType: "image/png",
      note: `${VISUAL_EVIDENCE_NOTE_PREFIX}before ${summary}`,
    },
    scope,
  );
  const afterCard = await store.addAttachment(
    input.cardId,
    {
      fileName: input.after.filename,
      contentBase64: input.after.pngBase64.trim(),
      mimeType: "image/png",
      note: `${VISUAL_EVIDENCE_NOTE_PREFIX}after ${summary}`,
    },
    scope,
  );
  const ids = [
    ...(beforeCard.metadata?.attachments ?? []).slice(-2).map((entry) => entry.id),
  ];
  const allIds = (afterCard.metadata?.attachments ?? []).map((entry) => entry.id);
  const attachmentIds = allIds.slice(-2);
  void ids;
  await store.addComment(
    input.cardId,
    {
      body: [
        `Visual before/after evidence`,
        `summary: ${summary}`,
        `before: ${beforePath}`,
        `after: ${afterPath}`,
        `attachments: ${attachmentIds.join(", ")}`,
      ].join("\n"),
    },
    scope,
  );
  return {
    attached: true,
    cardId: input.cardId,
    attachmentIds,
    beforePath,
    afterPath,
    summary,
  };
}

export async function purgeVisualEvidence(
  store: VisualEvidenceStore,
  options: { cardId: string; reason?: string; force?: boolean },
  scope?: WorkboardMutationScope,
): Promise<{ purged: string[]; kept: number; skippedReason?: string }> {
  const { card, attachments } = await store.listAttachments(options.cardId);
  const closed = Boolean(card.metadata?.archivedAt) || ["done", "completed", "closed"].includes(card.status);
  if (!closed && options.force !== true) {
    return {
      purged: [],
      kept: attachments.filter((entry) => entry.note?.startsWith(VISUAL_EVIDENCE_NOTE_PREFIX)).length,
      skippedReason: "card is still open; evidence is kept until the card closes",
    };
  }
  const purged: string[] = [];
  let kept = 0;
  for (const attachment of attachments) {
    if (!attachment.note?.startsWith(VISUAL_EVIDENCE_NOTE_PREFIX)) {
      kept += 1;
      continue;
    }
    await store.deleteAttachment(options.cardId, attachment.id, scope);
    purged.push(attachment.id);
  }
  return { purged, kept };
}
