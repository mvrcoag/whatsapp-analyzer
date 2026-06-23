import path from "node:path";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { ObjectStorage, StoredObject } from "./domain.js";

export class LocalObjectStorage implements ObjectStorage {
  constructor(private readonly rootDirectory: string) {}

  async putObject(key: string, bytes: Buffer): Promise<StoredObject> {
    const filePath = this.resolveSafeObjectPath(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, bytes);
    return { key, size: bytes.byteLength };
  }

  async putObjectStream(key: string, stream: Readable, size?: number): Promise<StoredObject> {
    const filePath = this.resolveSafeObjectPath(key);
    const temporaryPath = `${filePath}.partial`;
    await mkdir(path.dirname(filePath), { recursive: true });
    try {
      await pipeline(stream, createWriteStream(temporaryPath));
      await rename(temporaryPath, filePath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
    const storedSize = size ?? (await stat(filePath)).size;
    return { key, size: storedSize };
  }

  async getObject(key: string): Promise<Buffer> {
    return readFile(this.resolveSafeObjectPath(key));
  }

  async objectExists(key: string): Promise<boolean> {
    try {
      await stat(this.resolveSafeObjectPath(key));
      return true;
    } catch {
      return false;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await unlink(this.resolveSafeObjectPath(key)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  private resolveSafeObjectPath(key: string): string {
    const resolvedRoot = path.resolve(this.rootDirectory);
    const resolvedObject = path.resolve(resolvedRoot, key);
    if (!resolvedObject.startsWith(`${resolvedRoot}${path.sep}`)) throw new Error("Invalid storage key");
    return resolvedObject;
  }
}
