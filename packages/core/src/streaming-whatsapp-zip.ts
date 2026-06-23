import path from "node:path";
import { Readable } from "node:stream";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import {
  MAXIMUM_AUDIO_ATTACHMENT_BYTES,
  MAXIMUM_CHAT_TEXT_BYTES,
  MAXIMUM_SUPPORTED_MEDIA_BYTES,
  MAXIMUM_ZIP_ENTRIES,
} from "./constants.js";
import type { ParsedMessage } from "./domain.js";
import { isAudioFile, parseWhatsAppText } from "./whatsapp-parser.js";

interface AudioZipEntry {
  entry: Entry;
  name: string;
  size: number;
}

export interface StreamingAudioAttachment {
  name: string;
  size: number;
  stream: Readable;
}

export interface StreamingWhatsAppArchive {
  chatFileName: string;
  messages: ParsedMessage[];
  participants: string[];
  openAudioAttachment(name: string): Promise<StreamingAudioAttachment | undefined>;
  close(): void;
}

export async function openStreamingWhatsAppZip(filePath: string): Promise<StreamingWhatsAppArchive> {
  const zip = await openZip(filePath);
  try {
    const scanned = await scanWhatsAppEntries(zip);
    const messages = parseWhatsAppText(scanned.chatText);
    const participants = [...new Set(messages.flatMap((message) => message.senderName ? [message.senderName] : []))];
    return {
      chatFileName: scanned.chatFileName,
      messages,
      participants,
      async openAudioAttachment(name) {
        const attachment = scanned.audioEntries.get(path.basename(name));
        if (!attachment) return undefined;
        return {
          name: attachment.name,
          size: attachment.size,
          stream: await openEntryStream(zip, attachment.entry),
        };
      },
      close: () => zip.close(),
    };
  } catch (error) {
    zip.close();
    throw error;
  }
}

export async function readStreamToBuffer(stream: Readable, maximumBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bytes.byteLength;
    if (totalBytes > maximumBytes) {
      stream.destroy();
      throw new Error("ZIP entry exceeds its processing limit");
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, totalBytes);
}

async function scanWhatsAppEntries(zip: ZipFile): Promise<{
  chatFileName: string;
  chatText: string;
  audioEntries: Map<string, AudioZipEntry>;
}> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let entryCount = 0;
    let supportedMediaBytes = 0;
    let chatFileName: string | undefined;
    let chatText: string | undefined;
    const audioEntries = new Map<string, AudioZipEntry>();

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    zip.on("error", fail);
    zip.on("entry", async (entry: Entry) => {
      try {
        entryCount += 1;
        if (entryCount > MAXIMUM_ZIP_ENTRIES) throw new Error("The WhatsApp ZIP contains too many entries");
        if (entry.fileName.endsWith("/") || !isSafeZipPath(entry.fileName)) {
          zip.readEntry();
          return;
        }
        const entryName = path.basename(entry.fileName);
        if (!chatText && path.extname(entryName).toLowerCase() === ".txt") {
          if (entry.uncompressedSize > MAXIMUM_CHAT_TEXT_BYTES) throw new Error("The WhatsApp chat text exceeds the processing limit");
          chatFileName = entryName;
          chatText = (await readStreamToBuffer(await openEntryStream(zip, entry), MAXIMUM_CHAT_TEXT_BYTES)).toString("utf8");
        } else if (isAudioFile(entryName)) {
          if (entry.uncompressedSize > MAXIMUM_AUDIO_ATTACHMENT_BYTES) throw new Error(`Audio attachment ${entryName} exceeds the processing limit`);
          supportedMediaBytes += entry.uncompressedSize;
          if (supportedMediaBytes > MAXIMUM_SUPPORTED_MEDIA_BYTES) throw new Error("Supported audio exceeds the processing limit");
          if (!audioEntries.has(entryName)) audioEntries.set(entryName, { entry, name: entryName, size: entry.uncompressedSize });
        }
        zip.readEntry();
      } catch (error) {
        fail(error instanceof Error ? error : new Error("Unable to read WhatsApp ZIP"));
      }
    });
    zip.on("end", () => {
      if (settled) return;
      settled = true;
      if (!chatFileName || chatText === undefined) {
        reject(new Error("The ZIP does not contain a WhatsApp text export"));
        return;
      }
      resolve({ chatFileName, chatText, audioEntries });
    });
    zip.readEntry();
  });
}

function openZip(filePath: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error("Unable to open WhatsApp ZIP"));
      else resolve(zip);
    });
  });
}

function openEntryStream(zip: ZipFile, entry: Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) reject(error ?? new Error(`Unable to read ZIP entry ${entry.fileName}`));
      else resolve(stream);
    });
  });
}

function isSafeZipPath(entryName: string): boolean {
  const normalized = path.posix.normalize(entryName.replaceAll("\\", "/"));
  return !path.posix.isAbsolute(normalized) && normalized !== ".." && !normalized.startsWith("../");
}
