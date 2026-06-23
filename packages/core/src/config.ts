import { z } from "zod";
import { existsSync } from "node:fs";

const environmentSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
  MONGODB_URI: z.string().default("mongodb://localhost:27017/whatsapp-analyzer"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  OPENAI_TRANSCRIPTION_COST_PER_MINUTE_USD: z.coerce.number().nonnegative().default(0.003),
  OPENAI_ANALYSIS_INPUT_COST_PER_MILLION_TOKENS_USD: z.coerce.number().nonnegative().default(0.40),
  OPENAI_ANALYSIS_CACHED_INPUT_COST_PER_MILLION_TOKENS_USD: z.coerce.number().nonnegative().default(0.10),
  OPENAI_ANALYSIS_OUTPUT_COST_PER_MILLION_TOKENS_USD: z.coerce.number().nonnegative().default(1.60),
  STORAGE_DIRECTORY: z.string().default("./storage/uploads"),
  IMPORT_STAGING_DIRECTORY: z.string().default("./storage/imports"),
  API_URL: z.string().url().default("http://localhost:3000"),
  BETTER_AUTH_SECRET: z.string().min(32),
  PROVIDER_KEY_ENCRYPTION_SECRET: z.string().min(32),
});

export type Environment = z.infer<typeof environmentSchema>;

export function readEnvironment(values: NodeJS.ProcessEnv = process.env): Environment {
  if (values === process.env && existsSync(".env")) process.loadEnvFile(".env");
  return environmentSchema.parse(values);
}
