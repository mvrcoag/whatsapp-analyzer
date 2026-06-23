import { describe, expect, it } from "vitest";
import { createInitials, formatConversationRange } from "./presentation.js";

describe("conversation presentation", () => {
  it("creates compact initials for conversation avatars", () => {
    expect(createInitials("Ana María López")).toBe("AM");
  });

  it("formats the conversation date range", () => {
    expect(formatConversationRange({
      _id: "1",
      title: "Ana",
      participants: ["Ana"],
      messageCount: 2,
    analysisStatus: "completed",
    analysisLanguage: "en",
      firstMessageAt: "2023-01-01T00:00:00.000Z",
      lastMessageAt: "2024-06-01T00:00:00.000Z",
    })).toBe("Jan 2023 – Jun 2024");
  });
});
