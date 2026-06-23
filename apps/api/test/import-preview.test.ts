import AdmZip from "adm-zip";
import { describe, expect, it } from "vitest";
import { createImportPreview } from "../src/import-preview.js";

describe("import preview", () => {
  it("counts supported messages, voice notes, ignored media, and estimated cost", async () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from([
      "[1/2/24, 10:00:00 AM] Ana: Hello",
      "[1/2/24, 10:01:00 AM] Ana: <attached: voice.opus>",
      "[1/2/24, 10:02:00 AM] Ana: <attached: photo.jpg>",
    ].join("\n")));
    zip.addFile("voice.opus", Buffer.from("invalid-audio-for-duration-test"));
    zip.addFile("photo.jpg", Buffer.from("private-image-that-must-not-be-read"));

    const preview = await createImportPreview(zip.toBuffer(), "es", {
      transcriptionCostPerMinuteUsd: 0.003,
      analysis: {
        inputPerMillionTokensUsd: 1,
        cachedInputPerMillionTokensUsd: 0.1,
        outputPerMillionTokensUsd: 2,
      },
    });

    expect(preview.analysisLanguage).toBe("es");
    expect(preview.metrics).toMatchObject({
      totalExportEntries: 3,
      importableMessages: 2,
      textMessages: 1,
      voiceNotes: 1,
      ignoredMedia: 1,
      audioFilesWithKnownDuration: 0,
    });
    expect(preview.estimatedCost.analysisUsd).toBeGreaterThan(0);
  });

  it("limits preview metrics to an inclusive date range while preserving the archive range", async () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from([
      "[1/1/24, 10:00:00 AM] Ana: First day",
      "[1/2/24, 10:00:00 AM] Ana: Second day",
      "[1/3/24, 10:00:00 AM] Ana: Third day",
    ].join("\n")));
    const preview = await createImportPreview(zip.toBuffer(), "en", {
      transcriptionCostPerMinuteUsd: 0.003,
      analysis: { inputPerMillionTokensUsd: 1, cachedInputPerMillionTokensUsd: 0.1, outputPerMillionTokensUsd: 2 },
    }, {
      from: new Date("2024-01-02T00:00:00.000Z"),
      to: new Date("2024-01-02T23:59:59.999Z"),
    });
    expect(preview.metrics.importableMessages).toBe(1);
    expect(preview.availableDateRange.from?.toISOString()).toContain("2024-01-01");
    expect(preview.availableDateRange.to?.toISOString()).toContain("2024-01-03");
  });

  it("ranks expensive messages and removes exclusions from metrics and cost", async () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from([
      `[1/1/24, 10:00:00 AM] Ana: ${"Long expensive message ".repeat(500)}`,
      "[1/1/24, 10:01:00 AM] Ana: Short message",
    ].join("\n")));
    const pricing = {
      transcriptionCostPerMinuteUsd: 0.003,
      analysis: { inputPerMillionTokensUsd: 10, cachedInputPerMillionTokensUsd: 1, outputPerMillionTokensUsd: 2 },
    };
    const initial = await createImportPreview(zip.toBuffer(), "en", pricing);
    const expensive = initial.costReview.items[0];
    expect(expensive?.kind).toBe("text");
    expect(expensive?.characterCount).toBeGreaterThan(1_000);

    const excluded = await createImportPreview(zip.toBuffer(), "en", pricing, {
      excludedExternalIds: expensive ? [expensive.externalId] : [],
    });

    expect(excluded.metrics).toMatchObject({ importableMessages: 1, excludedMessages: 1 });
    expect(excluded.estimatedCost.totalUsd).toBeLessThan(initial.estimatedCost.totalUsd);
    expect(excluded.estimatedCost.excludedSavingsUsd).toBeGreaterThan(0);
    expect(excluded.costReview.items.find((item) => item.externalId === expensive?.externalId)?.excluded).toBe(true);
  });
});
