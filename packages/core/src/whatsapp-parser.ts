import path from "node:path";
import AdmZip from "adm-zip";
import { DEFAULT_MAX_UPLOAD_BYTES, SUPPORTED_AUDIO_EXTENSIONS } from "./constants.js";
import type { ParsedMessage, ParsedWhatsAppExport } from "./domain.js";
import { createStableHash } from "./identity.js";

const INVISIBLE_DIRECTION_MARKS = /[\u200e\u200f\u202a-\u202e]/g;
const IOS_MESSAGE_START = /^\[(\d{1,2}\/\d{1,2}\/\d{2,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)\]\s+(.*)$/i;
const ANDROID_MESSAGE_START = /^(\d{1,2}\/\d{1,2}\/\d{2,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)\s+-\s+(.*)$/i;
const ATTACHED_IOS = /^<attached:\s*(.+)>$/i;
const ATTACHED_ANDROID = /^(.+?)\s+\(file attached\)$/i;

interface RawMessage {
  date: string;
  time: string;
  content: string;
  sourceLine: number;
}

type DateOrder = "month-first" | "day-first";

export function parseWhatsAppZip(bytes: Buffer): ParsedWhatsAppExport {
  const zip = new AdmZip(bytes);
  const safeEntries = zip.getEntries().filter((entry) => !entry.isDirectory && isSafeZipPath(entry.entryName));
  const chatEntry = safeEntries.find((entry) => path.extname(entry.entryName).toLowerCase() === ".txt");

  if (!chatEntry) {
    throw new Error("The ZIP does not contain a WhatsApp text export");
  }
  const uncompressedBytes = safeEntries.reduce((total, entry) => total + entry.header.size, 0);
  if (uncompressedBytes > DEFAULT_MAX_UPLOAD_BYTES) throw new Error("The uncompressed WhatsApp export exceeds the upload limit");

  const attachmentEntries = safeEntries.filter((entry) => entry !== chatEntry && isAudioFile(path.basename(entry.entryName)));
  const attachments = new Map(
    attachmentEntries.map((entry) => {
      const name = path.basename(entry.entryName);
      return [name, { name, bytes: entry.getData() }];
    }),
  );
  const messages = parseWhatsAppText(chatEntry.getData().toString("utf8"));
  const participants = [...new Set(messages.flatMap((message) => message.senderName ? [message.senderName] : []))];

  return { chatFileName: path.basename(chatEntry.entryName), messages, attachments, participants };
}

export function parseWhatsAppText(text: string): ParsedMessage[] {
  const rawMessages = collectRawMessages(text);
  const dateOrder = inferDateOrder(rawMessages);
  return rawMessages
    .map((message) => parseRawMessage(message, dateOrder))
    .filter((message): message is ParsedMessage => message !== null);
}

function collectRawMessages(text: string): RawMessage[] {
  const messages: RawMessage[] = [];

  for (const [index, originalLine] of text.replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
    const line = originalLine.replace(INVISIBLE_DIRECTION_MARKS, "");
    const start = line.match(IOS_MESSAGE_START) ?? line.match(ANDROID_MESSAGE_START);

    if (start?.[1] && start[2] && start[3]) {
      messages.push({ date: start[1], time: start[2], content: start[3], sourceLine: index + 1 });
      continue;
    }

    const currentMessage = messages.at(-1);
    if (currentMessage) currentMessage.content += `\n${originalLine}`;
  }

  return messages;
}

function parseRawMessage(raw: RawMessage, dateOrder: DateOrder): ParsedMessage | null {
  const sentAt = parseWhatsAppDate(raw.date, raw.time, dateOrder);
  if (!sentAt) return null;

  const senderBoundary = raw.content.indexOf(": ");
  const senderName = senderBoundary >= 0 ? raw.content.slice(0, senderBoundary).trim() : null;
  const content = senderBoundary >= 0 ? raw.content.slice(senderBoundary + 2).trim() : raw.content.trim();
  const attachmentName = findAttachmentName(content);
  const kind = attachmentName && isAudioFile(attachmentName) ? "audio" : senderName ? "text" : "system";
  const textValue = attachmentName ? null : content || null;
  const externalId = createStableHash([sentAt.toISOString(), senderName, kind, textValue, attachmentName]);

  return {
    externalId,
    sentAt,
    senderName,
    kind,
    text: textValue,
    attachmentName,
    sourceLine: raw.sourceLine,
  };
}

function parseWhatsAppDate(dateValue: string, timeValue: string, dateOrder: DateOrder): Date | null {
  const [first, second, rawYear] = dateValue.split("/").map(Number);
  if (!first || !second || !rawYear) return null;
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  const month = dateOrder === "day-first" ? second : first;
  const day = dateOrder === "day-first" ? first : second;
  const time = timeValue.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!time?.[1] || !time[2]) return null;
  let hour = Number(time[1]);
  const minute = Number(time[2]);
  const seconds = Number(time[3] ?? 0);
  const meridiem = time[4]?.toUpperCase();
  if (meridiem ? hour < 1 || hour > 12 : hour > 23) return null;
  if (minute > 59 || seconds > 59) return null;
  if (meridiem === "PM" && hour !== 12) hour += 12;
  if (meridiem === "AM" && hour === 12) hour = 0;
  const value = new Date(year, month - 1, day, hour, minute, seconds);
  const representsRequestedDate = value.getFullYear() === year && value.getMonth() === month - 1 && value.getDate() === day;
  return Number.isNaN(value.getTime()) || !representsRequestedDate ? null : value;
}

function inferDateOrder(messages: RawMessage[]): DateOrder {
  for (const message of messages) {
    const [first, second] = message.date.split("/").map(Number);
    if (first && first > 12) return "day-first";
    if (second && second > 12) return "month-first";
  }
  return "month-first";
}

function findAttachmentName(content: string): string | null {
  return content.match(ATTACHED_IOS)?.[1]?.trim() ?? content.match(ATTACHED_ANDROID)?.[1]?.trim() ?? null;
}

export function isAudioFile(fileName: string): boolean {
  return SUPPORTED_AUDIO_EXTENSIONS.has(path.extname(fileName).toLowerCase());
}

export function isUnsupportedMediaMessage(message: ParsedMessage): boolean {
  return Boolean(message.attachmentName && message.kind !== "audio");
}

function isSafeZipPath(entryName: string): boolean {
  const normalized = path.posix.normalize(entryName.replaceAll("\\", "/"));
  return !path.posix.isAbsolute(normalized) && normalized !== ".." && !normalized.startsWith("../");
}
