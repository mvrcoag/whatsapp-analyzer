import AdmZip from "adm-zip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ConversationModel,
  AnalysisModel,
  ImportModel,
  InsightCandidateModel,
  LocalObjectStorage,
  MessageModel,
  parseWhatsAppZip,
  connectToDatabase,
  disconnectFromDatabase,
} from "@whatsapp-analyzer/core";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { importConversationFromZip } from "../src/ingest.js";
import { createApp } from "../src/app.js";

function authenticatedRequest(app: ReturnType<typeof createApp>, path: string, init?: RequestInit) {
  return app.request(path, init);
}

const auth = { api: { getSession: vi.fn().mockResolvedValue({ user: { id: "test-user" }, session: {} }) }, handler: vi.fn() };

describe.runIf(process.env.RUN_INTEGRATION === "1")("conversation ingestion", () => {
  const transcriptionQueue = { add: vi.fn().mockResolvedValue(undefined) };
  const analysisQueue = { add: vi.fn().mockResolvedValue(undefined) };
  let storage: LocalObjectStorage;

  beforeAll(async () => {
    await connectToDatabase("mongodb://localhost:27017/whatsapp-analyzer-integration-api");
    await Promise.all([ConversationModel.deleteMany({}), MessageModel.deleteMany({}), ImportModel.deleteMany({}), AnalysisModel.deleteMany({}), InsightCandidateModel.deleteMany({})]);
    storage = new LocalObjectStorage(await mkdtemp(path.join(tmpdir(), "whatsapp-analyzer-api-")));
  });

  afterAll(disconnectFromDatabase);

  it("persists messages and audio while deduplicating repeat imports", async () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from([
      "[1/2/24, 10:00:00 AM] Ana: Hi Marco",
      "[1/2/24, 10:01:00 AM] Marco: <attached: voice.opus>",
      "[1/2/24, 10:02:00 AM] Marco: <attached: photo.jpg>",
    ].join("\n")));
    zip.addFile("voice.opus", Buffer.from("audio-data"));
    zip.addFile("photo.jpg", Buffer.from("image-data"));
    const dependencies = { userId: "test-user", storage, transcriptionQueue, analysisQueue } as never;

    const first = await importConversationFromZip("chat.zip", zip.toBuffer(), "en", dependencies);
    const second = await importConversationFromZip("chat.zip", zip.toBuffer(), "en", dependencies);

    expect(first).toMatchObject({ importedMessages: 2, duplicateMessages: 0, queuedTranscriptions: 1 });
    expect(second).toMatchObject({ importedMessages: 0, duplicateMessages: 2, queuedTranscriptions: 0 });
    expect(await ConversationModel.countDocuments()).toBe(1);
    expect(await MessageModel.countDocuments()).toBe(2);
    const audio = await MessageModel.findOne({ kind: "audio" }).lean();
    expect(audio?.storageKey && await storage.objectExists(audio.storageKey)).toBe(true);
    expect(transcriptionQueue.add).toHaveBeenCalledTimes(1);
    expect(analysisQueue.add).not.toHaveBeenCalled();

    const app = createApp({ auth, webOrigin: "http://localhost:5173", storage, transcriptionQueue, analysisQueue } as never);
    const searchResponse = await authenticatedRequest(app, `/api/conversations/${first.conversationId}/messages?search=Hi%20Marco`);
    expect((await searchResponse.json()).items).toHaveLength(1);
    const firstPage = await (await authenticatedRequest(app, `/api/conversations/${first.conversationId}/messages?limit=1`)).json();
    const secondPage = await (await authenticatedRequest(app, `/api/conversations/${first.conversationId}/messages?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`)).json();
    expect(firstPage.items).toHaveLength(1);
    expect(secondPage.items).toHaveLength(1);
    expect(firstPage.items[0]._id).not.toBe(secondPage.items[0]._id);
    const textMessage = await MessageModel.findOne({ conversationId: first.conversationId, kind: "text" }).lean();
    const messageResponse = await authenticatedRequest(app, `/api/messages/${textMessage?._id.toString()}`);
    expect((await messageResponse.json()).text).toBe("Hi Marco");
    const detailResponse = await authenticatedRequest(app, `/api/conversations/${first.conversationId}`);
    expect((await detailResponse.json()).cost).toMatchObject({ totalEstimatedUsd: 0, currency: "USD", estimated: true });

    const renameResponse = await authenticatedRequest(app, `/api/conversations/${first.conversationId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Ana and Marco" }),
    });
    expect(renameResponse.status).toBe(200);
    expect((await renameResponse.json()).title).toBe("Ana and Marco");

    const senderFilterResponse = await authenticatedRequest(app, `/api/conversations/${first.conversationId}/messages?senderName=Ana&kind=text`);
    expect((await senderFilterResponse.json()).items).toHaveLength(1);
    const emptyDateFilterResponse = await authenticatedRequest(app, `/api/conversations/${first.conversationId}/messages?dateFrom=2025-01-01`);
    expect((await emptyDateFilterResponse.json()).items).toHaveLength(0);

    await ConversationModel.updateOne({ _id: first.conversationId }, { $unset: { analysisRevision: 1 } });
    await importConversationFromZip("chat.zip", zip.toBuffer(), "es", dependencies);
    expect((await ConversationModel.findById(first.conversationId).lean())?.analysisRevision).toBeTruthy();
    expect((await ConversationModel.findById(first.conversationId).lean())?.analysisLanguage).toBe("es");
  });

  it("queues analysis immediately for a text-only conversation", async () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from([
      "[1/3/24, 10:00:00 AM] Luis: Hi Sara",
      "[1/3/24, 10:01:00 AM] Sara: Hi Luis",
    ].join("\n")));

    const result = await importConversationFromZip("text-chat.zip", zip.toBuffer(), "en", {
      userId: "test-user", storage, transcriptionQueue, analysisQueue,
    } as never);

    expect(result.queuedTranscriptions).toBe(0);
    expect(analysisQueue.add).toHaveBeenCalledTimes(1);
  });

  it("never persists messages excluded during import review", async () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from([
      "[1/5/24, 10:00:00 AM] Review: Keep this message",
      `[1/5/24, 10:01:00 AM] Review: ${"Exclude this expensive message ".repeat(100)}`,
    ].join("\n")));
    const parsed = parseWhatsAppZip(zip.toBuffer());
    const excludedExternalId = parsed.messages[1]?.externalId;

    const result = await importConversationFromZip("review.zip", zip.toBuffer(), "en", {
      userId: "test-user", storage, transcriptionQueue, analysisQueue,
    } as never, {
      analysisProvider: "openai",
      analysisModel: "gpt-5.4-mini",
      excludedExternalIds: excludedExternalId ? [excludedExternalId] : [],
    });

    expect(result.importedMessages).toBe(1);
    expect(await MessageModel.exists({ conversationId: result.conversationId, externalId: excludedExternalId })).toBeNull();
  });

  it("deletes a conversation and its retained source data", async () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from("[1/4/24, 10:00:00 AM] Delete Me: <attached: delete.opus>"));
    zip.addFile("delete.opus", Buffer.from("audio-to-delete"));
    const result = await importConversationFromZip("delete.zip", zip.toBuffer(), "en", {
      userId: "test-user", storage, transcriptionQueue, analysisQueue,
    } as never);
    const message = await MessageModel.findOne({ conversationId: result.conversationId }).lean();
    const app = createApp({
      webOrigin: "http://localhost:5173",
      auth,
      storage,
      transcriptionQueue: { ...transcriptionQueue, getJob: vi.fn().mockResolvedValue(null) },
      analysisQueue: { ...analysisQueue, getJob: vi.fn().mockResolvedValue(null) },
    } as never);

    const response = await authenticatedRequest(app, `/api/conversations/${result.conversationId}`, { method: "DELETE" });

    expect(response.status).toBe(204);
    expect(await ConversationModel.findById(result.conversationId)).toBeNull();
    expect(await MessageModel.countDocuments({ conversationId: result.conversationId })).toBe(0);
    expect(message?.storageKey && await storage.objectExists(message.storageKey)).toBe(false);
  });
});
