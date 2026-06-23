import axios, { type AxiosProgressEvent } from "axios";
import { DEFAULT_UPLOAD_CHUNK_BYTES } from "@whatsapp-analyzer/core/constants";
import { ANALYSIS_MODEL_OPTIONS } from "@whatsapp-analyzer/core/constants";

const configuredApiUrl = import.meta.env.VITE_API_URL as string | undefined;
const configuredApiIsLocal = configuredApiUrl ? ["localhost", "127.0.0.1"].includes(new URL(configuredApiUrl).hostname) : false;
const webIsRemote = !["localhost", "127.0.0.1"].includes(window.location.hostname);
export const API_URL = webIsRemote && configuredApiIsLocal ? window.location.origin : configuredApiUrl ?? window.location.origin;
const api = axios.create({ baseURL: API_URL, withCredentials: true });
const MAXIMUM_CHUNK_UPLOAD_ATTEMPTS = 3;


export type AnalysisLanguage = "en" | "es";
export type AiProvider = "openai" | "anthropic" | "google";
export { ANALYSIS_MODEL_OPTIONS };

export interface Conversation {
  _id: string;
  title: string;
  participants: string[];
  messageCount: number;
  firstMessageAt?: string;
  lastMessageAt?: string;
  analysisStatus: "pending" | "processing" | "completed" | "failed" | "cancelled";
  analysisError?: string;
  analysisLanguage: AnalysisLanguage;
  analysisRevision?: string;
  processingProgress?: { stage: string; completed: number; total: number; detail: string };
}

export interface Message {
  _id: string;
  sentAt: string;
  senderName?: string;
  kind: "text" | "audio" | "system";
  text?: string;
  attachmentName?: string;
  transcript?: { text: string; language: string; durationSeconds?: number; estimatedCostUsd?: number; costPerMinuteUsd: number };
  transcriptionStatus?: string;
}

export interface MessagePage {
  items: Message[];
  nextCursor: string | null;
}

export interface MessageFilters {
  search: string;
  senderName: string;
  kind: string;
  dateFrom: string;
  dateTo: string;
}

export interface Insight {
  _id: string;
  category: string;
  subjectName?: string;
  title: string;
  summary: string;
  confidence: number;
  evidence: Array<{ messageId: string; excerpt: string }>;
  recurrenceCount?: number;
}

export interface InsightCandidate extends Insight {
  analysisId: string;
  recurrenceCount: number;
  firstObservedAt?: string;
  lastObservedAt?: string;
}

export interface CandidatePage {
  items: InsightCandidate[];
  nextCursor: string | null;
}

export interface CandidateFilters {
  search: string;
  category: string;
  subjectName: string;
  minimumConfidence: string;
}

export interface ConversationDetail {
  conversation: Conversation;
  analysis: null | { _id: string; overview: string; insights: Insight[]; completedAt: string };
  corrections: Array<{ insightId: string; decision: string; title?: string; summary?: string }>;
  cost: {
    currency: "USD";
    estimated: true;
    transcriptionEstimatedUsd: number;
    analysisEstimatedUsd: number;
    totalEstimatedUsd: number;
    latestAnalysisEstimatedUsd: number;
  };
}

export interface ImportPreview {
  uploadId: string;
  fileName: string;
  analysisLanguage: AnalysisLanguage;
  participants: string[];
  availableDateRange: { from?: string; to?: string };
  metrics: {
    totalExportEntries: number;
    importableMessages: number;
    textMessages: number;
    systemMessages: number;
    voiceNotes: number;
    ignoredMedia: number;
    audioDurationSeconds: number;
    audioFilesWithKnownDuration: number;
    excludedMessages: number;
  };
  estimatedCost: {
    currency: "USD";
    transcriptionUsd: number;
    analysisUsd: number;
    totalUsd: number;
    excludedSavingsUsd: number;
    estimatedInputTokens: number;
    estimatedOutputTokens: number;
  };
  excludedExternalIds?: string[];
  costReview: {
    totalItems: number;
    items: ImportCostReviewItem[];
  };
}

export interface ImportCostReviewItem {
  externalId: string;
  kind: "text" | "audio";
  sentAt: string;
  senderName?: string | null;
  estimatedCostUsd: number;
  analysisInputUsd: number;
  transcriptionUsd: number;
  excluded: boolean;
  characterCount?: number;
  excerpt?: string;
  attachmentName?: string | null;
  durationSeconds?: number;
  sizeBytes?: number;
}

export interface PendingImportItemDetail {
  externalId: string;
  kind: "text" | "audio";
  sentAt: string;
  senderName?: string | null;
  text?: string | null;
  attachmentName?: string | null;
}

export interface ProviderConfiguration { provider: AiProvider; keyHint: string }


export async function listConversations(): Promise<Conversation[]> {
  return (await api.get<Conversation[]>("/api/conversations")).data;
}

export async function getConversation(id: string): Promise<ConversationDetail> {
  return (await api.get<ConversationDetail>(`/api/conversations/${id}`)).data;
}

export async function getMessagesPage(id: string, cursor: string | null, filters: MessageFilters): Promise<MessagePage> {
  return (await api.get<MessagePage>(`/api/conversations/${id}/messages`, {
    params: { limit: 100, ...(cursor ? { cursor } : {}), ...definedFilters(filters) },
  })).data;
}

export async function getMessage(id: string): Promise<Message> {
  return (await api.get<Message>(`/api/messages/${id}`)).data;
}

export async function previewConversation({ file, language, onProgress }: {
  file: File;
  language: AnalysisLanguage;
  onProgress?(percentage: number): void;
}): Promise<ImportPreview> {
  const session = (await api.post<{ uploadId: string; uploadedBytes: number }>("/api/imports/uploads", {
    fileName: file.name,
    size: file.size,
  })).data;
  try {
    let uploadedBytes = session.uploadedBytes;
    while (uploadedBytes < file.size) {
      uploadedBytes = await uploadNextChunk(session.uploadId, file, uploadedBytes, onProgress);
    }
    return (await api.post<ImportPreview>(`/api/imports/uploads/${session.uploadId}/complete`, undefined, { params: { language } })).data;
  } catch (error) {
    await api.delete(`/api/imports/${session.uploadId}`).catch(() => undefined);
    throw error;
  }
}

async function uploadNextChunk(
  uploadId: string,
  file: File,
  offset: number,
  onProgress?: (percentage: number) => void,
): Promise<number> {
  const chunkEnd = Math.min(offset + DEFAULT_UPLOAD_CHUNK_BYTES, file.size);
  const chunk = file.slice(offset, chunkEnd);
  for (let attempt = 1; attempt <= MAXIMUM_CHUNK_UPLOAD_ATTEMPTS; attempt += 1) {
    try {
      return (await api.put<{ uploadedBytes: number }>(`/api/imports/uploads/${uploadId}`, chunk, {
        headers: { "Content-Type": "application/octet-stream", "X-Upload-Offset": String(offset) },
        onUploadProgress: (event: AxiosProgressEvent) => {
          onProgress?.(Math.min(100, Math.round((offset + event.loaded) / file.size * 100)));
        },
      })).data.uploadedBytes;
    } catch (error) {
      const uploadedBytes = await getUploadedBytes(uploadId).catch(() => offset);
      if (uploadedBytes > offset) return uploadedBytes;
      if (attempt === MAXIMUM_CHUNK_UPLOAD_ATTEMPTS) throw error;
    }
  }
  return offset;
}

async function getUploadedBytes(uploadId: string): Promise<number> {
  return (await api.get<{ uploadedBytes: number }>(`/api/imports/uploads/${uploadId}`)).data.uploadedBytes;
}

export async function importConversation({ uploadId, language, dateFrom, dateTo, excludedExternalIds, analysisProvider, analysisModel }: {
  uploadId: string;
  language: AnalysisLanguage;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
  excludedExternalIds?: string[];
  analysisProvider: AiProvider;
  analysisModel: string;
}): Promise<{
  conversationId: string;
  importedMessages: number;
  duplicateMessages: number;
  queuedTranscriptions: number;
}> {
  return (await api.post("/api/imports", { uploadId, dateFrom, dateTo, excludedExternalIds: excludedExternalIds ?? [], analysisProvider, analysisModel }, { params: { language } })).data;
}

export async function listPendingImports(): Promise<ImportPreview[]> {
  return (await api.get<ImportPreview[]>("/api/imports/pending")).data;
}

export async function refreshImportPreview(uploadId: string, dateFrom: string | undefined, dateTo: string | undefined, analysisProvider: AiProvider, analysisModel: string, excludedExternalIds: string[] = []): Promise<ImportPreview> {
  return (await api.post<ImportPreview>(`/api/imports/pending/${uploadId}/preview`, { dateFrom, dateTo, analysisProvider, analysisModel, excludedExternalIds })).data;
}

export async function getPendingImportItem(uploadId: string, externalId: string): Promise<PendingImportItemDetail> {
  return (await api.get<PendingImportItemDetail>(`/api/imports/pending/${uploadId}/items/${encodeURIComponent(externalId)}`)).data;
}

export async function savePendingImportExclusions(uploadId: string, excludedExternalIds: string[]): Promise<string[]> {
  return (await api.patch<{ excludedExternalIds: string[] }>(`/api/imports/pending/${uploadId}/exclusions`, { excludedExternalIds })).data.excludedExternalIds;
}

export function getPendingImportAudioUrl(uploadId: string, externalId: string): string {
  return `${API_URL}/api/imports/pending/${uploadId}/items/${encodeURIComponent(externalId)}/audio`;
}

export async function listProviderConfigurations(): Promise<ProviderConfiguration[]> {
  return (await api.get<ProviderConfiguration[]>("/api/provider-configurations")).data;
}

export async function saveProviderConfiguration(provider: AiProvider, apiKey: string): Promise<ProviderConfiguration> {
  return (await api.put<ProviderConfiguration>("/api/provider-configurations", { provider, apiKey })).data;
}

export async function deleteProviderConfiguration(provider: AiProvider): Promise<void> {
  await api.delete(`/api/provider-configurations/${provider}`);
}

export async function discardImport(uploadId: string): Promise<void> {
  await api.delete(`/api/imports/${uploadId}`);
}

export async function requestAnalysis(id: string): Promise<void> {
  await api.post(`/api/conversations/${id}/analyze`);
}

export async function cancelAnalysis(id: string): Promise<void> {
  await api.delete(`/api/conversations/${id}/analysis`);
}

export async function deleteConversation(id: string): Promise<void> {
  await api.delete(`/api/conversations/${id}`);
}

export async function renameConversation(id: string, title: string): Promise<Conversation> {
  return (await api.patch<Conversation>(`/api/conversations/${id}`, { title })).data;
}

export async function getCandidatesPage(id: string, cursor: string | null, filters: CandidateFilters): Promise<CandidatePage> {
  return (await api.get<CandidatePage>(`/api/conversations/${id}/candidates`, {
    params: { limit: 50, ...(cursor ? { cursor } : {}), ...definedFilters(filters) },
  })).data;
}

export async function saveCorrection(
  analysisId: string,
  insightId: string,
  correction: { decision: string; title?: string; summary?: string },
): Promise<void> {
  await api.put(`/api/analyses/${analysisId}/insights/${insightId}/correction`, correction);
}

export async function getMediaObjectUrl(messageId: string): Promise<string> {
  const response = await api.get<Blob>(`/api/messages/${messageId}/media`, { responseType: "blob" });
  return URL.createObjectURL(response.data);
}

export async function downloadInsightsPdf(conversationId: string, fileName: string): Promise<void> {
  const response = await api.get<Blob>(`/api/conversations/${conversationId}/insights.pdf`, { responseType: "blob" });
  const objectUrl = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = `${fileName}-insights.pdf`;
  link.click();
  URL.revokeObjectURL(objectUrl);
}

function definedFilters(filters: object): Record<string, string> {
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
}
