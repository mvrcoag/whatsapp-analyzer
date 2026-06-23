import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Queue } from "bullmq";
import {
  ConversationModel,
  ImportModel,
  MessageModel,
  MISSING_AUDIO_ATTACHMENT_ERROR,
  createConversationFingerprint,
  createAnalysisRevision,
  createStableHash,
  enqueueConversationAnalysis,
  enqueueTranscription,
  openStreamingWhatsAppZip,
  isUnsupportedMediaMessage,
  type ConversationAnalysisJobData,
  type AnalysisLanguage,
  type ObjectStorage,
  type TranscriptionJobData,
} from "@whatsapp-analyzer/core";

interface ImportConversationDependencies {
  userId: string;
  storage: ObjectStorage;
  transcriptionQueue: Queue<TranscriptionJobData>;
  analysisQueue: Queue<ConversationAnalysisJobData>;
}

export interface ImportOptions {
  dateFrom?: Date;
  dateTo?: Date;
  excludedExternalIds?: string[];
  analysisProvider: "openai" | "anthropic" | "google";
  analysisModel: string;
}

export interface ImportConversationResult {
  conversationId: string;
  importedMessages: number;
  duplicateMessages: number;
  queuedTranscriptions: number;
}

export async function importConversationFromZip(
  fileName: string,
  bytes: Buffer,
  analysisLanguage: AnalysisLanguage,
  dependencies: ImportConversationDependencies,
  options?: ImportOptions,
): Promise<ImportConversationResult> {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "whatsapp-analyzer-import-"));
  const filePath = path.join(temporaryDirectory, fileName);
  try {
    await writeFile(filePath, bytes);
    return await importConversationFromZipFile(fileName, filePath, analysisLanguage, dependencies, options);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function importConversationFromZipFile(
  fileName: string,
  filePath: string,
  analysisLanguage: AnalysisLanguage,
  dependencies: ImportConversationDependencies,
  options: ImportOptions = { analysisProvider: "openai", analysisModel: "gpt-4.1-mini" },
): Promise<ImportConversationResult> {
  const parsed = await openStreamingWhatsAppZip(filePath);
  try {
  const excludedExternalIds = new Set(options.excludedExternalIds ?? []);
  const selectedMessages = parsed.messages.filter((message) =>
    (!options.dateFrom || message.sentAt >= options.dateFrom)
    && (!options.dateTo || message.sentAt <= options.dateTo)
    && !excludedExternalIds.has(message.externalId));
  if (selectedMessages.length === 0) throw new Error("No WhatsApp messages remain after the selected date range and exclusions");
  if (parsed.participants.length === 0) throw new Error("No conversation participants could be identified");
  if (selectedMessages.every(isUnsupportedMediaMessage)) throw new Error("The selected range contains no supported text or audio messages");

  const fingerprint = createConversationFingerprint(parsed.participants);
  const conversation = await ConversationModel.findOneAndUpdate(
    { userId: dependencies.userId, fingerprint },
    {
      $setOnInsert: {
        userId: dependencies.userId,
        title: parsed.participants.join(" & "),
        fingerprint,
        participants: parsed.participants,
        analysisLanguage,
        analysisProvider: options.analysisProvider,
        analysisModel: options.analysisModel,
      },
    },
    { upsert: true, returnDocument: "after" },
  );

  let importedMessages = 0;
  let duplicateMessages = 0;
  let queuedTranscriptions = 0;

  for (const message of selectedMessages) {
    if (isUnsupportedMediaMessage(message)) continue;
    const existing = await MessageModel.findOne({ conversationId: conversation._id, externalId: message.externalId });
    if (existing) {
      duplicateMessages += 1;
      continue;
    }

    const attachment = message.attachmentName ? await parsed.openAudioAttachment(message.attachmentName) : undefined;
    const storageKey = attachment
      ? `${conversation._id.toString()}/${createStableHash([message.externalId, attachment.name])}${path.extname(attachment.name).toLowerCase()}`
      : undefined;

    if (attachment && storageKey) await dependencies.storage.putObjectStream(storageKey, attachment.stream, attachment.size);

    const createdMessage = new MessageModel({
      userId: dependencies.userId,
      conversationId: conversation._id,
      externalId: message.externalId,
      sentAt: message.sentAt,
      kind: message.kind,
      sourceLine: message.sourceLine,
      ...(message.senderName ? { senderName: message.senderName } : {}),
      ...(message.text ? { text: message.text } : {}),
      ...(message.attachmentName ? { attachmentName: message.attachmentName } : {}),
      ...(storageKey ? { storageKey } : {}),
      ...(attachment ? { mediaSize: attachment.size } : {}),
      ...(message.kind === "audio" && attachment ? { transcriptionStatus: "pending" as const } : {}),
      ...(message.kind === "audio" && !attachment ? {
        transcriptionStatus: "failed" as const,
        transcriptionError: MISSING_AUDIO_ATTACHMENT_ERROR,
      } : {}),
    });
    await createdMessage.save();

    importedMessages += 1;
  }

  await refreshConversationStatistics(conversation._id);
  const languageChanged = conversation.analysisLanguage !== analysisLanguage;
  const needsAnalysisRevision = importedMessages > 0 || !conversation.analysisRevision || languageChanged;
  const revision = needsAnalysisRevision ? createAnalysisRevision() : conversation.analysisRevision;
  if (needsAnalysisRevision) {
    await ConversationModel.updateOne({ _id: conversation._id }, {
      $set: {
        analysisStatus: "pending",
        analysisRevision: revision,
        analysisLanguage,
        analysisProvider: options.analysisProvider,
        analysisModel: options.analysisModel,
      },
      $unset: { analysisError: 1 },
    });
  }

  const unqueuedAudioMessages = await MessageModel.find({
    conversationId: conversation._id,
    kind: "audio",
    transcriptionStatus: "pending",
    transcriptionQueuedAt: { $exists: false },
    storageKey: { $exists: true },
  });
  for (const audioMessage of unqueuedAudioMessages) {
    await enqueueTranscription(dependencies.transcriptionQueue, audioMessage._id.toString());
    await MessageModel.updateOne({ _id: audioMessage._id }, { $set: { transcriptionQueuedAt: new Date() } });
    queuedTranscriptions += 1;
  }

  const unfinishedTranscriptions = await MessageModel.countDocuments({
    conversationId: conversation._id,
    transcriptionStatus: { $in: ["pending", "processing"] },
  });
  const totalAudioMessages = await MessageModel.countDocuments({ conversationId: conversation._id, kind: "audio" });
  await ConversationModel.updateOne({ _id: conversation._id }, {
    $set: {
      processingProgress: unfinishedTranscriptions > 0
        ? {
            stage: "transcribing",
            completed: totalAudioMessages - unfinishedTranscriptions,
            total: totalAudioMessages,
            detail: `Transcribed ${totalAudioMessages - unfinishedTranscriptions} of ${totalAudioMessages} voice notes`,
          }
        : { stage: "queued", completed: 0, total: 1, detail: "Waiting for analysis" },
    },
  });
  const currentConversation = await ConversationModel.findById(conversation._id).lean();
  if (unfinishedTranscriptions === 0 && currentConversation?.analysisStatus === "pending" && currentConversation.analysisRevision) {
    await enqueueConversationAnalysis(dependencies.analysisQueue, conversation._id.toString(), currentConversation.analysisRevision);
  }
  await ImportModel.create({
    userId: dependencies.userId,
    conversationId: conversation._id,
    fileName,
    status: "completed",
    importedMessages,
    duplicateMessages,
    queuedTranscriptions,
    analysisLanguage,
  });

  return { conversationId: conversation._id.toString(), importedMessages, duplicateMessages, queuedTranscriptions };
  } finally {
    parsed.close();
  }
}

async function refreshConversationStatistics(conversationId: unknown): Promise<void> {
  const statistics = await MessageModel.aggregate([
    { $match: { conversationId } },
    { $group: { _id: null, messageCount: { $sum: 1 }, firstMessageAt: { $min: "$sentAt" }, lastMessageAt: { $max: "$sentAt" } } },
  ]);
  const current = statistics[0];
  if (!current) return;
  const { _id, ...conversationStatistics } = current;
  await ConversationModel.updateOne({ _id: conversationId }, { $set: conversationStatistics });
}
