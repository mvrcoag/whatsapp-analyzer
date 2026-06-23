import type { Conversation } from "./api.js";

export function createInitials(name: string): string {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

export function formatConversationRange(conversation: Conversation): string {
  if (!conversation.firstMessageAt || !conversation.lastMessageAt) return "No dated messages";
  return `${formatMonth(conversation.firstMessageAt)} – ${formatMonth(conversation.lastMessageAt)}`;
}

function formatMonth(value: string): string {
  return new Date(value).toLocaleDateString("en", { month: "short", year: "numeric", timeZone: "UTC" });
}
