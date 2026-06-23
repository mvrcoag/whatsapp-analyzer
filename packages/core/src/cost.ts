import type { LanguageModelCost, LanguageModelPricing } from "./domain.js";

const TOKENS_PER_MILLION = 1_000_000;
const SECONDS_PER_MINUTE = 60;

export function estimateTranscriptionCost(durationSeconds: number, costPerMinuteUsd: number): number {
  return durationSeconds / SECONDS_PER_MINUTE * costPerMinuteUsd;
}

export function createEmptyLanguageModelCost(pricing: LanguageModelPricing): LanguageModelCost {
  return { ...pricing, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
}

export function addLanguageModelUsage(
  current: LanguageModelCost,
  usage?: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
    inputTokenDetails?: { cacheReadTokens?: number | undefined };
  },
): LanguageModelCost {
  const inputTokens = usage?.inputTokens ?? 0;
  const cachedInputTokens = Math.min(usage?.inputTokenDetails?.cacheReadTokens ?? 0, inputTokens);
  const outputTokens = usage?.outputTokens ?? 0;
  const regularInputTokens = inputTokens - cachedInputTokens;
  const incrementalCost = (
    regularInputTokens * current.inputPerMillionTokensUsd
    + cachedInputTokens * current.cachedInputPerMillionTokensUsd
    + outputTokens * current.outputPerMillionTokensUsd
  ) / TOKENS_PER_MILLION;
  return {
    ...current,
    inputTokens: current.inputTokens + inputTokens,
    cachedInputTokens: current.cachedInputTokens + cachedInputTokens,
    outputTokens: current.outputTokens + outputTokens,
    estimatedCostUsd: current.estimatedCostUsd + incrementalCost,
  };
}
