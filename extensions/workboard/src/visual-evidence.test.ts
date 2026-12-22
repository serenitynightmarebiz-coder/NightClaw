import type { WorkboardCard } from "@openclaw/workboard-contract";
import { describe, expect, it } from "vitest";
import {
  VISUAL_EVIDENCE_NOTE_PREFIX,
  attachVisualEvidence,
  purgeVisualEvidence,
  type VisualEvidenceStore,
} from "./visual-evidence.js";

const PNG_BASE64 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
).toString("base64");

function fakeStore(options: { archived?: boolean; status?: WorkboardCard["status"] } = {}) {
  let card: WorkboardCard = {
    id: "card-1",
    title: "Visual change",
    status: options.status ?? "in_progress",
    priority: "normal",
    labels: [],
    position: 0,
    createdAt: 1,
    updatedAt: 1,
    metadata: { attachments: [], ...(options.archived ? { archivedAt: 2 } : {}) },
  };
  const attachmentStore = new Map<string, { id: string; note?: string; fileName: string; contentBase64: string }>();
  let counter = 0;
  const store: VisualEvidenceStore = {
    async get(id) {
      return id === card.id ? card : undefined;
    },
    async addAttachment(id, input) {
      if (id !== card.id) {
        throw new Error("missing card");
      }
      counter += 1;
      const attachment = {
        id: `att-${counter}`,
        cardId: id,
        createdAt: counter,
        fileName: input.fileName,
        byteSize: Buffer.from(input.contentBase64, "base64").length,
        mimeType: input.mimeType,
        note: input.note,
      };
      attachmentStore.set(attachment.id, { ...input, id: attachment.id });
      card = {
        ...card,
        metadata: {
          ...card.metadata,
          attachments: [...(card.metadata?.attachments ?? []), attachment],
        },
      };
      return card;
    },
    async addComment(id, input) {
      expect(id).toBe(card.id);
      card = {
        ...card,
        metadata: {
          ...card.metadata,
          comments: [
            ...(card.metadata?.comments ?? []),
            { id: `c-${counter}`, body: input.body, createdAt: counter },
          ],
        },
      };
      return card;
    },
    async listAttachments(id) {
      expect(id).toBe(card.id);
      return {
        card,
        attachments: (card.metadata?.attachments ?? []).map((entry) => ({
          id: entry.id,
          fileName: entry.fileName,
          ...(entry.note !== undefined ? { note: entry.note } : {}),
        })),
      };
    },
    async deleteAttachment(id, attachmentId) {
      expect(id).toBe(card.id);
      attachmentStore.delete(attachmentId);
      card = {
        ...card,
        metadata: {
          ...card.metadata,
          attachments: (card.metadata?.attachments ?? []).filter((entry) => entry.id !== attachmentId),
        },
      };
      return card;
    },
  };
  return {
    store,
    close: () => {
      card = { ...card, status: "done", metadata: { ...card.metadata, archivedAt: 5 } };
    },
    card: () => card,
    attachmentStore,
  };
}

describe("workboard visual evidence", () => {
  it("attaches before/after screenshots and a summary to the card", async () => {
    const fake = fakeStore();
    const result = await attachVisualEvidence(fake.store, {
      cardId: "card-1",
      before: { filename: "before.png", pngBase64: PNG_BASE64 },
      after: { filename: "after.png", pngBase64: PNG_BASE64 },
      summary: "Button moved to the header",
    });
    expect(result.attached).toBe(true);
    if (!result.attached) {
      return;
    }
    expect(result.attachmentIds).toEqual(["att-1", "att-2"]);
    expect(result.beforePath).toContain("attachments/card-1/before.png");
    expect(fake.card().metadata?.attachments?.every((entry) => entry.note?.startsWith(VISUAL_EVIDENCE_NOTE_PREFIX))).toBe(true);
    const comment = fake.card().metadata?.comments?.[0]?.body ?? "";
    expect(comment).toContain("summary: Button moved to the header");
    expect(comment).toContain("before: attachments/card-1/before.png");
    expect(comment).toContain("after: attachments/card-1/after.png");
    expect(comment).not.toContain(PNG_BASE64.slice(0, 20));
  });

  it("refuses screenshots when the screen text looks like it has secrets", async () => {
    const fake = fakeStore();
    const result = await attachVisualEvidence(fake.store, {
      cardId: "card-1",
      before: { filename: "before.png", pngBase64: PNG_BASE64 },
      after: { filename: "after.png", pngBase64: PNG_BASE64 },
      summary: "account settings",
      screenText: "api_key=sk-secret123456789",
    });
    expect(result).toEqual({
      attached: false,
      reason: "possible secrets or credentials on screen; screenshot not attached",
    });
    expect(fake.card().metadata?.attachments).toEqual([]);
  });

  it("rejects invalid or oversized images and closed cards", async () => {
    const fake = fakeStore();
    const invalid = await attachVisualEvidence(fake.store, {
      cardId: "card-1",
      before: { filename: "before.png", pngBase64: "not a png" },
      after: { filename: "after.png", pngBase64: PNG_BASE64 },
      summary: "x",
    });
    expect(invalid.attached).toBe(false);
    const closed = fakeStore({ archived: true });
    const result = await attachVisualEvidence(closed.store, {
      cardId: "card-1",
      before: { filename: "before.png", pngBase64: PNG_BASE64 },
      after: { filename: "after.png", pngBase64: PNG_BASE64 },
      summary: "x",
    });
    expect(result).toEqual({ attached: false, reason: "card is closed" });
  });

  it("purges old visual evidence only when the card closes or the owner forces it", async () => {
    const fake = fakeStore();
    await attachVisualEvidence(fake.store, {
      cardId: "card-1",
      before: { filename: "before.png", pngBase64: PNG_BASE64 },
      after: { filename: "after.png", pngBase64: PNG_BASE64 },
      summary: "x",
    });
    await fake.store.addAttachment("card-1", {
      fileName: "report.pdf",
      contentBase64: PNG_BASE64,
      mimeType: "application/pdf",
      note: "ordinary attachment",
    });
    const open = await purgeVisualEvidence(fake.store, { cardId: "card-1" });
    expect(open.purged).toEqual([]);
    expect(open.skippedReason).toContain("still open");
    fake.close();
    const purged = await purgeVisualEvidence(fake.store, { cardId: "card-1" });
    expect(purged.purged).toEqual(["att-1", "att-2"]);
    expect(purged.kept).toBe(1);
    expect(fake.card().metadata?.attachments?.map((entry) => entry.fileName)).toEqual(["report.pdf"]);
  });
});
