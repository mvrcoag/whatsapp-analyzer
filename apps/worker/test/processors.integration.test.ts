import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AnalysisModel,
  ConversationModel,
  InsightCandidateModel,
  MessageModel,
  connectToDatabase,
  disconnectFromDatabase,
  type ConversationAnalysis,
} from "@whatsapp-analyzer/core";
import { createProcessors } from "../src/processors.js";

describe.runIf(process.env.RUN_INTEGRATION === "1")("background processors", () => {
  const analysisQueue = { add: vi.fn().mockResolvedValue(undefined) };

  beforeAll(async () => {
    await connectToDatabase("mongodb://localhost:27017/whatsapp-analyzer-integration-workers");
    await Promise.all([ConversationModel.deleteMany({}), MessageModel.deleteMany({}), AnalysisModel.deleteMany({}), InsightCandidateModel.deleteMany({})]);
  });

  afterAll(disconnectFromDatabase);

  it("persists a transcript and queues analysis after the last voice note", async () => {
    const conversation = await ConversationModel.create({ userId: "test-user", title: "Ana & Marco", fingerprint: "worker-audio", participants: ["Ana", "Marco"], analysisRevision: "audio-revision" });
    const message = await MessageModel.create({
      userId: "test-user",
      conversationId: conversation._id,
      externalId: "audio-1",
      sentAt: new Date(),
      senderName: "Ana",
      kind: "audio",
      attachmentName: "voice.opus",
      storageKey: "voice.opus",
      transcriptionStatus: "pending",
      sourceLine: 1,
    });
    const processors = createProcessors({
      storage: { getObject: vi.fn().mockResolvedValue(Buffer.from("audio")) },
      transcriber: { transcribeAudio: vi.fn().mockResolvedValue({ text: "See you Friday", language: "en", durationSeconds: 10, estimatedCostUsd: 0.0005, costPerMinuteUsd: 0.003 }) },
      analyzer: { analyzeConversation: vi.fn() },
      analysisQueue,
    } as never);

    await processors.transcribeMessage(message._id.toString());

    const updated = await MessageModel.findById(message._id).lean();
    expect(updated?.transcript?.text).toBe("See you Friday");
    expect(updated?.transcriptionStatus).toBe("completed");
    expect(analysisQueue.add).toHaveBeenCalledOnce();
  });

  it("stores evidence-linked conversation analysis separately from messages", async () => {
    const conversation = await ConversationModel.create({ userId: "test-user", title: "Luis & Sara", fingerprint: "worker-analysis", participants: ["Luis", "Sara"], analysisRevision: "analysis-revision" });
    const message = await MessageModel.create({
      userId: "test-user",
      conversationId: conversation._id,
      externalId: "text-1",
      sentAt: new Date(),
      senderName: "Sara",
      kind: "text",
      text: "My birthday is June 4",
      sourceLine: 1,
    });
    const generated: ConversationAnalysis = {
      overview: "A relationship with useful personal context.",
      insights: [{
        category: "important-facts",
        subjectName: "Sara",
        title: "Sara's birthday",
        summary: "Sara said her birthday is June 4.",
        confidence: 0.99,
        recurrenceCount: 1,
        evidence: [{ messageId: message._id.toString(), excerpt: "My birthday is June 4" }],
      }],
    };
    const processors = createProcessors({
      storage: {},
      transcriber: {},
      analyzer: { analyzeConversation: vi.fn().mockImplementation(async (_messages, _language, callbacks) => {
        await callbacks?.onCandidates?.(0, generated.insights);
        await callbacks?.onProgress?.({ stage: "analyzing", completed: 1, total: 1, detail: "Complete" });
        return {
          analysis: generated,
          usage: {
          inputTokens: 100,
          cachedInputTokens: 0,
          outputTokens: 50,
          estimatedCostUsd: 0.00012,
          inputPerMillionTokensUsd: 0.4,
          cachedInputPerMillionTokensUsd: 0.1,
          outputPerMillionTokensUsd: 1.6,
          },
        };
      }) },
      analysisQueue,
    } as never);

    await processors.analyzeConversation(conversation._id.toString(), "analysis-revision");

    const analysis = await AnalysisModel.findOne({ conversationId: conversation._id }).lean();
    expect(analysis?.insights[0]?.title).toBe("Sara's birthday");
    expect(analysis?.usage?.estimatedCostUsd).toBeCloseTo(0.00012);
    expect(await InsightCandidateModel.findOne({ analysisId: analysis?._id }).lean()).toMatchObject({
      title: "Sara's birthday",
      recurrenceCount: 1,
      batchIndexes: [0],
    });
    expect((await ConversationModel.findById(conversation._id).lean())?.processingProgress?.stage).toBe("completed");
    expect(await MessageModel.findById(message._id).lean()).toMatchObject({ text: "My birthday is June 4" });
  });

  it("waits through retryable transcription failures before allowing analysis", async () => {
    const conversation = await ConversationModel.create({ userId: "test-user", title: "Retry", fingerprint: "worker-retry", participants: ["Ana"], analysisRevision: "retry-revision" });
    const message = await MessageModel.create({
      userId: "test-user",
      conversationId: conversation._id,
      externalId: "audio-retry",
      sentAt: new Date(),
      senderName: "Ana",
      kind: "audio",
      attachmentName: "voice.opus",
      storageKey: "retry.opus",
      transcriptionStatus: "pending",
      sourceLine: 1,
    });
    const processors = createProcessors({
      storage: { getObject: vi.fn().mockResolvedValue(Buffer.from("audio")) },
      transcriber: { transcribeAudio: vi.fn().mockRejectedValue(new Error("temporary provider failure")) },
      analyzer: {},
      analysisQueue,
    } as never);
    analysisQueue.add.mockClear();

    await expect(processors.transcribeMessage(message._id.toString(), false)).rejects.toThrow("temporary provider failure");
    expect((await MessageModel.findById(message._id).lean())?.transcriptionStatus).toBe("pending");
    expect(analysisQueue.add).not.toHaveBeenCalled();

    await expect(processors.transcribeMessage(message._id.toString(), true)).rejects.toThrow("temporary provider failure");
    expect((await MessageModel.findById(message._id).lean())?.transcriptionStatus).toBe("failed");
    expect(analysisQueue.add).toHaveBeenCalledOnce();
  });
});
