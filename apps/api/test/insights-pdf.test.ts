import { describe, expect, it } from "vitest";
import { createInsightsPdf } from "../src/insights-pdf.js";

describe("insights PDF", () => {
  it("exports reviewed insights and source context as a PDF", async () => {
    const pdf = await createInsightsPdf({
      conversationTitle: "Prueba conversación",
      language: "es",
      overview: "Una relación cercana con planes frecuentes.",
      completedAt: new Date("2026-06-20T12:00:00.000Z"),
      insights: [{
        id: "insight-1",
        category: "topics-and-interests",
        title: "Viajes",
        summary: "Hablan con frecuencia sobre viajes.",
        confidence: 0.95,
        evidence: [{ messageId: "message-1", excerpt: "Vamos a Oaxaca", senderName: "Ana", sentAt: new Date("2026-06-01T12:00:00.000Z") }],
      }],
      corrections: [{ insightId: "insight-1", decision: "confirmed" }],
    });

    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.byteLength).toBeGreaterThan(1_000);
  });
});
