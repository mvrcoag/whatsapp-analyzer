import {
  ANALYSIS_SCHEMA_VERSION,
  AnalysisModel,
  ConversationModel,
  InsightCandidateModel,
  MessageModel,
  OPENAI_ANALYSIS_MODEL,
  OPENAI_TRANSCRIPTION_MODEL,
  DEFAULT_ANALYSIS_LANGUAGE,
  enqueueConversationAnalysis,
  createStableHash,
  type AudioTranscriber,
  type ConversationAnalyzer,
  type ConversationAnalysis,
  type ObjectStorage,
  type GeneratedInsight,
  type ProcessingProgress,
} from "@whatsapp-analyzer/core";
import type { Queue } from "bullmq";
import type { ConversationAnalysisJobData } from "@whatsapp-analyzer/core";

interface ProcessorDependencies {
  storage: ObjectStorage;
  transcriber?: AudioTranscriber;
  analyzer?: ConversationAnalyzer;
  resolveTranscriber?(userId: string): Promise<AudioTranscriber>;
  resolveAnalyzer?(userId: string, provider: "openai" | "anthropic" | "google", model: string): Promise<ConversationAnalyzer>;
  analysisQueue: Queue<ConversationAnalysisJobData>;
}

class AnalysisCancelledError extends Error {}

export function createProcessors(dependencies: ProcessorDependencies) {
  return {
    async transcribeMessage(messageId: string, finalAttempt = true): Promise<void> {
      const message = await MessageModel.findByIdAndUpdate(messageId, {
        $set: { transcriptionStatus: "processing" },
        $unset: { transcriptionError: 1 },
      });
      if (!message?.storageKey || !message.attachmentName) throw new Error(`Audio message ${messageId} has no stored media`);

      try {
        const audio = await dependencies.storage.getObject(message.storageKey);
        const conversation = await ConversationModel.findById(message.conversationId).lean();
        const analysisLanguage = conversation?.analysisLanguage ?? DEFAULT_ANALYSIS_LANGUAGE;
        const transcriber = dependencies.resolveTranscriber
          ? await dependencies.resolveTranscriber(message.userId)
          : requireDependency(dependencies.transcriber, "audio transcriber");
        const transcript = await transcriber.transcribeAudio(audio, message.attachmentName, analysisLanguage);
        await MessageModel.updateOne({ _id: messageId }, {
          $set: {
            transcript: { ...transcript, requestedLanguage: analysisLanguage, model: OPENAI_TRANSCRIPTION_MODEL, transcribedAt: new Date() },
            transcriptionStatus: "completed",
          },
        });
      } catch (error) {
        await MessageModel.updateOne({ _id: messageId }, {
          $set: {
            transcriptionStatus: finalAttempt ? "failed" : "pending",
            transcriptionError: errorMessage(error),
          },
        });
        throw error;
      } finally {
        await refreshTranscriptionProgress(message.conversationId.toString());
        await enqueueAnalysisWhenTranscriptionsFinish(message.conversationId.toString(), dependencies.analysisQueue);
      }
    },

    async analyzeConversation(conversationId: string, revision: string): Promise<void> {
      const currentConversation = await ConversationModel.findOne({
        _id: conversationId,
        analysisRevision: revision,
        analysisStatus: { $in: ["pending", "processing"] },
      }).lean();
      if (!currentConversation) return;
      const unfinishedTranscriptions = await MessageModel.countDocuments({
        conversationId,
        transcriptionStatus: { $in: ["pending", "processing"] },
      });
      if (unfinishedTranscriptions > 0) throw new Error("Conversation still has unfinished transcriptions");

      await ConversationModel.updateOne({ _id: conversationId, analysisRevision: revision }, {
        $set: {
          analysisStatus: "processing",
          processingProgress: { stage: "analyzing", completed: 0, total: 0, detail: "Preparing messages for analysis" },
        },
        $unset: { analysisError: 1 },
      });
      const analysis = await AnalysisModel.create({
        userId: currentConversation.userId,
        conversationId,
        status: "processing",
        model: currentConversation.analysisModel,
        schemaVersion: ANALYSIS_SCHEMA_VERSION,
        revision,
        language: currentConversation.analysisLanguage,
        insights: [],
      });

      try {
        const messages = await MessageModel.find({ conversationId }).sort({ sentAt: 1 }).lean();
        const analyzableMessages = messages.flatMap((message) => {
          const content = message.transcript?.text ?? message.text;
          return content ? [{
            id: message._id.toString(),
            sentAt: message.sentAt.toISOString(),
            senderName: message.senderName ?? null,
            content,
          }] : [];
        });
        if (analyzableMessages.length === 0) throw new Error("Conversation has no analyzable content");
        const messagesById = new Map(messages.map((message) => [message._id.toString(), message]));
        const analyzer = dependencies.resolveAnalyzer
          ? await dependencies.resolveAnalyzer(
              currentConversation.userId,
              currentConversation.analysisProvider,
              currentConversation.analysisModel,
            )
          : requireDependency(dependencies.analyzer, "conversation analyzer");
        const generated = await analyzer.analyzeConversation(
          analyzableMessages,
          currentConversation.analysisLanguage,
          {
            onCandidates: async (batchIndex, candidates) => {
              await requireActiveAnalysis(conversationId, revision);
              await persistInsightCandidates({
                analysisId: analysis._id.toString(),
                userId: currentConversation.userId,
                conversationId,
                revision,
                batchIndex,
                candidates,
                messagesById,
              });
            },
            onProgress: async (progress) => {
              await requireActiveAnalysis(conversationId, revision);
              await updateAnalysisProgress(conversationId, revision, progress);
            },
          },
        );
        await requireActiveAnalysis(conversationId, revision);
        const analysisWithValidEvidence = keepOnlyEvidenceFromMessages(
          generated.analysis,
          new Set(analyzableMessages.map((message) => message.id)),
        );
        await AnalysisModel.updateOne({ _id: analysis._id }, {
          $set: {
            status: "completed",
            overview: analysisWithValidEvidence.overview,
            insights: analysisWithValidEvidence.insights,
            usage: generated.usage,
            messageCount: analyzableMessages.length,
            completedAt: new Date(),
          },
        });
        await ConversationModel.updateOne(
          { _id: conversationId, analysisRevision: revision },
          { $set: {
            analysisStatus: "completed",
            processingProgress: { stage: "completed", completed: 1, total: 1, detail: "Analysis complete" },
          } },
        );
      } catch (error) {
        if (error instanceof AnalysisCancelledError) {
          await AnalysisModel.updateOne({ _id: analysis._id }, { $set: { status: "cancelled", error: error.message } });
          await ConversationModel.updateOne({ _id: conversationId, analysisRevision: revision }, {
            $set: {
              analysisStatus: "cancelled",
              processingProgress: { stage: "cancelled", completed: 0, total: 1, detail: "Analysis cancelled" },
            },
          });
          return;
        }
        const message = errorMessage(error);
        await AnalysisModel.updateOne({ _id: analysis._id }, { $set: { status: "failed", error: message } });
        await ConversationModel.updateOne({ _id: conversationId, analysisRevision: revision }, {
          $set: {
            analysisStatus: "failed",
            analysisError: message,
            processingProgress: { stage: "failed", completed: 0, total: 1, detail: message },
          },
        });
        throw error;
      }
    },
  };
}

function requireDependency<T>(dependency: T | undefined, name: string): T {
  if (!dependency) throw new Error(`Missing ${name}`);
  return dependency;
}

async function requireActiveAnalysis(conversationId: string, revision: string): Promise<void> {
  const active = await ConversationModel.exists({
    _id: conversationId,
    analysisRevision: revision,
    analysisStatus: { $in: ["pending", "processing"] },
  });
  if (!active) throw new AnalysisCancelledError("Analysis cancelled");
}

async function persistInsightCandidates({
  analysisId,
  userId,
  conversationId,
  revision,
  batchIndex,
  candidates,
  messagesById,
}: {
  analysisId: string;
  userId: string;
  conversationId: string;
  revision: string;
  batchIndex: number;
  candidates: GeneratedInsight[];
  messagesById: Map<string, { sentAt: Date }>;
}): Promise<void> {
  for (const candidate of candidates) {
    const evidence = candidate.evidence.filter((item) => messagesById.has(item.messageId));
    if (evidence.length === 0) continue;
    const observedDates = evidence.map((item) => messagesById.get(item.messageId)!.sentAt);
    const canonicalKey = createStableHash([
      candidate.category,
      candidate.subjectName ?? "relationship",
      normalizeCandidateText(candidate.title),
    ]);
    await InsightCandidateModel.findOneAndUpdate(
      { analysisId, canonicalKey },
      {
        $setOnInsert: {
          userId,
          conversationId,
          analysisId,
          revision,
          canonicalKey,
          category: candidate.category,
          ...(candidate.subjectName ? { subjectName: candidate.subjectName } : {}),
          title: candidate.title,
          summary: candidate.summary,
        },
        $max: { confidence: candidate.confidence, lastObservedAt: latestDate(observedDates) },
        $min: { firstObservedAt: earliestDate(observedDates) },
        $inc: { recurrenceCount: 1 },
        $addToSet: { evidence: { $each: evidence }, batchIndexes: batchIndex },
      },
      { upsert: true, returnDocument: "after" },
    );
  }
}

async function updateAnalysisProgress(conversationId: string, revision: string, progress: ProcessingProgress): Promise<void> {
  await ConversationModel.updateOne(
    { _id: conversationId, analysisRevision: revision },
    { $set: { processingProgress: progress } },
  );
}

async function refreshTranscriptionProgress(conversationId: string): Promise<void> {
  const [total, completed] = await Promise.all([
    MessageModel.countDocuments({ conversationId, kind: "audio" }),
    MessageModel.countDocuments({ conversationId, kind: "audio", transcriptionStatus: { $in: ["completed", "failed"] } }),
  ]);
  await ConversationModel.updateOne({ _id: conversationId }, {
    $set: {
      processingProgress: completed < total
        ? { stage: "transcribing", completed, total, detail: `Transcribed ${completed} of ${total} voice notes` }
        : { stage: "queued", completed: total, total, detail: "Waiting for analysis" },
    },
  });
}

function normalizeCandidateText(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
}

function earliestDate(values: Date[]): Date {
  return new Date(Math.min(...values.map((value) => value.getTime())));
}

function latestDate(values: Date[]): Date {
  return new Date(Math.max(...values.map((value) => value.getTime())));
}

export function keepOnlyEvidenceFromMessages(
  analysis: ConversationAnalysis,
  messageIds: Set<string>,
): ConversationAnalysis {
  return {
    ...analysis,
    insights: analysis.insights.flatMap((insight) => {
      const evidence = insight.evidence.filter((item) => messageIds.has(item.messageId));
      return evidence.length > 0 ? [{ ...insight, evidence }] : [];
    }),
  };
}

async function enqueueAnalysisWhenTranscriptionsFinish(
  conversationId: string,
  analysisQueue: Queue<ConversationAnalysisJobData>,
): Promise<void> {
  const unfinished = await MessageModel.countDocuments({
    conversationId,
    transcriptionStatus: { $in: ["pending", "processing"] },
  });
  if (unfinished > 0) return;
  const conversation = await ConversationModel.findById(conversationId).lean();
  if (conversation?.analysisStatus === "pending" && conversation.analysisRevision) {
    await enqueueConversationAnalysis(analysisQueue, conversationId, conversation.analysisRevision);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown processing error";
}
