import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";
import { AI_PROVIDERS, ANALYSIS_CATEGORIES, ANALYSIS_LANGUAGES, DEFAULT_ANALYSIS_LANGUAGE, OPENAI_ANALYSIS_MODEL, PROCESSING_STAGES } from "./constants.js";

const conversationSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    title: { type: String, required: true },
    fingerprint: { type: String, required: true },
    participants: { type: [String], required: true },
    messageCount: { type: Number, required: true, default: 0 },
    firstMessageAt: { type: Date },
    lastMessageAt: { type: Date },
    analysisStatus: {
      type: String,
      enum: ["pending", "processing", "completed", "failed", "cancelled"],
      required: true,
      default: "pending",
    },
    analysisError: { type: String },
    analysisRevision: { type: String },
    analysisLanguage: { type: String, enum: ANALYSIS_LANGUAGES, required: true, default: DEFAULT_ANALYSIS_LANGUAGE },
    analysisProvider: { type: String, enum: AI_PROVIDERS, required: true, default: "openai" },
    analysisModel: { type: String, required: true, default: OPENAI_ANALYSIS_MODEL },
    processingProgress: {
      stage: { type: String, enum: PROCESSING_STAGES },
      completed: { type: Number, min: 0 },
      total: { type: Number, min: 0 },
      detail: { type: String },
    },
  },
  { timestamps: true },
);
conversationSchema.index({ userId: 1, fingerprint: 1 }, { unique: true });

const transcriptSchema = new Schema(
  {
    text: { type: String, required: true },
    language: { type: String, required: true },
    requestedLanguage: { type: String, enum: ANALYSIS_LANGUAGES, required: true, default: DEFAULT_ANALYSIS_LANGUAGE },
    model: { type: String, required: true },
    transcribedAt: { type: Date, required: true },
    durationSeconds: { type: Number },
    estimatedCostUsd: { type: Number },
    costPerMinuteUsd: { type: Number, required: true },
  },
  { _id: false },
);

const messageSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true, index: true },
    externalId: { type: String, required: true },
    sentAt: { type: Date, required: true, index: true },
    senderName: { type: String },
    kind: { type: String, enum: ["text", "audio", "system"], required: true },
    text: { type: String },
    attachmentName: { type: String },
    storageKey: { type: String },
    mediaSize: { type: Number },
    transcript: { type: transcriptSchema },
    transcriptionStatus: {
      type: String,
      enum: ["pending", "processing", "completed", "failed", "cancelled"],
    },
    transcriptionError: { type: String },
    transcriptionQueuedAt: { type: Date },
    sourceLine: { type: Number, required: true },
  },
  { timestamps: true },
);
messageSchema.index({ conversationId: 1, externalId: 1 }, { unique: true });

const evidenceSchema = new Schema(
  {
    messageId: { type: Schema.Types.ObjectId, ref: "Message", required: true },
    excerpt: { type: String, required: true },
  },
  { _id: false },
);

const insightSchema = new Schema(
  {
    category: { type: String, enum: ANALYSIS_CATEGORIES, required: true },
    subjectName: { type: String },
    title: { type: String, required: true },
    summary: { type: String, required: true },
    confidence: { type: Number, required: true, min: 0, max: 1 },
    evidence: { type: [evidenceSchema], required: true },
    recurrenceCount: { type: Number, min: 1 },
  },
  { timestamps: false },
);

const insightCandidateSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true, index: true },
    analysisId: { type: Schema.Types.ObjectId, ref: "Analysis", required: true, index: true },
    revision: { type: String, required: true, index: true },
    canonicalKey: { type: String, required: true },
    category: { type: String, enum: ANALYSIS_CATEGORIES, required: true },
    subjectName: { type: String },
    title: { type: String, required: true },
    summary: { type: String, required: true },
    confidence: { type: Number, required: true, min: 0, max: 1 },
    evidence: { type: [evidenceSchema], required: true },
    recurrenceCount: { type: Number, required: true, min: 1 },
    batchIndexes: { type: [Number], required: true, default: [] },
    firstObservedAt: { type: Date },
    lastObservedAt: { type: Date },
  },
  { timestamps: true },
);
insightCandidateSchema.index({ analysisId: 1, canonicalKey: 1 }, { unique: true });
insightCandidateSchema.index({ conversationId: 1, revision: 1, createdAt: -1 });

const analysisSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true, index: true },
    status: {
      type: String,
      enum: ["pending", "processing", "completed", "failed", "cancelled"],
      required: true,
    },
    model: { type: String, required: true },
    schemaVersion: { type: Number, required: true },
    revision: { type: String, required: true },
    language: { type: String, enum: ANALYSIS_LANGUAGES, required: true, default: DEFAULT_ANALYSIS_LANGUAGE },
    overview: { type: String },
    insights: { type: [insightSchema], required: true, default: [] },
    messageCount: { type: Number, required: true, default: 0 },
    error: { type: String },
    completedAt: { type: Date },
    usage: {
      inputTokens: { type: Number },
      cachedInputTokens: { type: Number },
      outputTokens: { type: Number },
      estimatedCostUsd: { type: Number },
      inputPerMillionTokensUsd: { type: Number },
      cachedInputPerMillionTokensUsd: { type: Number },
      outputPerMillionTokensUsd: { type: Number },
    },
  },
  { timestamps: true },
);

const insightCorrectionSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    analysisId: { type: Schema.Types.ObjectId, ref: "Analysis", required: true, index: true },
    insightId: { type: Schema.Types.ObjectId, required: true },
    decision: { type: String, enum: ["confirmed", "rejected", "edited"], required: true },
    title: { type: String },
    summary: { type: String },
  },
  { timestamps: true },
);
insightCorrectionSchema.index({ analysisId: 1, insightId: 1 }, { unique: true });

const importSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true, index: true },
    fileName: { type: String, required: true },
    status: { type: String, enum: ["completed", "failed"], required: true },
    importedMessages: { type: Number, required: true },
    duplicateMessages: { type: Number, required: true },
    queuedTranscriptions: { type: Number, required: true },
    analysisLanguage: { type: String, enum: ANALYSIS_LANGUAGES, required: true, default: DEFAULT_ANALYSIS_LANGUAGE },
    error: { type: String },
  },
  { timestamps: true },
);

const pendingImportSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    uploadId: { type: String, required: true, unique: true },
    fileName: { type: String, required: true },
    analysisLanguage: { type: String, enum: ANALYSIS_LANGUAGES, required: true },
    participants: { type: [String], required: true },
    metrics: { type: Schema.Types.Mixed, required: true },
    estimatedCost: { type: Schema.Types.Mixed, required: true },
    excludedExternalIds: { type: [String], required: true, default: [] },
    costReview: { type: Schema.Types.Mixed, required: true, default: { totalItems: 0, items: [] } },
    availableDateRange: {
      from: { type: Date },
      to: { type: Date },
    },
  },
  { timestamps: true },
);
pendingImportSchema.index({ userId: 1, createdAt: -1 });

const providerConfigurationSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    provider: { type: String, enum: AI_PROVIDERS, required: true },
    encryptedApiKey: { type: String, required: true },
    initializationVector: { type: String, required: true },
    authenticationTag: { type: String, required: true },
    keyHint: { type: String, required: true },
  },
  { timestamps: true },
);
providerConfigurationSchema.index({ userId: 1, provider: 1 }, { unique: true });

const uploadSessionSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    uploadId: { type: String, required: true, unique: true },
    fileName: { type: String, required: true },
    size: { type: Number, required: true },
  },
  { timestamps: true },
);

export type ConversationRecord = InferSchemaType<typeof conversationSchema>;
export type MessageRecord = InferSchemaType<typeof messageSchema>;
export type AnalysisRecord = InferSchemaType<typeof analysisSchema>;

type InsightCorrectionRecord = InferSchemaType<typeof insightCorrectionSchema>;
type ImportRecord = InferSchemaType<typeof importSchema>;
type InsightCandidateRecord = InferSchemaType<typeof insightCandidateSchema>;
type PendingImportRecord = InferSchemaType<typeof pendingImportSchema>;
type ProviderConfigurationRecord = InferSchemaType<typeof providerConfigurationSchema>;
type UploadSessionRecord = InferSchemaType<typeof uploadSessionSchema>;

export const ConversationModel = (mongoose.models.Conversation as Model<ConversationRecord> | undefined)
  ?? mongoose.model<ConversationRecord>("Conversation", conversationSchema);
export const MessageModel = (mongoose.models.Message as Model<MessageRecord> | undefined)
  ?? mongoose.model<MessageRecord>("Message", messageSchema);
export const AnalysisModel = (mongoose.models.Analysis as Model<AnalysisRecord> | undefined)
  ?? mongoose.model<AnalysisRecord>("Analysis", analysisSchema);
export const InsightCorrectionModel = (mongoose.models.InsightCorrection as Model<InsightCorrectionRecord> | undefined)
  ?? mongoose.model<InsightCorrectionRecord>("InsightCorrection", insightCorrectionSchema);
export const InsightCandidateModel = (mongoose.models.InsightCandidate as Model<InsightCandidateRecord> | undefined)
  ?? mongoose.model<InsightCandidateRecord>("InsightCandidate", insightCandidateSchema);
export const ImportModel = (mongoose.models.Import as Model<ImportRecord> | undefined)
  ?? mongoose.model<ImportRecord>("Import", importSchema);
export const PendingImportModel = (mongoose.models.PendingImport as Model<PendingImportRecord> | undefined)
  ?? mongoose.model<PendingImportRecord>("PendingImport", pendingImportSchema);
export const ProviderConfigurationModel = (mongoose.models.ProviderConfiguration as Model<ProviderConfigurationRecord> | undefined)
  ?? mongoose.model<ProviderConfigurationRecord>("ProviderConfiguration", providerConfigurationSchema);
export const UploadSessionModel = (mongoose.models.UploadSession as Model<UploadSessionRecord> | undefined)
  ?? mongoose.model<UploadSessionRecord>("UploadSession", uploadSessionSchema);
