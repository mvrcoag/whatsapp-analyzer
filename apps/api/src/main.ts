import { serve } from "@hono/node-server";
import {
  LocalObjectStorage,
  connectToDatabase,
  createConversationAnalysisQueue,
  createQueueConnection,
  createTranscriptionQueue,
  readEnvironment,
} from "@whatsapp-analyzer/core";
import { createApp } from "./app.js";
import { LocalUploadStaging } from "./upload-staging.js";
import { createAuthentication } from "./better-auth.js";

const environment = readEnvironment();
await connectToDatabase(environment.MONGODB_URI);
const authentication = await createAuthentication(environment.MONGODB_URI, environment.API_URL, environment.WEB_ORIGIN, environment.BETTER_AUTH_SECRET);
const connection = createQueueConnection(environment.REDIS_URL);
const app = createApp({
  auth: authentication.auth,
  webOrigin: environment.WEB_ORIGIN,
  storage: new LocalObjectStorage(environment.STORAGE_DIRECTORY),
  uploadStaging: new LocalUploadStaging(environment.IMPORT_STAGING_DIRECTORY),
  transcriptionQueue: createTranscriptionQueue(connection),
  analysisQueue: createConversationAnalysisQueue(connection),
  importPreviewPricing: {
    transcriptionCostPerMinuteUsd: environment.OPENAI_TRANSCRIPTION_COST_PER_MINUTE_USD,
    analysis: {
      inputPerMillionTokensUsd: environment.OPENAI_ANALYSIS_INPUT_COST_PER_MILLION_TOKENS_USD,
      cachedInputPerMillionTokensUsd: environment.OPENAI_ANALYSIS_CACHED_INPUT_COST_PER_MILLION_TOKENS_USD,
      outputPerMillionTokensUsd: environment.OPENAI_ANALYSIS_OUTPUT_COST_PER_MILLION_TOKENS_USD,
    },
  },
  providerKeyEncryptionSecret: environment.PROVIDER_KEY_ENCRYPTION_SECRET,
});

serve({ fetch: app.fetch, port: environment.PORT }, ({ port }) => {
  console.log(`API listening on http://localhost:${port}`);
});
