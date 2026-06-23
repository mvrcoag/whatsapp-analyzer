import { describe, expect, it } from "vitest";
import { splitMessagesIntoBatches, synthesizeAnalysesHierarchically } from "../src/providers.js";
import { keepOnlyEvidenceFromMessages } from "../src/processors.js";

describe("splitMessagesIntoBatches", () => {
  it("preserves message order while limiting each batch", () => {
    const messages = Array.from({ length: 5 }, (_, index) => ({
      id: String(index), sentAt: new Date(index).toISOString(), senderName: "Ana", content: String(index),
    }));
    const batches = splitMessagesIntoBatches(messages, 2);
    expect(batches.map((batch) => batch.map((message) => message.id))).toEqual([["0", "1"], ["2", "3"], ["4"]]);
  });

  it("starts a new batch before long messages exceed the character limit", () => {
    const messages = [
      { id: "1", sentAt: new Date().toISOString(), senderName: "Ana", content: "a".repeat(6) },
      { id: "2", sentAt: new Date().toISOString(), senderName: "Ana", content: "b".repeat(6) },
    ];
    expect(splitMessagesIntoBatches(messages, 10, 10).map((batch) => batch.map((message) => message.id))).toEqual([["1"], ["2"]]);
  });
});

describe("synthesizeAnalysesHierarchically", () => {
  it("reduces large analysis sets through bounded synthesis groups", async () => {
    const analyses = Array.from({ length: 7 }, (_, index) => ({ overview: String(index), insights: [] }));
    const groupSizes: number[] = [];
    const result = await synthesizeAnalysesHierarchically(analyses, async (group) => {
      groupSizes.push(group.length);
      return { overview: group.map((analysis) => analysis.overview).join("+"), insights: [] };
    }, 3);
    expect(groupSizes.every((size) => size <= 3)).toBe(true);
    expect(result.overview).toContain("0");
    expect(result.overview).toContain("6");
  });
});

describe("keepOnlyEvidenceFromMessages", () => {
  it("drops invented citations and insights without valid evidence", () => {
    const result = keepOnlyEvidenceFromMessages({
      overview: "Overview",
      insights: [
        { category: "important-facts", subjectName: "Ana", title: "Valid", summary: "Valid", confidence: 1, recurrenceCount: 1, evidence: [{ messageId: "real", excerpt: "Evidence" }, { messageId: "invented", excerpt: "No" }] },
        { category: "important-facts", subjectName: null, title: "Invalid", summary: "Invalid", confidence: 1, recurrenceCount: 1, evidence: [{ messageId: "invented", excerpt: "No" }] },
      ],
    }, new Set(["real"]));
    expect(result.insights).toHaveLength(1);
    expect(result.insights[0]?.evidence).toEqual([{ messageId: "real", excerpt: "Evidence" }]);
  });
});
