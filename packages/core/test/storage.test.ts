import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalObjectStorage } from "../src/storage.js";

describe("LocalObjectStorage", () => {
  it("stores and reads bytes", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "whatsapp-analyzer-"));
    const storage = new LocalObjectStorage(directory);
    await storage.putObject("conversation/audio.opus", Buffer.from("voice"));
    expect((await storage.getObject("conversation/audio.opus")).toString()).toBe("voice");
    expect(await storage.objectExists("conversation/audio.opus")).toBe(true);
  });

  it("rejects path traversal", async () => {
    const storage = new LocalObjectStorage(tmpdir());
    await expect(storage.putObject("../outside", Buffer.from("no"))).rejects.toThrow("Invalid storage key");
  });
});
