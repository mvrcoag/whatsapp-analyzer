import path from "node:path";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { DEFAULT_MAX_UPLOAD_BYTES, MAXIMUM_UPLOAD_CHUNK_BYTES } from "@whatsapp-analyzer/core";

const STAGED_UPLOAD_RETENTION_MS = 24 * 60 * 60 * 1_000;

interface StagedUploadMetadata {
  fileName: string;
  size: number;
  expectedSize?: number;
}

export interface StagedUpload extends StagedUploadMetadata {
  id: string;
  filePath: string;
}

export interface UploadStaging {
  stage(fileName: string, body: ReadableStream<Uint8Array>, declaredSize?: number): Promise<StagedUpload>;
  create(fileName: string, expectedSize: number): Promise<StagedUpload>;
  append(id: string, body: ReadableStream<Uint8Array>, offset: number, declaredSize: number): Promise<number>;
  complete(id: string): Promise<StagedUpload>;
  progress(id: string): Promise<number>;
  get(id: string): Promise<StagedUpload>;
  remove(id: string): Promise<void>;
}

export class LocalUploadStaging implements UploadStaging {
  constructor(private readonly rootDirectory: string) {}

  async stage(fileName: string, body: ReadableStream<Uint8Array>, declaredSize?: number): Promise<StagedUpload> {
    if (declaredSize !== undefined && declaredSize > DEFAULT_MAX_UPLOAD_BYTES) throw uploadLimitError();
    const id = randomUUID();
    const filePath = this.zipPath(id);
    const metadataPath = this.metadataPath(id);
    await mkdir(this.rootDirectory, { recursive: true });
    await this.removeExpiredUploads();
    let receivedBytes = 0;
    const enforceUploadLimit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        receivedBytes += chunk.byteLength;
        callback(receivedBytes > DEFAULT_MAX_UPLOAD_BYTES ? uploadLimitError() : null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream), enforceUploadLimit, createWriteStream(filePath, { flags: "wx" }));
      await writeFile(metadataPath, JSON.stringify({ fileName, size: receivedBytes } satisfies StagedUploadMetadata));
      return { id, fileName, size: receivedBytes, filePath };
    } catch (error) {
      await Promise.all([rm(filePath, { force: true }), rm(metadataPath, { force: true })]);
      throw error;
    }
  }

  async create(fileName: string, expectedSize: number): Promise<StagedUpload> {
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 1 || expectedSize > DEFAULT_MAX_UPLOAD_BYTES) throw uploadLimitError();
    const id = randomUUID();
    await mkdir(this.rootDirectory, { recursive: true });
    await this.removeExpiredUploads();
    await writeFile(this.zipPath(id), new Uint8Array(), { flag: "wx" });
    await writeFile(this.metadataPath(id), JSON.stringify({ fileName, size: 0, expectedSize } satisfies StagedUploadMetadata), { flag: "wx" });
    return { id, fileName, size: 0, filePath: this.zipPath(id) };
  }

  async append(id: string, body: ReadableStream<Uint8Array>, offset: number, declaredSize: number): Promise<number> {
    const staged = await this.get(id);
    const metadata = await this.readMetadata(id);
    const currentSize = (await stat(staged.filePath)).size;
    if (currentSize !== offset) throw new Error(`Upload offset mismatch. Expected ${currentSize}.`);
    if (!Number.isSafeInteger(declaredSize) || declaredSize < 1 || declaredSize > MAXIMUM_UPLOAD_CHUNK_BYTES) throw new Error("Invalid upload chunk size");
    if (metadata.expectedSize === undefined || currentSize + declaredSize > metadata.expectedSize) throw uploadLimitError();
    let receivedBytes = 0;
    const enforceChunkSize = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        receivedBytes += chunk.byteLength;
        callback(receivedBytes > declaredSize ? new Error("Upload chunk exceeds its declared size") : null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream), enforceChunkSize, createWriteStream(staged.filePath, { flags: "a" }));
      if (receivedBytes !== declaredSize) throw new Error("Upload chunk is incomplete");
      return currentSize + receivedBytes;
    } catch (error) {
      await truncate(staged.filePath, currentSize);
      throw error;
    }
  }

  async complete(id: string): Promise<StagedUpload> {
    const staged = await this.get(id);
    const metadata = await this.readMetadata(id);
    const receivedSize = (await stat(staged.filePath)).size;
    if (metadata.expectedSize === undefined || receivedSize !== metadata.expectedSize) throw new Error("Upload is incomplete");
    await writeFile(this.metadataPath(id), JSON.stringify({ fileName: metadata.fileName, size: receivedSize } satisfies StagedUploadMetadata));
    return { ...staged, size: receivedSize };
  }

  async progress(id: string): Promise<number> {
    const staged = await this.get(id);
    return (await stat(staged.filePath)).size;
  }

  async get(id: string): Promise<StagedUpload> {
    assertUploadId(id);
    try {
      const metadata = JSON.parse(await readFile(this.metadataPath(id), "utf8")) as StagedUploadMetadata;
      const filePath = this.zipPath(id);
      await stat(filePath);
      return { id, filePath, ...metadata };
    } catch {
      throw new Error("Staged upload not found or expired");
    }
  }

  private async readMetadata(id: string): Promise<StagedUploadMetadata> {
    return JSON.parse(await readFile(this.metadataPath(id), "utf8")) as StagedUploadMetadata;
  }

  async remove(id: string): Promise<void> {
    assertUploadId(id);
    await Promise.all([rm(this.zipPath(id), { force: true }), rm(this.metadataPath(id), { force: true })]);
  }

  private zipPath(id: string): string {
    return path.join(this.rootDirectory, `${id}.zip`);
  }

  private metadataPath(id: string): string {
    return path.join(this.rootDirectory, `${id}.json`);
  }

  private async removeExpiredUploads(): Promise<void> {
    const entries = await readdir(this.rootDirectory, { withFileTypes: true });
    await Promise.all(entries.filter((entry) => entry.isFile()).map(async (entry) => {
      const filePath = path.join(this.rootDirectory, entry.name);
      const metadata = await stat(filePath);
      if (Date.now() - metadata.mtimeMs > STAGED_UPLOAD_RETENTION_MS) await rm(filePath, { force: true });
    }));
  }
}

function assertUploadId(id: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id)) throw new Error("Invalid staged upload ID");
}

function uploadLimitError(): Error {
  return new Error("The WhatsApp ZIP exceeds the 10 GB upload limit");
}
