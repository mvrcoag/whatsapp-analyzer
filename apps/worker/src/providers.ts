import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { experimental_transcribe as transcribe, generateObject, type LanguageModel } from "ai";
import {
  addLanguageModelUsage,
  conversationAnalysisSchema,
  DEFAULT_ANALYSIS_BATCH_MAX_CHARACTERS,
  DEFAULT_ANALYSIS_BATCH_SIZE,
  DEFAULT_ANALYSIS_SYNTHESIS_GROUP_SIZE,
  MAXIMUM_CURATED_INSIGHTS_PER_CATEGORY,
  OPENAI_ANALYSIS_MODEL,
  OPENAI_TRANSCRIPTION_MODEL,
  createEmptyLanguageModelCost,
  countHierarchicalSynthesisCalls,
  estimateTranscriptionCost,
  readAudioDuration,
  type AudioTranscriber,
  type ConversationAnalysis,
  type ConversationAnalyzer,
  type ConversationMessageForAnalysis,
  type LanguageModelPricing,
  type AnalysisLanguage,
  type GeneratedInsight,
} from "@whatsapp-analyzer/core";

const MAXIMUM_EVIDENCE_PER_CURATED_INSIGHT = 8;

export function createOpenAIAudioTranscriber(apiKey: string, costPerMinuteUsd: number): AudioTranscriber {
  const openai = createOpenAI({ apiKey });
  return {
    async transcribeAudio(bytes, fileName, language) {
      const detectedDuration = await readAudioDuration(bytes, fileName);
      const result = await transcribe({
        model: openai.transcription(OPENAI_TRANSCRIPTION_MODEL),
        audio: bytes,
        providerOptions: { openai: { language } },
      });
      const durationSeconds = result.durationInSeconds ?? detectedDuration;
      return {
        text: result.text,
        language: result.language ?? "unknown",
        costPerMinuteUsd,
        ...(durationSeconds !== undefined ? {
          durationSeconds,
          estimatedCostUsd: estimateTranscriptionCost(durationSeconds, costPerMinuteUsd),
        } : {}),
      };
    },
  };
}

export function createOpenAIConversationAnalyzer(apiKey: string, pricing: LanguageModelPricing, model = OPENAI_ANALYSIS_MODEL): ConversationAnalyzer {
  const openai = createOpenAI({ apiKey });
  return createConversationAnalyzer(openai(model), pricing, "openai");
}

export function createAnthropicConversationAnalyzer(apiKey: string, pricing: LanguageModelPricing, model: string): ConversationAnalyzer {
  return createConversationAnalyzer(createAnthropic({ apiKey })(model), pricing, "anthropic");
}

export function createGoogleConversationAnalyzer(apiKey: string, pricing: LanguageModelPricing, model: string): ConversationAnalyzer {
  return createConversationAnalyzer(createGoogleGenerativeAI({ apiKey })(model), pricing, "google");
}

function createConversationAnalyzer(model: LanguageModel, pricing: LanguageModelPricing, provider: "openai" | "anthropic" | "google"): ConversationAnalyzer {
  return {
    async analyzeConversation(messages, language, callbacks) {
      let usage = createEmptyLanguageModelCost(pricing);
      const batchAnalyses: ConversationAnalysis[] = [];
      const batches = splitMessagesIntoBatches(messages, DEFAULT_ANALYSIS_BATCH_SIZE);
      const totalCalls = batches.length + countHierarchicalSynthesisCalls(batches.length, DEFAULT_ANALYSIS_SYNTHESIS_GROUP_SIZE);
      let completedCalls = 0;
      await callbacks?.onProgress?.({ stage: "analyzing", completed: 0, total: totalCalls, detail: "Extracting insight candidates" });
      for (const [batchIndex, batch] of batches.entries()) {
        const result = await generateObject({
          model,
          schema: conversationAnalysisSchema,
          system: createAnalysisSystemPrompt(language),
          prompt: formatMessagesForAnalysis(batch),
          ...(provider === "openai" ? { providerOptions: { openai: { store: false } } } : {}),
        });
        usage = addLanguageModelUsage(usage, result.usage);
        batchAnalyses.push(result.object);
        await callbacks?.onCandidates?.(batchIndex, result.object.insights);
        completedCalls += 1;
        await callbacks?.onProgress?.({
          stage: "analyzing",
          completed: completedCalls,
          total: totalCalls,
          detail: `Extracted candidates from ${batchIndex + 1} of ${batches.length} batches`,
        });
      }
      const analysis = await synthesizeAnalysesHierarchically(batchAnalyses, async (group) => {
        const synthesis = await generateObject({
          model,
          schema: conversationAnalysisSchema,
          system: `${createAnalysisSystemPrompt(language)}\nSynthesize the supplied batch analyses. Preserve valid message IDs exactly.`,
          prompt: JSON.stringify(group),
          ...(provider === "openai" ? { providerOptions: { openai: { store: false } } } : {}),
        });
        usage = addLanguageModelUsage(usage, synthesis.usage);
        completedCalls += 1;
        await callbacks?.onProgress?.({
          stage: "analyzing",
          completed: completedCalls,
          total: totalCalls,
          detail: "Building the relationship overview",
        });
        return synthesis.object;
      });
      return {
        analysis: {
          overview: analysis.overview,
          insights: curateInsightCandidates(batchAnalyses.flatMap((batch) => batch.insights)),
        },
        usage,
      };
    },
  };
}

export function splitMessagesIntoBatches(
  messages: ConversationMessageForAnalysis[],
  batchSize: number,
  maximumCharacters = DEFAULT_ANALYSIS_BATCH_MAX_CHARACTERS,
): ConversationMessageForAnalysis[][] {
  const batches: ConversationMessageForAnalysis[][] = [];
  let currentBatch: ConversationMessageForAnalysis[] = [];
  let currentCharacters = 0;
  for (const message of messages) {
    const messageCharacters = message.content.length;
    if (currentBatch.length > 0 && (currentBatch.length >= batchSize || currentCharacters + messageCharacters > maximumCharacters)) {
      batches.push(currentBatch);
      currentBatch = [];
      currentCharacters = 0;
    }
    currentBatch.push(message);
    currentCharacters += messageCharacters;
  }
  if (currentBatch.length > 0) batches.push(currentBatch);
  return batches;
}

export async function synthesizeAnalysesHierarchically(
  analyses: ConversationAnalysis[],
  synthesizeGroup: (group: ConversationAnalysis[]) => Promise<ConversationAnalysis>,
  groupSize = DEFAULT_ANALYSIS_SYNTHESIS_GROUP_SIZE,
): Promise<ConversationAnalysis> {
  if (analyses.length === 0) throw new Error("At least one batch analysis is required");
  let currentLevel = analyses;
  while (currentLevel.length > 1) {
    const nextLevel: ConversationAnalysis[] = [];
    for (let index = 0; index < currentLevel.length; index += groupSize) {
      const group = currentLevel.slice(index, index + groupSize);
      nextLevel.push(group.length === 1 ? group[0]! : await synthesizeGroup(group));
    }
    currentLevel = nextLevel;
  }
  return currentLevel[0]!;
}

function createAnalysisSystemPrompt(language: AnalysisLanguage): string {
  const outputLanguage = language === "es" ? "Spanish" : "English";
  return `Analyze a private WhatsApp relationship whose messages may be in English or Spanish.
Infer useful relationship traits, emotional tone, reciprocity, conflict, preferences, important facts, topics, commitments, communication patterns, and evolution.
Extract atomic, evidence-backed candidates rather than a short general summary. Capture each participant's likes, dislikes, preferences, recurring interests, important dates, personal facts, plans, and relationship patterns separately. Set subjectName to the person the candidate describes, or null when it describes the relationship.
Set recurrenceCount to 1 for extracted batch candidates; recurrence is calculated across batches by the application.
Aim for 3 to 12 distinct candidates when the messages contain enough evidence. Do not merge unrelated facts just to reduce the count.
Be specific but distinguish evidence from inference through confidence scores.
Every insight must cite at least one supplied message ID. Never invent IDs.
Do not diagnose mental health or present uncertain details as facts.
Write the overview, insight titles, and insight summaries in ${outputLanguage}. Preserve evidence excerpts in their original language.`;
}

export function curateInsightCandidates(candidates: GeneratedInsight[]): GeneratedInsight[] {
  const merged = new Map<string, GeneratedInsight>();
  for (const candidate of candidates) {
    const key = [candidate.category, candidate.subjectName ?? "relationship", normalizeCandidateText(candidate.title)].join("|");
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...candidate, recurrenceCount: 1 });
      continue;
    }
    const evidence = [...existing.evidence, ...candidate.evidence].filter((item, index, all) =>
      all.findIndex((other) => other.messageId === item.messageId && other.excerpt === item.excerpt) === index,
    );
    merged.set(key, {
      ...existing,
      confidence: Math.max(existing.confidence, candidate.confidence),
      evidence,
      recurrenceCount: (existing.recurrenceCount ?? 1) + 1,
    });
  }

  const selected: GeneratedInsight[] = [];
  const categories = new Map<string, GeneratedInsight[]>();
  for (const candidate of merged.values()) {
    const category = categories.get(candidate.category) ?? [];
    category.push(candidate);
    categories.set(candidate.category, category);
  }
  for (const category of categories.values()) {
    selected.push(...category
      .sort((left, right) => (right.recurrenceCount ?? 1) - (left.recurrenceCount ?? 1) || right.confidence - left.confidence)
      .slice(0, MAXIMUM_CURATED_INSIGHTS_PER_CATEGORY)
      .map((candidate) => ({ ...candidate, evidence: candidate.evidence.slice(0, MAXIMUM_EVIDENCE_PER_CURATED_INSIGHT) })));
  }
  return selected.sort((left, right) => (right.recurrenceCount ?? 1) - (left.recurrenceCount ?? 1) || right.confidence - left.confidence);
}

function normalizeCandidateText(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
}

function formatMessagesForAnalysis(messages: ConversationMessageForAnalysis[]): string {
  return messages.map((message) =>
    `[${message.id}] ${message.sentAt} | ${message.senderName ?? "System"}: ${message.content}`,
  ).join("\n");
}
