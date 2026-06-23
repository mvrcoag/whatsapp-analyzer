export const PRODUCT_NAME = "WhatsApp Analyzer";
export const PRODUCT_SLUG = "whatsapp-analyzer";

export const QUEUE_NAMES = {
  transcription: "transcription",
  conversationAnalysis: "conversation-analysis",
} as const;

export const JOB_NAMES = {
  transcribeAudio: "transcribe-audio",
  analyzeConversation: "analyze-conversation",
} as const;

export const ANALYSIS_SCHEMA_VERSION = 1;
export const DEFAULT_ANALYSIS_BATCH_SIZE = 150;
export const DEFAULT_ANALYSIS_BATCH_MAX_CHARACTERS = 60_000;
export const DEFAULT_ANALYSIS_SYNTHESIS_GROUP_SIZE = 10;
export const MAXIMUM_CURATED_INSIGHTS_PER_CATEGORY = 10;
export const ESTIMATED_CHARACTERS_PER_TOKEN = 4;
export const ESTIMATED_SPEECH_TOKENS_PER_MINUTE = 180;
export const ESTIMATED_ANALYSIS_OUTPUT_TOKENS_PER_CALL = 600;
export const ESTIMATED_SYSTEM_PROMPT_TOKENS_PER_CALL = 250;
export const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024;
export const DEFAULT_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
export const MAXIMUM_UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;
export const MAXIMUM_CHAT_TEXT_BYTES = 100 * 1024 * 1024;
export const MAXIMUM_AUDIO_ATTACHMENT_BYTES = 250 * 1024 * 1024;
export const MAXIMUM_SUPPORTED_MEDIA_BYTES = 20 * 1024 * 1024 * 1024;
export const MAXIMUM_ZIP_ENTRIES = 1_000_000;
export const DEFAULT_MESSAGE_PAGE_SIZE = 100;
export const MAXIMUM_MESSAGE_PAGE_SIZE = 200;
export const IMPORT_COST_REVIEW_ITEM_LIMIT = 100;
export const IMPORT_COST_REVIEW_EXCERPT_CHARACTERS = 240;
export const MAXIMUM_IMPORT_EXCLUSIONS = 10_000;
export const MISSING_AUDIO_ATTACHMENT_ERROR = "The exported audio attachment is missing from the ZIP";
export const OPENAI_TRANSCRIPTION_MODEL = "gpt-4o-mini-transcribe";
export const OPENAI_ANALYSIS_MODEL = "gpt-5.4-mini";

export const AI_PROVIDERS = ["openai", "anthropic", "google"] as const;
export const ANALYSIS_MODELS = {
  openai: ["gpt-5.5", "gpt-5.4-mini", "gpt-5.4-nano"],
  anthropic: ["claude-opus-4-7", "claude-sonnet-4-6", "claude-haiku-4-5"],
  google: ["gemini-3.1-pro-preview", "gemini-3.5-flash", "gemini-3.1-flash-lite"],
} as const;
export const ANALYSIS_MODEL_OPTIONS = [
  { provider: "openai", model: "gpt-5.5", label: "GPT-5.5", input: 5, cached: 0.5, output: 30 },
  { provider: "openai", model: "gpt-5.4-mini", label: "GPT-5.4 mini", input: 0.75, cached: 0.075, output: 4.5 },
  { provider: "openai", model: "gpt-5.4-nano", label: "GPT-5.4 nano", input: 0.2, cached: 0.02, output: 1.25 },
  { provider: "anthropic", model: "claude-opus-4-7", label: "Claude Opus 4.7", input: 5, cached: 0.5, output: 25 },
  { provider: "anthropic", model: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", input: 3, cached: 0.3, output: 15 },
  { provider: "anthropic", model: "claude-haiku-4-5", label: "Claude Haiku 4.5", input: 1, cached: 0.1, output: 5 },
  { provider: "google", model: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro Preview", input: 2, cached: 0.2, output: 12 },
  { provider: "google", model: "gemini-3.5-flash", label: "Gemini 3.5 Flash", input: 1.5, cached: 0.15, output: 9 },
  { provider: "google", model: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite", input: 0.25, cached: 0.01, output: 0.4 },
] as const;
export const MODEL_PRICING_UPDATED_AT = "2026-06-21";

export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  ".aac",
  ".m4a",
  ".mp3",
  ".ogg",
  ".opus",
  ".wav",
]);

export const ANALYSIS_CATEGORIES = [
  "relationship-overview",
  "important-facts",
  "topics-and-interests",
  "commitments-and-plans",
  "communication-patterns",
  "relationship-evolution",
] as const;

export const PROCESSING_STAGES = ["queued", "transcribing", "analyzing", "completed", "failed", "cancelled"] as const;

export const ANALYSIS_LANGUAGES = ["en", "es"] as const;
export const DEFAULT_ANALYSIS_LANGUAGE = "en";
