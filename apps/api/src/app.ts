import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import {
  AnalysisModel,
  ConversationModel,
  ImportModel,
  InsightCandidateModel,
  InsightCorrectionModel,
  MessageModel,
  PendingImportModel,
  ProviderConfigurationModel,
  UploadSessionModel,
  PRODUCT_NAME,
  AI_PROVIDERS,
  ANALYSIS_MODELS,
  ANALYSIS_MODEL_OPTIONS,
  ANALYSIS_CATEGORIES,
  DEFAULT_MESSAGE_PAGE_SIZE,
  MAXIMUM_MESSAGE_PAGE_SIZE,
  MAXIMUM_AUDIO_ATTACHMENT_BYTES,
  MAXIMUM_IMPORT_EXCLUSIONS,
  analysisLanguageSchema,
  messageKindSchema,
  createAnalysisRevision,
  enqueueConversationAnalysis,
  encryptProviderKey,
  type ConversationAnalysisJobData,
  type ObjectStorage,
  type TranscriptionJobData,
  openStreamingWhatsAppZip,
  readStreamToBuffer,
} from "@whatsapp-analyzer/core";
import type { Queue } from "bullmq";
import { importConversationFromZipFile } from "./ingest.js";
import { createImportPreviewFromFile, type ImportPreviewPricing } from "./import-preview.js";
import { createInsightsPdf } from "./insights-pdf.js";
import type { UploadStaging } from "./upload-staging.js";
import type { Authentication } from "./better-auth.js";

type AppEnvironment = { Variables: { userId: string } };

interface AppDependencies {
  auth: Authentication;
  webOrigin: string;
  storage: ObjectStorage;
  uploadStaging: UploadStaging;
  transcriptionQueue: Queue<TranscriptionJobData>;
  analysisQueue: Queue<ConversationAnalysisJobData>;
  importPreviewPricing: ImportPreviewPricing;
  providerKeyEncryptionSecret: string;
}

const correctionSchema = z.object({
  decision: z.enum(["confirmed", "rejected", "edited"]),
  title: z.string().min(1).optional(),
  summary: z.string().min(1).optional(),
}).refine((correction) => correction.decision !== "edited" || Boolean(correction.title && correction.summary), {
  message: "Edited insights require a title and summary",
});

const stagedImportSchema = z.object({
  uploadId: z.string().uuid(),
  dateFrom: z.iso.datetime().optional(),
  dateTo: z.iso.datetime().optional(),
  analysisProvider: z.enum(AI_PROVIDERS),
  analysisModel: z.string().min(1),
  excludedExternalIds: z.array(z.string().min(1).max(128)).max(MAXIMUM_IMPORT_EXCLUSIONS).default([]),
});
const createChunkedUploadSchema = z.object({ fileName: z.string().min(1).max(255), size: z.number().int().positive() });
const renameConversationSchema = z.object({ title: z.string().trim().min(1).max(120) });
const providerConfigurationSchema = z.object({ provider: z.enum(AI_PROVIDERS), apiKey: z.string().trim().min(8) });

export function createApp(dependencies: AppDependencies): Hono<AppEnvironment> {
  const app = new Hono<AppEnvironment>();
  app.use("/api/*", cors({ origin: dependencies.webOrigin, allowHeaders: ["Content-Type", "Range", "X-File-Name", "X-Upload-Offset"], exposeHeaders: ["Accept-Ranges", "Content-Length", "Content-Range"], credentials: true }));
  app.use("/api/*", async (context, next) => {
    if (context.req.path.startsWith("/api/auth/")) return next();
    const session = await dependencies.auth.api.getSession({ headers: context.req.raw.headers });
    if (!session) return context.json({ error: "Authentication required" }, 401);
    context.set("userId", session.user.id);
    await next();
  });

  app.get("/health", (context) => context.json({ status: "ok", product: PRODUCT_NAME }));
  app.on(["POST", "GET"], "/api/auth/*", (context) => dependencies.auth.handler(context.req.raw));

  app.post("/api/imports/uploads", async (context) => {
    const { fileName, size } = createChunkedUploadSchema.parse(await context.req.json());
    if (!fileName.toLowerCase().endsWith(".zip")) return context.json({ error: "A WhatsApp ZIP export is required" }, 400);
    const staged = await dependencies.uploadStaging.create(fileName, size);
    await UploadSessionModel.create({ userId: context.get("userId"), uploadId: staged.id, fileName, size });
    return context.json({ uploadId: staged.id, uploadedBytes: 0 }, 201);
  });

  app.get("/api/imports/uploads/:uploadId", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    if (!await UploadSessionModel.exists({ uploadId, userId: context.get("userId") })) return context.json({ error: "Upload not found" }, 404);
    return context.json({ uploadId, uploadedBytes: await dependencies.uploadStaging.progress(uploadId) });
  });

  app.put("/api/imports/uploads/:uploadId", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    if (!await UploadSessionModel.exists({ uploadId, userId: context.get("userId") })) return context.json({ error: "Upload not found" }, 404);
    const offset = z.coerce.number().int().nonnegative().parse(context.req.header("X-Upload-Offset"));
    const declaredSize = parseContentLength(context.req.header("Content-Length"));
    if (!context.req.raw.body || declaredSize === undefined) return context.json({ error: "An upload chunk is required" }, 400);
    const uploadedBytes = await dependencies.uploadStaging.append(uploadId, context.req.raw.body, offset, declaredSize);
    return context.json({ uploadId, uploadedBytes });
  });

  app.post("/api/imports/uploads/:uploadId/complete", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    if (!await UploadSessionModel.exists({ uploadId, userId: context.get("userId") })) return context.json({ error: "Upload not found" }, 404);
    const analysisLanguage = analysisLanguageSchema.parse(context.req.query("language"));
    const staged = await dependencies.uploadStaging.complete(uploadId);
    try {
      const preview = await createImportPreviewFromFile(staged.filePath, analysisLanguage, dependencies.importPreviewPricing);
      const pendingImport = await savePendingImport(context.get("userId"), staged.id, staged.fileName, preview);
      return context.json(serializePendingImport(pendingImport));
    } catch (error) {
      await UploadSessionModel.deleteOne({ uploadId: staged.id, userId: context.get("userId") });
      await dependencies.uploadStaging.remove(staged.id);
      throw error;
    }
  });

  app.post("/api/imports/preview", async (context) => {
    const analysisLanguage = analysisLanguageSchema.parse(context.req.query("language"));
    const fileName = decodeFileName(context.req.header("X-File-Name"));
    if (!fileName.toLowerCase().endsWith(".zip") || !context.req.raw.body) return context.json({ error: "A WhatsApp ZIP export is required" }, 400);
    const declaredSize = parseContentLength(context.req.header("Content-Length"));
    const staged = await dependencies.uploadStaging.stage(fileName, context.req.raw.body, declaredSize);
    try {
      const preview = await createImportPreviewFromFile(staged.filePath, analysisLanguage, dependencies.importPreviewPricing);
      const pendingImport = await savePendingImport(context.get("userId"), staged.id, staged.fileName, preview);
      return context.json(serializePendingImport(pendingImport));
    } catch (error) {
      await dependencies.uploadStaging.remove(staged.id);
      throw error;
    }
  });

  app.post("/api/imports", async (context) => {
    const analysisLanguage = analysisLanguageSchema.parse(context.req.query("language"));
    const request = stagedImportSchema.parse(await context.req.json());
    if (!(ANALYSIS_MODELS[request.analysisProvider] as readonly string[]).includes(request.analysisModel)) {
      return context.json({ error: "The selected model does not belong to the selected provider" }, 400);
    }
    const configuredProvider = await ProviderConfigurationModel.exists({ userId: context.get("userId"), provider: request.analysisProvider });
    if (!configuredProvider) return context.json({ error: `Configure ${request.analysisProvider} before importing` }, 400);
    const pendingImport = await PendingImportModel.findOne({ uploadId: request.uploadId, userId: context.get("userId") }).lean();
    if (!pendingImport) return context.json({ error: "Pending import not found" }, 404);
    const voiceNotes = Number((pendingImport.metrics as { voiceNotes?: number }).voiceNotes ?? 0);
    if (voiceNotes > 0 && !await ProviderConfigurationModel.exists({ userId: context.get("userId"), provider: "openai" })) {
      return context.json({ error: "Configure OpenAI to transcribe voice notes before importing" }, 400);
    }
    const { uploadId } = request;
    const staged = await dependencies.uploadStaging.get(uploadId);
    try {
      return context.json(await importConversationFromZipFile(
        staged.fileName,
        staged.filePath,
        analysisLanguage,
        { ...dependencies, userId: context.get("userId") },
        {
          ...(request.dateFrom ? { dateFrom: new Date(request.dateFrom) } : {}),
          ...(request.dateTo ? { dateTo: new Date(request.dateTo) } : {}),
          excludedExternalIds: request.excludedExternalIds,
          analysisProvider: request.analysisProvider,
          analysisModel: request.analysisModel,
        },
      ), 201);
    } finally {
      await PendingImportModel.deleteOne({ uploadId, userId: context.get("userId") });
      await UploadSessionModel.deleteOne({ uploadId, userId: context.get("userId") });
      await dependencies.uploadStaging.remove(uploadId);
    }
  });

  app.get("/api/imports/pending", async (context) => {
    const imports = await PendingImportModel.find({ userId: context.get("userId") }).sort({ createdAt: -1 }).lean();
    return context.json(imports.map(serializePendingImport));
  });

  app.post("/api/imports/pending/:uploadId/preview", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    const pending = await PendingImportModel.findOne({ uploadId, userId: context.get("userId") }).lean();
    if (!pending) return context.json({ error: "Pending import not found" }, 404);
    const range = z.object({
      dateFrom: z.iso.datetime().optional(),
      dateTo: z.iso.datetime().optional(),
      analysisProvider: z.enum(AI_PROVIDERS),
      analysisModel: z.string().min(1),
      excludedExternalIds: z.array(z.string().min(1).max(128)).max(MAXIMUM_IMPORT_EXCLUSIONS).optional(),
    }).parse(await context.req.json());
    const modelOption = ANALYSIS_MODEL_OPTIONS.find((item) => item.provider === range.analysisProvider && item.model === range.analysisModel);
    if (!modelOption) return context.json({ error: "Unsupported analysis model" }, 400);
    const staged = await dependencies.uploadStaging.get(uploadId);
    const preview = await createImportPreviewFromFile(staged.filePath, pending.analysisLanguage, {
      ...dependencies.importPreviewPricing,
      analysis: {
        inputPerMillionTokensUsd: modelOption.input,
        cachedInputPerMillionTokensUsd: modelOption.cached,
        outputPerMillionTokensUsd: modelOption.output,
      },
    }, {
      ...(range.dateFrom ? { from: new Date(range.dateFrom) } : {}),
      ...(range.dateTo ? { to: new Date(range.dateTo) } : {}),
      excludedExternalIds: range.excludedExternalIds ?? pending.excludedExternalIds ?? [],
    });
    await PendingImportModel.updateOne(
      { uploadId, userId: context.get("userId") },
      { $set: { metrics: preview.metrics, estimatedCost: preview.estimatedCost, excludedExternalIds: preview.excludedExternalIds, costReview: preview.costReview } },
    );
    return context.json({ ...preview, uploadId, fileName: pending.fileName });
  });

  app.patch("/api/imports/pending/:uploadId/exclusions", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    const { excludedExternalIds } = z.object({
      excludedExternalIds: z.array(z.string().min(1).max(128)).max(MAXIMUM_IMPORT_EXCLUSIONS),
    }).parse(await context.req.json());
    const pending = await PendingImportModel.findOneAndUpdate(
      { uploadId, userId: context.get("userId") },
      { $set: { excludedExternalIds: [...new Set(excludedExternalIds)] } },
      { returnDocument: "after" },
    ).lean();
    if (!pending) return context.json({ error: "Pending import not found" }, 404);
    return context.json({ excludedExternalIds: pending.excludedExternalIds ?? [] });
  });

  app.get("/api/imports/pending/:uploadId/items/:externalId", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    const externalId = z.string().min(1).max(128).parse(context.req.param("externalId"));
    if (!await PendingImportModel.exists({ uploadId, userId: context.get("userId") })) return context.json({ error: "Pending import not found" }, 404);
    const staged = await dependencies.uploadStaging.get(uploadId);
    const parsed = await openStreamingWhatsAppZip(staged.filePath);
    try {
      const message = parsed.messages.find((item) => item.externalId === externalId);
      if (!message || !["text", "audio"].includes(message.kind)) return context.json({ error: "Import message not found" }, 404);
      return context.json({
        externalId: message.externalId,
        kind: message.kind,
        sentAt: message.sentAt.toISOString(),
        senderName: message.senderName,
        text: message.text,
        attachmentName: message.attachmentName,
      });
    } finally {
      parsed.close();
    }
  });

  app.get("/api/imports/pending/:uploadId/items/:externalId/audio", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    const externalId = z.string().min(1).max(128).parse(context.req.param("externalId"));
    if (!await PendingImportModel.exists({ uploadId, userId: context.get("userId") })) return context.json({ error: "Pending import not found" }, 404);
    const staged = await dependencies.uploadStaging.get(uploadId);
    const parsed = await openStreamingWhatsAppZip(staged.filePath);
    try {
      const message = parsed.messages.find((item) => item.externalId === externalId && item.kind === "audio");
      if (!message?.attachmentName) return context.json({ error: "Import audio not found" }, 404);
      const attachment = await parsed.openAudioAttachment(message.attachmentName);
      if (!attachment) return context.json({ error: "Import audio attachment is missing" }, 404);
      const bytes = await readStreamToBuffer(attachment.stream, MAXIMUM_AUDIO_ATTACHMENT_BYTES);
      return createAudioRangeResponse(bytes, audioContentType(attachment.name), context.req.header("Range"));
    } finally {
      parsed.close();
    }
  });

  app.delete("/api/imports/:uploadId", async (context) => {
    const uploadId = z.string().uuid().parse(context.req.param("uploadId"));
    const pending = await PendingImportModel.findOneAndDelete({ uploadId, userId: context.get("userId") });
    const upload = await UploadSessionModel.findOneAndDelete({ uploadId, userId: context.get("userId") });
    if (!pending && !upload) return context.json({ error: "Pending import not found" }, 404);
    await dependencies.uploadStaging.remove(uploadId);
    return context.body(null, 204);
  });

  app.get("/api/provider-configurations", async (context) => {
    const configurations = await ProviderConfigurationModel.find({ userId: context.get("userId") }).sort({ provider: 1 }).lean();
    return context.json(configurations.map((item) => ({ provider: item.provider, keyHint: item.keyHint })));
  });

  app.put("/api/provider-configurations", async (context) => {
    const { provider, apiKey } = providerConfigurationSchema.parse(await context.req.json());
    const encrypted = encryptProviderKey(apiKey, dependencies.providerKeyEncryptionSecret);
    const configuration = await ProviderConfigurationModel.findOneAndUpdate(
      { userId: context.get("userId"), provider },
      { $set: encrypted, $setOnInsert: { userId: context.get("userId"), provider } },
      { upsert: true, returnDocument: "after" },
    ).lean();
    return context.json({ provider: configuration!.provider, keyHint: configuration!.keyHint });
  });

  app.delete("/api/provider-configurations/:provider", async (context) => {
    const provider = z.enum(AI_PROVIDERS).parse(context.req.param("provider"));
    await ProviderConfigurationModel.deleteOne({ userId: context.get("userId"), provider });
    return context.body(null, 204);
  });

  app.get("/api/conversations", async (context) => {
    const conversations = await ConversationModel.find({ userId: context.get("userId") }).sort({ lastMessageAt: -1 }).lean();
    return context.json(conversations.map(serializeDocument));
  });

  app.get("/api/conversations/:conversationId", async (context) => {
    const conversation = await ConversationModel.findOne({ _id: context.req.param("conversationId"), userId: context.get("userId") }).lean();
    if (!conversation) return context.json({ error: "Conversation not found" }, 404);
    const latestAnalysis = await AnalysisModel.findOne({ conversationId: conversation._id, status: "completed" })
      .sort({ createdAt: -1 })
      .lean();
    const [corrections, transcriptionCosts, analysisCosts] = await Promise.all([
      latestAnalysis ? InsightCorrectionModel.find({ analysisId: latestAnalysis._id }).lean() : [],
      MessageModel.aggregate([
        { $match: { conversationId: conversation._id } },
        { $group: { _id: null, estimatedCostUsd: { $sum: { $ifNull: ["$transcript.estimatedCostUsd", 0] } } } },
      ]),
      AnalysisModel.aggregate([
        { $match: { conversationId: conversation._id } },
        { $group: { _id: null, estimatedCostUsd: { $sum: { $ifNull: ["$usage.estimatedCostUsd", 0] } } } },
      ]),
    ]);
    const transcriptionEstimatedUsd = transcriptionCosts[0]?.estimatedCostUsd ?? 0;
    const analysisEstimatedUsd = analysisCosts[0]?.estimatedCostUsd ?? 0;
    return context.json({
      conversation: serializeDocument(conversation),
      analysis: latestAnalysis ? serializeDocument(latestAnalysis) : null,
      corrections: corrections.map(serializeDocument),
      cost: {
        currency: "USD",
        estimated: true,
        transcriptionEstimatedUsd,
        analysisEstimatedUsd,
        totalEstimatedUsd: transcriptionEstimatedUsd + analysisEstimatedUsd,
        latestAnalysisEstimatedUsd: latestAnalysis?.usage?.estimatedCostUsd ?? 0,
      },
    });
  });

  app.patch("/api/conversations/:conversationId", async (context) => {
    const { title } = renameConversationSchema.parse(await context.req.json());
    const conversation = await ConversationModel.findOneAndUpdate(
      { _id: context.req.param("conversationId"), userId: context.get("userId") },
      { $set: { title } },
      { returnDocument: "after" },
    ).lean();
    if (!conversation) return context.json({ error: "Conversation not found" }, 404);
    return context.json(serializeDocument(conversation));
  });

  app.get("/api/conversations/:conversationId/candidates", async (context) => {
    const conversation = await ConversationModel.findOne({ _id: context.req.param("conversationId"), userId: context.get("userId") }).lean();
    if (!conversation) return context.json({ error: "Conversation not found" }, 404);
    if (!conversation.analysisRevision) return context.json({ items: [], nextCursor: null });
    const requestedLimit = Number(context.req.query("limit") ?? DEFAULT_MESSAGE_PAGE_SIZE);
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(requestedLimit, MAXIMUM_MESSAGE_PAGE_SIZE))
      : DEFAULT_MESSAGE_PAGE_SIZE;
    const cursor = context.req.query("cursor");
    const search = context.req.query("search")?.trim();
    const categoryValue = context.req.query("category")?.trim();
    const category = categoryValue ? z.enum(ANALYSIS_CATEGORIES).parse(categoryValue) : undefined;
    const subjectName = context.req.query("subjectName")?.trim();
    const minimumConfidence = Number(context.req.query("minimumConfidence") ?? 0);
    const candidates = await InsightCandidateModel.find({
      conversationId: conversation._id,
      revision: conversation.analysisRevision,
      ...(cursor ? { _id: { $lt: z.string().min(1).parse(cursor) } } : {}),
      ...(category ? { category } : {}),
      ...(subjectName ? { subjectName } : {}),
      ...(Number.isFinite(minimumConfidence) && minimumConfidence > 0 ? { confidence: { $gte: minimumConfidence } } : {}),
      ...(search ? { $or: [
        { title: { $regex: escapeRegularExpression(search), $options: "i" } },
        { summary: { $regex: escapeRegularExpression(search), $options: "i" } },
        { subjectName: { $regex: escapeRegularExpression(search), $options: "i" } },
        { "evidence.excerpt": { $regex: escapeRegularExpression(search), $options: "i" } },
      ] } : {}),
    }).sort({ _id: -1 }).limit(limit + 1).lean();
    const items = candidates.slice(0, limit);
    return context.json({
      items: items.map(serializeCandidate),
      nextCursor: candidates.length > limit ? items.at(-1)?._id.toString() ?? null : null,
    });
  });

  app.delete("/api/conversations/:conversationId", async (context) => {
    const conversationId = context.req.param("conversationId");
    const conversation = await ConversationModel.findOne({ _id: conversationId, userId: context.get("userId") }).lean();
    if (!conversation) return context.json({ error: "Conversation not found" }, 404);
    const [messages, analyses] = await Promise.all([
      MessageModel.find({ conversationId }).select({ _id: 1, storageKey: 1 }).lean(),
      AnalysisModel.find({ conversationId }).select({ _id: 1, revision: 1 }).lean(),
    ]);
    await ConversationModel.deleteOne({ _id: conversationId });
    await Promise.all([
      removeQueueJobs(dependencies.transcriptionQueue, messages.map((message) => `transcription-${message._id.toString()}`)),
      removeQueueJobs(dependencies.analysisQueue, [
        ...analyses.map((analysis) => `analysis-${conversationId}-${analysis.revision}`),
        ...(conversation.analysisRevision ? [`analysis-${conversationId}-${conversation.analysisRevision}`] : []),
      ]),
    ]);
    const analysisIds = analyses.map((analysis) => analysis._id);
    await Promise.all([
      MessageModel.deleteMany({ conversationId }),
      AnalysisModel.deleteMany({ conversationId }),
      InsightCandidateModel.deleteMany({ conversationId }),
      ImportModel.deleteMany({ conversationId }),
      InsightCorrectionModel.deleteMany({ analysisId: { $in: analysisIds } }),
    ]);
    await deleteStoredObjects(dependencies.storage, messages.flatMap((message) => message.storageKey ? [message.storageKey] : []));
    return context.body(null, 204);
  });

  app.get("/api/conversations/:conversationId/insights.pdf", async (context) => {
    const conversation = await ConversationModel.findOne({ _id: context.req.param("conversationId"), userId: context.get("userId") }).lean();
    if (!conversation) return context.json({ error: "Conversation not found" }, 404);
    const analysis = await AnalysisModel.findOne({ conversationId: conversation._id, status: "completed" })
      .sort({ createdAt: -1 })
      .lean();
    if (!analysis?.overview) return context.json({ error: "Completed analysis not found" }, 404);

    const corrections = await InsightCorrectionModel.find({ analysisId: analysis._id }).lean();
    const evidenceMessageIds = analysis.insights.flatMap((insight) => insight.evidence.map((evidence) => evidence.messageId));
    const evidenceMessages = await MessageModel.find({ _id: { $in: evidenceMessageIds } }).lean();
    const evidenceMessagesById = new Map(evidenceMessages.map((message) => [message._id.toString(), message]));
    const pdf = await createInsightsPdf({
      conversationTitle: conversation.title,
      language: analysis.language,
      overview: analysis.overview,
      ...(analysis.completedAt ? { completedAt: analysis.completedAt } : {}),
      insights: analysis.insights.map((insight) => ({
        id: insight._id.toString(),
        category: insight.category,
        title: insight.title,
        summary: insight.summary,
        confidence: insight.confidence,
        evidence: insight.evidence.map((evidence) => {
          const message = evidenceMessagesById.get(evidence.messageId.toString());
          return {
            messageId: evidence.messageId.toString(),
            excerpt: evidence.excerpt,
            ...(message?.senderName ? { senderName: message.senderName } : {}),
            ...(message?.sentAt ? { sentAt: message.sentAt } : {}),
          };
        }),
      })),
      corrections: corrections.map((correction) => ({
        insightId: correction.insightId.toString(),
        decision: correction.decision,
        ...(correction.title ? { title: correction.title } : {}),
        ...(correction.summary ? { summary: correction.summary } : {}),
      })),
    });
    context.header("Content-Type", "application/pdf");
    context.header("Content-Disposition", `attachment; filename="${pdfFileName(conversation.title)}-insights.pdf"`);
    context.header("Content-Length", String(pdf.byteLength));
    return context.body(new Uint8Array(pdf));
  });

  app.get("/api/conversations/:conversationId/messages", async (context) => {
    const cursor = context.req.query("cursor") ? decodeMessageCursor(context.req.query("cursor")!) : null;
    const search = context.req.query("search")?.trim();
    const senderName = context.req.query("senderName")?.trim();
    const kindValue = context.req.query("kind")?.trim();
    const kind = kindValue ? messageKindSchema.parse(kindValue) : undefined;
    const dateFrom = parseOptionalDate(context.req.query("dateFrom"));
    const dateTo = parseOptionalDate(context.req.query("dateTo"));
    const requestedLimit = Number(context.req.query("limit") ?? DEFAULT_MESSAGE_PAGE_SIZE);
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(requestedLimit, MAXIMUM_MESSAGE_PAGE_SIZE))
      : DEFAULT_MESSAGE_PAGE_SIZE;
    const filters = [
      { conversationId: context.req.param("conversationId"), userId: context.get("userId") },
      ...(cursor ? [{ $or: [
        { sentAt: { $lt: cursor.sentAt } },
        { sentAt: cursor.sentAt, _id: { $lt: cursor.id } },
      ] }] : []),
      ...(search ? [{
        $or: [
          { text: { $regex: escapeRegularExpression(search), $options: "i" } },
          { "transcript.text": { $regex: escapeRegularExpression(search), $options: "i" } },
        ],
      }] : []),
      ...(senderName ? [{ senderName }] : []),
      ...(kind ? [{ kind }] : []),
      ...(dateFrom || dateTo ? [{ sentAt: {
        ...(dateFrom ? { $gte: dateFrom } : {}),
        ...(dateTo ? { $lte: dateTo } : {}),
      } }] : []),
    ];
    const messages = await MessageModel.find({ $and: filters }).sort({ sentAt: -1, _id: -1 }).limit(limit + 1).lean();
    const items = messages.slice(0, limit);
    const lastItem = items.at(-1);
    return context.json({
      items: items.map(serializeDocument),
      nextCursor: messages.length > limit && lastItem ? encodeMessageCursor(lastItem.sentAt, lastItem._id.toString()) : null,
    });
  });

  app.get("/api/messages/:messageId", async (context) => {
    const message = await MessageModel.findOne({ _id: context.req.param("messageId"), userId: context.get("userId") }).lean();
    if (!message) return context.json({ error: "Message not found" }, 404);
    return context.json(serializeDocument(message));
  });

  app.get("/api/messages/:messageId/media", async (context) => {
    const message = await MessageModel.findOne({ _id: context.req.param("messageId"), userId: context.get("userId") }).lean();
    if (!message?.storageKey) return context.json({ error: "Media not found" }, 404);
    const bytes = await dependencies.storage.getObject(message.storageKey);
    context.header("Content-Type", audioContentType(message.attachmentName));
    context.header("Content-Length", String(bytes.byteLength));
    return context.body(new Uint8Array(bytes));
  });

  app.post("/api/conversations/:conversationId/analyze", async (context) => {
    const conversationId = context.req.param("conversationId");
    const revision = createAnalysisRevision();
    const conversation = await ConversationModel.findOneAndUpdate({ _id: conversationId, userId: context.get("userId") }, {
      $set: {
        analysisStatus: "pending",
        analysisRevision: revision,
        processingProgress: { stage: "queued", completed: 0, total: 1, detail: "Waiting for analysis" },
      },
      $unset: { analysisError: 1 },
    });
    if (!conversation) return context.json({ error: "Conversation not found" }, 404);
    const unfinishedTranscriptions = await MessageModel.countDocuments({
      conversationId,
      transcriptionStatus: { $in: ["pending", "processing"] },
    });
    if (unfinishedTranscriptions === 0) await enqueueConversationAnalysis(dependencies.analysisQueue, conversationId, revision);
    return context.json({ status: unfinishedTranscriptions === 0 ? "queued" : "waiting-for-transcriptions" }, 202);
  });

  app.delete("/api/conversations/:conversationId/analysis", async (context) => {
    const conversationId = context.req.param("conversationId");
    const conversation = await ConversationModel.findOne({ _id: conversationId, userId: context.get("userId") }).lean();
    if (!conversation) return context.json({ error: "Conversation not found" }, 404);
    if (!conversation.analysisRevision || !["pending", "processing"].includes(conversation.analysisStatus)) {
      return context.json({ status: conversation.analysisStatus });
    }
    const cancelledRevision = conversation.analysisRevision;
    const previousCompletedAnalysis = await AnalysisModel.findOne({
      conversationId,
      userId: context.get("userId"),
      status: "completed",
      revision: { $ne: cancelledRevision },
    }).sort({ createdAt: -1 }).lean();
    await Promise.all([
      ConversationModel.updateOne(
        { _id: conversationId, analysisRevision: cancelledRevision },
        previousCompletedAnalysis
          ? { $set: {
              analysisStatus: "completed",
              analysisRevision: previousCompletedAnalysis.revision,
              processingProgress: { stage: "completed", completed: 1, total: 1, detail: "Analysis complete" },
            }, $unset: { analysisError: 1 } }
          : { $set: {
              analysisStatus: "cancelled",
              processingProgress: { stage: "cancelled", completed: 0, total: 1, detail: "Analysis cancelled" },
            }, $unset: { analysisError: 1 } },
      ),
      AnalysisModel.updateMany(
        { conversationId, revision: cancelledRevision, status: { $in: ["pending", "processing"] } },
        { $set: { status: "cancelled", error: "Analysis cancelled" } },
      ),
    ]);
    await removeQueueJobs(dependencies.analysisQueue, [`analysis-${conversationId}-${cancelledRevision}`]);
    return context.json({ status: "cancelled" }, 202);
  });

  app.put("/api/analyses/:analysisId/insights/:insightId/correction", async (context) => {
    const correction = correctionSchema.parse(await context.req.json());
    const analysis = await AnalysisModel.findOne({ _id: context.req.param("analysisId"), userId: context.get("userId") }).lean();
    if (!analysis) return context.json({ error: "Analysis not found" }, 404);
    const saved = await InsightCorrectionModel.findOneAndUpdate(
      { analysisId: context.req.param("analysisId"), insightId: context.req.param("insightId") },
      { $set: correction, $setOnInsert: { userId: context.get("userId") } },
      { upsert: true, returnDocument: "after" },
    ).lean();
    return context.json(serializeDocument(saved));
  });

  app.onError((error, context) => {
    console.error(error);
    const invalidRequest = error instanceof z.ZodError;
    const uploadTooLarge = error.message.toLowerCase().includes("limit");
    return context.json(
      { error: invalidRequest ? "Invalid request" : error.message },
      invalidRequest ? 400 : uploadTooLarge ? 413 : 500,
    );
  });

  return app;
}

function decodeFileName(value?: string): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}

function parseContentLength(value?: string): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseOptionalDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function serializeDocument(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document, _id: String(document._id) };
}

async function savePendingImport(
  userId: string,
  uploadId: string,
  fileName: string,
  preview: Awaited<ReturnType<typeof createImportPreviewFromFile>>,
) {
  return PendingImportModel.findOneAndUpdate(
    { uploadId },
    { $set: { userId, uploadId, fileName, ...preview } },
    { upsert: true, returnDocument: "after" },
  ).lean();
}

function serializePendingImport(pendingImport: Record<string, any> | null): Record<string, unknown> {
  if (!pendingImport) throw new Error("Pending import could not be saved");
  return {
    ...serializeDocument(pendingImport),
    uploadId: pendingImport.uploadId,
    fileName: pendingImport.fileName,
    availableDateRange: {
      ...(pendingImport.availableDateRange?.from ? { from: new Date(pendingImport.availableDateRange.from).toISOString() } : {}),
      ...(pendingImport.availableDateRange?.to ? { to: new Date(pendingImport.availableDateRange.to).toISOString() } : {}),
    },
  };
}

function serializeCandidate(candidate: Record<string, unknown> & { evidence?: Array<{ messageId: unknown; excerpt: string }> }): Record<string, unknown> {
  return {
    ...serializeDocument(candidate),
    evidence: candidate.evidence?.map((item) => ({ ...item, messageId: String(item.messageId) })) ?? [],
  };
}

async function removeQueueJobs(queue: Queue, jobIds: string[]): Promise<void> {
  for (const jobId of [...new Set(jobIds)]) {
    const job = await queue.getJob(jobId);
    if (job) await job.remove().catch(() => undefined);
  }
}

async function deleteStoredObjects(storage: ObjectStorage, keys: string[]): Promise<void> {
  const batchSize = 50;
  for (let index = 0; index < keys.length; index += batchSize) {
    await Promise.all(keys.slice(index, index + batchSize).map((key) => storage.deleteObject(key)));
  }
}

function audioContentType(fileName?: string | null): string {
  const extension = fileName?.split(".").at(-1)?.toLowerCase();
  const types: Record<string, string> = {
    aac: "audio/aac", m4a: "audio/mp4", mp3: "audio/mpeg", ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/wav",
  };
  return extension ? types[extension] ?? "application/octet-stream" : "application/octet-stream";
}

function createAudioRangeResponse(bytes: Buffer, contentType: string, rangeHeader?: string): Response {
  const commonHeaders = {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Type": contentType,
  };
  if (!rangeHeader) {
    return new Response(new Uint8Array(bytes), {
      headers: { ...commonHeaders, "Content-Length": String(bytes.byteLength) },
    });
  }
  const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return new Response(null, { status: 416, headers: { ...commonHeaders, "Content-Range": `bytes */${bytes.byteLength}` } });
  const requestedStart = match[1] ? Number(match[1]) : undefined;
  const requestedEnd = match[2] ? Number(match[2]) : undefined;
  const start = requestedStart ?? Math.max(0, bytes.byteLength - (requestedEnd ?? 0));
  const end = Math.min(requestedEnd ?? bytes.byteLength - 1, bytes.byteLength - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= bytes.byteLength) {
    return new Response(null, { status: 416, headers: { ...commonHeaders, "Content-Range": `bytes */${bytes.byteLength}` } });
  }
  const selected = bytes.subarray(start, end + 1);
  return new Response(new Uint8Array(selected), {
    status: 206,
    headers: {
      ...commonHeaders,
      "Content-Length": String(selected.byteLength),
      "Content-Range": `bytes ${start}-${end}/${bytes.byteLength}`,
    },
  });
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pdfFileName(value: string): string {
  return value.normalize("NFKD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "conversation";
}

export function encodeMessageCursor(sentAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ sentAt: sentAt.toISOString(), id })).toString("base64url");
}

export function decodeMessageCursor(cursor: string): { sentAt: Date; id: string } {
  const value = z.object({ sentAt: z.iso.datetime(), id: z.string().min(1) }).parse(
    JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
  );
  return { sentAt: new Date(value.sentAt), id: value.id };
}
