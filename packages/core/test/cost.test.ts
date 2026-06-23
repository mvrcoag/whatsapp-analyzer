import { describe, expect, it } from "vitest";
import { addLanguageModelUsage, createEmptyLanguageModelCost, estimateTranscriptionCost } from "../src/cost.js";

describe("cost estimates", () => {
  it("estimates transcription from audio duration", () => {
    expect(estimateTranscriptionCost(90, 0.003)).toBeCloseTo(0.0045);
  });

  it("prices regular, cached, and output tokens independently", () => {
    const initial = createEmptyLanguageModelCost({
      inputPerMillionTokensUsd: 0.4,
      cachedInputPerMillionTokensUsd: 0.1,
      outputPerMillionTokensUsd: 1.6,
    });
    const cost = addLanguageModelUsage(initial, {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      inputTokenDetails: { cacheReadTokens: 250_000 },
    });
    expect(cost.estimatedCostUsd).toBeCloseTo(1.925);
  });
});
