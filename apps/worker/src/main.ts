import { Worker } from "bullmq";
import {
  JOB_NAMES,
  ANALYSIS_MODEL_OPTIONS,
  LocalObjectStorage,
  ProviderConfigurationModel,
  QUEUE_NAMES,
  connectToDatabase,
  createConversationAnalysisQueue,
  createQueueConnection,
  readEnvironment,
  type ConversationAnalysisJobData,
  type TranscriptionJobData,
  decryptProviderKey,
} from "@whatsapp-analyzer/core";
import { createAnthropicConversationAnalyzer, createGoogleConversationAnalyzer, createOpenAIAudioTranscriber, createOpenAIConversationAnalyzer } from "./providers.js";
import { createProcessors } from "./processors.js";

const environment = readEnvironment();
await connectToDatabase(environment.MONGODB_URI);
const connection = createQueueConnection(environment.REDIS_URL);
const analysisQueue = createConversationAnalysisQueue(connection);
const processors = createProcessors({
  storage: new LocalObjectStorage(environment.STORAGE_DIRECTORY),
  resolveTranscriber: async (userId) => createOpenAIAudioTranscriber(
    await getProviderApiKey(userId, "openai"),
    environment.OPENAI_TRANSCRIPTION_COST_PER_MINUTE_USD,
  ),
  resolveAnalyzer: async (userId, provider, model) => {
    const apiKey = await getProviderApiKey(userId, provider);
    const option = ANALYSIS_MODEL_OPTIONS.find((candidate) => candidate.provider === provider && candidate.model === model);
    if (!option) throw new Error(`Unsupported ${provider} model ${model}`);
    const pricing = {
      inputPerMillionTokensUsd: option.input,
      cachedInputPerMillionTokensUsd: option.cached,
      outputPerMillionTokensUsd: option.output,
    };
    if (provider === "openai") return createOpenAIConversationAnalyzer(apiKey, pricing, model);
    if (provider === "anthropic") return createAnthropicConversationAnalyzer(apiKey, pricing, model);
    return createGoogleConversationAnalyzer(apiKey, pricing, model);
  },
  analysisQueue,
});

async function getProviderApiKey(userId: string, provider: "openai" | "anthropic" | "google"): Promise<string> {
  const configuration = await ProviderConfigurationModel.findOne({ userId, provider }).lean();
  if (!configuration) throw new Error(`No ${provider} API key is configured for this user`);
  return decryptProviderKey(configuration, environment.PROVIDER_KEY_ENCRYPTION_SECRET);
}

const transcriptionWorker = new Worker<TranscriptionJobData>(QUEUE_NAMES.transcription, async (job) => {
  if (job.name !== JOB_NAMES.transcribeAudio) throw new Error(`Unsupported job ${job.name}`);
  const configuredAttempts = job.opts.attempts ?? 1;
  const finalAttempt = job.attemptsMade + 1 >= configuredAttempts;
  await processors.transcribeMessage(job.data.messageId, finalAttempt);
}, { connection, concurrency: 3 });

const analysisWorker = new Worker<ConversationAnalysisJobData>(QUEUE_NAMES.conversationAnalysis, async (job) => {
  if (job.name !== JOB_NAMES.analyzeConversation) throw new Error(`Unsupported job ${job.name}`);
  await processors.analyzeConversation(job.data.conversationId, job.data.revision);
}, { connection, concurrency: 1 });

for (const worker of [transcriptionWorker, analysisWorker]) {
  worker.on("failed", (job, error) => console.error(`Job ${job?.id ?? "unknown"} failed`, error));
}

console.log("Transcription and conversation-analysis workers are running");
