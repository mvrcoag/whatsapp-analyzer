import { ANALYSIS_MODEL_OPTIONS } from "@whatsapp-analyzer/core/constants";
import type { ImportPreview } from "./api.js";

export function applySelectedModelPricing(preview: ImportPreview, model: string): ImportPreview {
  const pricing = ANALYSIS_MODEL_OPTIONS.find((option) => option.model === model);
  if (!pricing) return preview;
  const analysisUsd = (
    preview.estimatedCost.estimatedInputTokens * pricing.input
    + preview.estimatedCost.estimatedOutputTokens * pricing.output
  ) / 1_000_000;
  return {
    ...preview,
    estimatedCost: {
      ...preview.estimatedCost,
      analysisUsd,
      totalUsd: preview.estimatedCost.transcriptionUsd + analysisUsd,
    },
  };
}
