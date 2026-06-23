import { beforeEach, describe, expect, it, vi } from "vitest";
import { OPENAI_ANALYSIS_MODEL, OPENAI_TRANSCRIPTION_MODEL } from "@whatsapp-analyzer/core";

const aiMocks = vi.hoisted(() => ({
  createOpenAI: vi.fn(),
  transcribe: vi.fn(),
  generateObject: vi.fn(),
}));

vi.mock("@ai-sdk/openai", () => ({ createOpenAI: aiMocks.createOpenAI }));
vi.mock("ai", () => ({ experimental_transcribe: aiMocks.transcribe, generateObject: aiMocks.generateObject }));

import { createOpenAIAudioTranscriber, createOpenAIConversationAnalyzer, curateInsightCandidates } from "../src/providers.js";

describe("OpenAI provider adapters", () => {
  const languageModel = { provider: "openai", modelId: OPENAI_ANALYSIS_MODEL };
  const transcriptionModel = { provider: "openai", modelId: OPENAI_TRANSCRIPTION_MODEL };
  const provider = Object.assign(vi.fn(() => languageModel), { transcription: vi.fn(() => transcriptionModel) });

  beforeEach(() => {
    vi.clearAllMocks();
    aiMocks.createOpenAI.mockReturnValue(provider);
  });

  it("sends retained audio bytes through the AI SDK transcription API", async () => {
    aiMocks.transcribe.mockResolvedValue({ text: "Nos vemos mañana", language: "es" });
    const bytes = Buffer.from("OggS-example");

    const result = await createOpenAIAudioTranscriber("test-key", 0.003).transcribeAudio(bytes, "voice.opus", "es");

    expect(aiMocks.createOpenAI).toHaveBeenCalledWith({ apiKey: "test-key" });
    expect(provider.transcription).toHaveBeenCalledWith(OPENAI_TRANSCRIPTION_MODEL);
    expect(aiMocks.transcribe).toHaveBeenCalledWith({ model: transcriptionModel, audio: bytes, providerOptions: { openai: { language: "es" } } });
    expect(result).toEqual({ text: "Nos vemos mañana", language: "es", costPerMinuteUsd: 0.003 });
  });

  it("requests schema-constrained analysis with source message IDs", async () => {
    aiMocks.generateObject.mockResolvedValue({
      object: {
        overview: "Close friends",
        insights: [{ category: "important-facts", subjectName: "Ana", title: "Birthday", summary: "June 4", confidence: 1, recurrenceCount: 1, evidence: [{ messageId: "message-1", excerpt: "June 4" }] }],
      },
      usage: { inputTokens: 1_000, outputTokens: 500, inputTokenDetails: { cacheReadTokens: 0 } },
    });

    const onCandidates = vi.fn().mockResolvedValue(undefined);
    const onProgress = vi.fn().mockResolvedValue(undefined);
    const result = await createOpenAIConversationAnalyzer("test-key", {
      inputPerMillionTokensUsd: 0.4,
      cachedInputPerMillionTokensUsd: 0.1,
      outputPerMillionTokensUsd: 1.6,
    }).analyzeConversation([
      { id: "message-1", sentAt: "2026-06-20T00:00:00.000Z", senderName: "Ana", content: "My birthday is June 4" },
    ], "es", { onCandidates, onProgress });

    expect(provider).toHaveBeenCalledWith(OPENAI_ANALYSIS_MODEL);
    expect(aiMocks.generateObject).toHaveBeenCalledOnce();
    expect(aiMocks.generateObject.mock.calls[0]?.[0].prompt).toContain("[message-1]");
    expect(aiMocks.generateObject.mock.calls[0]?.[0].system).toContain("in Spanish");
    expect(aiMocks.generateObject.mock.calls[0]?.[0].providerOptions).toEqual({ openai: { store: false } });
    expect(onCandidates).toHaveBeenCalledWith(0, expect.arrayContaining([expect.objectContaining({ title: "Birthday" })]));
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ completed: 1, total: 1 }));
    expect(result.analysis.overview).toBe("Close friends");
    expect(result.usage.estimatedCostUsd).toBeCloseTo(0.0012);
  });

  it("keeps a balanced curated set instead of the lossy synthesis list", () => {
    const candidates = Array.from({ length: 14 }, (_, index) => ({
      category: "important-facts" as const,
      subjectName: "Ana",
      title: `Fact ${index}`,
      summary: `Summary ${index}`,
      confidence: 0.9,
      recurrenceCount: 1,
      evidence: [{ messageId: `message-${index}`, excerpt: `Evidence ${index}` }],
    })).concat([{
      category: "topics-and-interests" as const,
      subjectName: "Ana",
      title: "Likes hiking",
      summary: "Ana likes hiking",
      confidence: 0.8,
      recurrenceCount: 1,
      evidence: [{ messageId: "hiking", excerpt: "I love hiking" }],
    }]);

    const curated = curateInsightCandidates(candidates);

    expect(curated.filter((candidate) => candidate.category === "important-facts")).toHaveLength(10);
    expect(curated).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Likes hiking" })]));
  });

  it("uses an additional bounded synthesis call for multi-batch conversations", async () => {
    aiMocks.generateObject.mockResolvedValue({ object: { overview: "Batch", insights: [] } });
    const messages = Array.from({ length: 151 }, (_, index) => ({
      id: `message-${index}`,
      sentAt: "2026-06-20T00:00:00.000Z",
      senderName: "Ana",
      content: "Hello",
    }));

    await createOpenAIConversationAnalyzer("test-key", {
      inputPerMillionTokensUsd: 0.4,
      cachedInputPerMillionTokensUsd: 0.1,
      outputPerMillionTokensUsd: 1.6,
    }).analyzeConversation(messages, "en");

    expect(aiMocks.generateObject).toHaveBeenCalledTimes(3);
    expect(aiMocks.generateObject.mock.calls[2]?.[0].system).toContain("Synthesize");
  });
});
