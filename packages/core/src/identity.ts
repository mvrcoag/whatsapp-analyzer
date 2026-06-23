import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";

export function createStableHash(parts: Array<string | number | null>): string {
  return createHash("sha256").update(parts.join("\u001f")).digest("hex");
}

export function createConversationFingerprint(participants: string[]): string {
  return createStableHash(participants.map(normalizeIdentity).sort());
}

export function normalizeIdentity(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

export function createAnalysisRevision(): string {
  return randomUUID();
}
