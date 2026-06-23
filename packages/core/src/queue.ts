import { Queue, type ConnectionOptions } from "bullmq";
import { JOB_NAMES, QUEUE_NAMES } from "./constants.js";

export interface TranscriptionJobData {
  messageId: string;
}

export interface ConversationAnalysisJobData {
  conversationId: string;
  revision: string;
}

export function createQueueConnection(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password || undefined,
    tls: url.protocol === "rediss:" ? {} : undefined,
  };
}

export function createTranscriptionQueue(connection: ConnectionOptions): Queue<TranscriptionJobData> {
  return new Queue(QUEUE_NAMES.transcription, { connection });
}

export function createConversationAnalysisQueue(connection: ConnectionOptions): Queue<ConversationAnalysisJobData> {
  return new Queue(QUEUE_NAMES.conversationAnalysis, { connection });
}

export async function enqueueTranscription(
  queue: Queue<TranscriptionJobData>,
  messageId: string,
): Promise<void> {
  await queue.add(JOB_NAMES.transcribeAudio, { messageId }, {
    jobId: `transcription-${messageId}`,
    attempts: 3,
    backoff: { type: "exponential", delay: 2_000 },
    removeOnComplete: 1_000,
  });
}

export async function enqueueConversationAnalysis(
  queue: Queue<ConversationAnalysisJobData>,
  conversationId: string,
  revision: string,
): Promise<void> {
  await queue.add(JOB_NAMES.analyzeConversation, { conversationId, revision }, {
    jobId: `analysis-${conversationId}-${revision}`,
    attempts: 2,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: 100,
  });
}
