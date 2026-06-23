import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_MAX_UPLOAD_BYTES } from "@whatsapp-analyzer/core";
import { LocalUploadStaging } from "../src/upload-staging.js";

describe("local upload staging", () => {
  let temporaryDirectory: string | undefined;

  afterEach(async () => {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it("streams an upload to disk and removes it after use", async () => {
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "whatsapp-upload-test-"));
    const staging = new LocalUploadStaging(temporaryDirectory);
    const bytes = new TextEncoder().encode("streamed zip bytes");
    const staged = await staging.stage("chat.zip", new Blob([bytes]).stream(), bytes.byteLength);

    expect(await staging.get(staged.id)).toMatchObject({ fileName: "chat.zip", size: bytes.byteLength });
    await staging.remove(staged.id);
    await expect(staging.get(staged.id)).rejects.toThrow("not found or expired");
  });

  it("rejects a declared upload larger than 10 GB before reading its body", async () => {
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "whatsapp-upload-test-"));
    const staging = new LocalUploadStaging(temporaryDirectory);

    await expect(staging.stage(
      "chat.zip",
      new Blob([]).stream(),
      DEFAULT_MAX_UPLOAD_BYTES + 1,
    )).rejects.toThrow("10 GB upload limit");
  });

  it("assembles sequential upload chunks and reports durable progress", async () => {
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "whatsapp-upload-test-"));
    const staging = new LocalUploadStaging(temporaryDirectory);
    const firstChunk = new TextEncoder().encode("streamed ");
    const secondChunk = new TextEncoder().encode("zip bytes");
    const session = await staging.create("chat.zip", firstChunk.byteLength + secondChunk.byteLength);

    expect(await staging.append(session.id, new Blob([firstChunk]).stream(), 0, firstChunk.byteLength)).toBe(firstChunk.byteLength);
    expect(await staging.progress(session.id)).toBe(firstChunk.byteLength);
    expect(await staging.append(session.id, new Blob([secondChunk]).stream(), firstChunk.byteLength, secondChunk.byteLength)).toBe(firstChunk.byteLength + secondChunk.byteLength);

    const completed = await staging.complete(session.id);
    expect(completed.size).toBe(firstChunk.byteLength + secondChunk.byteLength);
    expect(await readFile(completed.filePath, "utf8")).toBe("streamed zip bytes");
  });

  it("rejects completing an interrupted chunked upload", async () => {
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "whatsapp-upload-test-"));
    const staging = new LocalUploadStaging(temporaryDirectory);
    const session = await staging.create("chat.zip", 100);

    await expect(staging.complete(session.id)).rejects.toThrow("Upload is incomplete");
  });
});
