import { describe, expect, it } from "vitest";
import { applySelectedModelPricing } from "./pricing.js";
import type { ImportPreview } from "./api.js";

const preview = {
  estimatedCost: {
    currency: "USD",
    transcriptionUsd: 0.25,
    analysisUsd: 0,
    totalUsd: 0.25,
    estimatedInputTokens: 1_000_000,
    estimatedOutputTokens: 1_000_000,
  },
} as ImportPreview;

describe("selected model pricing", () => {
  it("updates analysis and total estimates when the model changes", () => {
    const mini = applySelectedModelPricing(preview, "gpt-5.4-mini");
    const flagship = applySelectedModelPricing(preview, "gpt-5.5");
    expect(mini.estimatedCost.analysisUsd).toBe(5.25);
    expect(mini.estimatedCost.totalUsd).toBe(5.5);
    expect(flagship.estimatedCost.analysisUsd).toBe(35);
    expect(flagship.estimatedCost.totalUsd).toBe(35.25);
  });
});
