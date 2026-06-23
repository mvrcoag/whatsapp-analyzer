import {
  DEFAULT_ANALYSIS_BATCH_SIZE,
  DEFAULT_ANALYSIS_SYNTHESIS_GROUP_SIZE,
  ESTIMATED_ANALYSIS_OUTPUT_TOKENS_PER_CALL,
  ESTIMATED_CHARACTERS_PER_TOKEN,
  ESTIMATED_SPEECH_TOKENS_PER_MINUTE,
  ESTIMATED_SYSTEM_PROMPT_TOKENS_PER_CALL,
  addLanguageModelUsage,
  countHierarchicalSynthesisCalls,
  createEmptyLanguageModelCost,
  estimateTranscriptionCost,
  isUnsupportedMediaMessage,
  openStreamingWhatsAppZip,
  readStreamToBuffer,
  readAudioDuration,
  MAXIMUM_AUDIO_ATTACHMENT_BYTES,
  IMPORT_COST_REVIEW_EXCERPT_CHARACTERS,
  IMPORT_COST_REVIEW_ITEM_LIMIT,
  type AnalysisLanguage,
  type LanguageModelPricing,
} from "@whatsapp-analyzer/core";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

export interface ImportPreviewPricing {
  transcriptionCostPerMinuteUsd: number;
  analysis: LanguageModelPricing;
}

export interface ImportDateRange {
  from?: Date;
  to?: Date;
  excludedExternalIds?: Iterable<string>;
}

export async function createImportPreview(
  bytes: Buffer,
  analysisLanguage: AnalysisLanguage,
  pricing: ImportPreviewPricing,
  dateRange: ImportDateRange = {},
) {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "whatsapp-analyzer-preview-"));
  const filePath = path.join(temporaryDirectory, "conversation.zip");
  try {
    await writeFile(filePath, bytes);
    return await createImportPreviewFromFile(filePath, analysisLanguage, pricing, dateRange);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function createImportPreviewFromFile(
  filePath: string,
  analysisLanguage: AnalysisLanguage,
  pricing: ImportPreviewPricing,
  dateRange: ImportDateRange = {},
) {
  const parsed = await openStreamingWhatsAppZip(filePath);
  try {
  const excludedExternalIds = new Set(dateRange.excludedExternalIds ?? []);
  const messagesInRange = parsed.messages.filter((message) => isWithinDateRange(message.sentAt, dateRange));
  const ignoredMediaMessages = messagesInRange.filter(isUnsupportedMediaMessage);
  const supportedMessages = messagesInRange.filter((message) => !isUnsupportedMediaMessage(message));
  const importableMessages = supportedMessages.filter((message) => !excludedExternalIds.has(message.externalId));
  const allImportableMessages = parsed.messages.filter((message) => !isUnsupportedMediaMessage(message));
  const importableDates = allImportableMessages.map((message) => message.sentAt.getTime());
  const audioDetails = new Map<string, { durationSeconds?: number; sizeBytes?: number }>();
  for (const message of supportedMessages.filter((item) => item.kind === "audio")) {
    const attachment = message.attachmentName ? await parsed.openAudioAttachment(message.attachmentName) : undefined;
    const durationSeconds = attachment
      ? await readAudioDuration(await readStreamToBuffer(attachment.stream, MAXIMUM_AUDIO_ATTACHMENT_BYTES), attachment.name)
      : undefined;
    audioDetails.set(message.externalId, {
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      ...(attachment?.size !== undefined ? { sizeBytes: attachment.size } : {}),
    });
  }
  const voiceNotes = importableMessages.filter((message) => message.kind === "audio");
  const audioDurations = voiceNotes.map((message) => audioDetails.get(message.externalId)?.durationSeconds);
  const audioDurationSeconds = audioDurations.reduce<number>((total, duration) => total + (duration ?? 0), 0);
  const transcriptionEstimatedUsd = estimateTranscriptionCost(
    audioDurationSeconds,
    pricing.transcriptionCostPerMinuteUsd,
  );
  const analysisEstimate = estimateAnalysisCost(importableMessages, audioDurationSeconds, pricing.analysis);
  const fullAudioDurationSeconds = supportedMessages
    .filter((message) => message.kind === "audio")
    .reduce((total, message) => total + (audioDetails.get(message.externalId)?.durationSeconds ?? 0), 0);
  const fullTranscriptionEstimatedUsd = estimateTranscriptionCost(fullAudioDurationSeconds, pricing.transcriptionCostPerMinuteUsd);
  const fullAnalysisEstimate = estimateAnalysisCost(supportedMessages, fullAudioDurationSeconds, pricing.analysis);
  const selectedEstimatedTotalUsd = transcriptionEstimatedUsd + analysisEstimate.estimatedCostUsd;
  const fullEstimatedTotalUsd = fullTranscriptionEstimatedUsd + fullAnalysisEstimate.estimatedCostUsd;
  const reviewableMessages = supportedMessages.filter((message) => message.kind === "text" || message.kind === "audio");
  const costReviewItems = selectCostReviewItems(reviewableMessages.map((message) => createCostReviewItem(
    message,
    audioDetails.get(message.externalId),
    pricing,
    excludedExternalIds.has(message.externalId),
  )), excludedExternalIds);

  return {
    analysisLanguage,
    participants: parsed.participants,
    availableDateRange: {
      ...(importableDates.length > 0 ? {
        from: new Date(Math.min(...importableDates)),
        to: new Date(Math.max(...importableDates)),
      } : {}),
    },
    metrics: {
      totalExportEntries: parsed.messages.length,
      importableMessages: importableMessages.length,
      textMessages: importableMessages.filter((message) => message.kind === "text").length,
      systemMessages: importableMessages.filter((message) => message.kind === "system").length,
      voiceNotes: voiceNotes.length,
      excludedMessages: supportedMessages.length - importableMessages.length,
      ignoredMedia: ignoredMediaMessages.length,
      audioDurationSeconds,
      audioFilesWithKnownDuration: audioDurations.filter((duration) => duration !== undefined).length,
    },
    estimatedCost: {
      currency: "USD" as const,
      transcriptionUsd: transcriptionEstimatedUsd,
      analysisUsd: analysisEstimate.estimatedCostUsd,
      totalUsd: selectedEstimatedTotalUsd,
      excludedSavingsUsd: Math.max(0, fullEstimatedTotalUsd - selectedEstimatedTotalUsd),
      estimatedInputTokens: analysisEstimate.inputTokens,
      estimatedOutputTokens: analysisEstimate.outputTokens,
    },
    excludedExternalIds: [...excludedExternalIds],
    costReview: {
      totalItems: reviewableMessages.length,
      items: costReviewItems,
    },
  };
  } finally {
    parsed.close();
  }
}

function createCostReviewItem(
  message: Awaited<ReturnType<typeof openStreamingWhatsAppZip>>["messages"][number],
  audio: { durationSeconds?: number; sizeBytes?: number } | undefined,
  pricing: ImportPreviewPricing,
  excluded: boolean,
) {
  const textCharacters = message.text?.length ?? 0;
  const textTokens = Math.ceil(textCharacters / ESTIMATED_CHARACTERS_PER_TOKEN);
  const speechTokens = Math.ceil((audio?.durationSeconds ?? 0) / 60 * ESTIMATED_SPEECH_TOKENS_PER_MINUTE);
  const analysisInputUsd = (textTokens + speechTokens) / 1_000_000 * pricing.analysis.inputPerMillionTokensUsd;
  const transcriptionUsd = estimateTranscriptionCost(audio?.durationSeconds ?? 0, pricing.transcriptionCostPerMinuteUsd);
  const text = message.text?.replace(/\s+/g, " ").trim() ?? "";
  return {
    externalId: message.externalId,
    kind: message.kind,
    sentAt: message.sentAt,
    senderName: message.senderName,
    estimatedCostUsd: analysisInputUsd + transcriptionUsd,
    analysisInputUsd,
    transcriptionUsd,
    excluded,
    ...(message.kind === "text" ? {
      characterCount: textCharacters,
      excerpt: text.length > IMPORT_COST_REVIEW_EXCERPT_CHARACTERS
        ? `${text.slice(0, IMPORT_COST_REVIEW_EXCERPT_CHARACTERS)}…`
        : text,
    } : {}),
    ...(message.kind === "audio" ? {
      attachmentName: message.attachmentName,
      ...(audio?.durationSeconds !== undefined ? { durationSeconds: audio.durationSeconds } : {}),
      ...(audio?.sizeBytes !== undefined ? { sizeBytes: audio.sizeBytes } : {}),
    } : {}),
  };
}

function selectCostReviewItems<T extends { externalId: string; estimatedCostUsd: number; characterCount?: number; durationSeconds?: number; sizeBytes?: number }>(
  items: T[],
  excludedExternalIds: Set<string>,
): T[] {
  const sorted = [...items].sort((left, right) => {
    const costDifference = right.estimatedCostUsd - left.estimatedCostUsd;
    if (costDifference !== 0) return costDifference;
    const rightSize = right.characterCount ?? right.durationSeconds ?? right.sizeBytes ?? 0;
    const leftSize = left.characterCount ?? left.durationSeconds ?? left.sizeBytes ?? 0;
    return rightSize - leftSize;
  });
  const selected = new Map(sorted.slice(0, IMPORT_COST_REVIEW_ITEM_LIMIT).map((item) => [item.externalId, item]));
  for (const item of sorted) if (excludedExternalIds.has(item.externalId)) selected.set(item.externalId, item);
  return [...selected.values()].sort((left, right) => right.estimatedCostUsd - left.estimatedCostUsd);
}

function isWithinDateRange(sentAt: Date, range: ImportDateRange): boolean {
  return (!range.from || sentAt >= range.from) && (!range.to || sentAt <= range.to);
}

function estimateAnalysisCost(
  messages: Awaited<ReturnType<typeof openStreamingWhatsAppZip>>["messages"],
  audioDurationSeconds: number,
  pricing: LanguageModelPricing,
) {
  const messageCharacters = messages.reduce((total, message) => total + (message.text?.length ?? 0), 0);
  const contentTokens = Math.ceil(messageCharacters / ESTIMATED_CHARACTERS_PER_TOKEN)
    + Math.ceil(audioDurationSeconds / 60 * ESTIMATED_SPEECH_TOKENS_PER_MINUTE);
  const batchCalls = Math.max(1, Math.ceil(messages.length / DEFAULT_ANALYSIS_BATCH_SIZE));
  const synthesisCalls = countHierarchicalSynthesisCalls(batchCalls, DEFAULT_ANALYSIS_SYNTHESIS_GROUP_SIZE);
  const modelCalls = batchCalls + synthesisCalls;
  const outputTokens = modelCalls * ESTIMATED_ANALYSIS_OUTPUT_TOKENS_PER_CALL;
  const synthesisInputTokens = synthesisCalls * DEFAULT_ANALYSIS_SYNTHESIS_GROUP_SIZE
    * ESTIMATED_ANALYSIS_OUTPUT_TOKENS_PER_CALL;
  const inputTokens = contentTokens + synthesisInputTokens + modelCalls * ESTIMATED_SYSTEM_PROMPT_TOKENS_PER_CALL;
  return addLanguageModelUsage(createEmptyLanguageModelCost(pricing), { inputTokens, outputTokens });
}
