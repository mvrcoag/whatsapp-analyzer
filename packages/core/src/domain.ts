import { z } from "zod";
import type { Readable } from "node:stream";
import { AI_PROVIDERS, ANALYSIS_CATEGORIES, ANALYSIS_LANGUAGES, ANALYSIS_MODELS, PROCESSING_STAGES } from "./constants.js";

export const aiProviderSchema = z.enum(AI_PROVIDERS);
export type AiProvider = z.infer<typeof aiProviderSchema>;
export const analysisModelSchema = z.string().refine((model) => Object.values(ANALYSIS_MODELS).flat().includes(model as never));

export const analysisLanguageSchema = z.enum(ANALYSIS_LANGUAGES);
export type AnalysisLanguage = z.infer<typeof analysisLanguageSchema>;

export const messageKindSchema = z.enum(["text", "audio", "system"]);
export type MessageKind = z.infer<typeof messageKindSchema>;

export const processingStatusSchema = z.enum([
  "pending",
  "processing",
  "completed",
  "failed",
  "cancelled",
]);
export type ProcessingStatus = z.infer<typeof processingStatusSchema>;

export const parsedMessageSchema = z.object({
  externalId: z.string(),
  sentAt: z.date(),
  senderName: z.string().nullable(),
  kind: messageKindSchema,
  text: z.string().nullable(),
  attachmentName: z.string().nullable(),
  sourceLine: z.number().int().positive(),
});
export type ParsedMessage = z.infer<typeof parsedMessageSchema>;

export const evidenceSchema = z.object({
  messageId: z.string(),
  excerpt: z.string(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const generatedInsightSchema = z.object({
  category: z.enum(ANALYSIS_CATEGORIES),
  subjectName: z.string().nullable(),
  title: z.string(),
  summary: z.string(),
  confidence: z.number().min(0).max(1),
  evidence: z.array(evidenceSchema).min(1),
  recurrenceCount: z.number().int().positive(),
});
export type GeneratedInsight = z.infer<typeof generatedInsightSchema>;

export const conversationAnalysisSchema = z.object({
  overview: z.string(),
  insights: z.array(generatedInsightSchema),
});
export type ConversationAnalysis = z.infer<typeof conversationAnalysisSchema>;

export const processingProgressSchema = z.object({
  stage: z.enum(PROCESSING_STAGES),
  completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  detail: z.string(),
});
export type ProcessingProgress = z.infer<typeof processingProgressSchema>;

export interface ImportedAttachment {
  name: string;
  bytes: Buffer;
}

export interface ParsedWhatsAppExport {
  chatFileName: string;
  messages: ParsedMessage[];
  attachments: Map<string, ImportedAttachment>;
  participants: string[];
}

export interface StoredObject {
  key: string;
  size: number;
}

export interface ObjectStorage {
  putObject(key: string, bytes: Buffer): Promise<StoredObject>;
  putObjectStream(key: string, stream: Readable, size?: number): Promise<StoredObject>;
  getObject(key: string): Promise<Buffer>;
  objectExists(key: string): Promise<boolean>;
  deleteObject(key: string): Promise<void>;
}

export interface AudioTranscriber {
  transcribeAudio(bytes: Buffer, fileName: string, language: AnalysisLanguage): Promise<{
    text: string;
    language: string;
    durationSeconds?: number;
    estimatedCostUsd?: number;
    costPerMinuteUsd: number;
  }>;
}

export interface ConversationMessageForAnalysis {
  id: string;
  sentAt: string;
  senderName: string | null;
  content: string;
}

export interface ConversationAnalyzer {
  analyzeConversation(
    messages: ConversationMessageForAnalysis[],
    language: AnalysisLanguage,
    callbacks?: {
      onCandidates?(batchIndex: number, candidates: GeneratedInsight[]): Promise<void>;
      onProgress?(progress: ProcessingProgress): Promise<void>;
    },
  ): Promise<{
    analysis: ConversationAnalysis;
    usage: LanguageModelCost;
  }>;
}

export interface LanguageModelPricing {
  inputPerMillionTokensUsd: number;
  cachedInputPerMillionTokensUsd: number;
  outputPerMillionTokensUsd: number;
}

export interface LanguageModelCost extends LanguageModelPricing {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}
