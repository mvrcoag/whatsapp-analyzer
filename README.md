# WhatsApp Analyzer

A private, local-first dashboard that imports WhatsApp ZIP exports, transcribes voice notes, and produces evidence-linked relationship insights.

## Requirements

- Docker
- An API key for at least one supported provider: OpenAI, Anthropic, or Google Gemini
- An OpenAI API key when importing voice notes, because transcription currently uses OpenAI

## Run locally

```bash
cp .env.example .env
docker compose up --build
```

Open `http://localhost:5173` and import a WhatsApp ZIP created with **Export chat → Attach media**.

Create an account, open **AI providers**, and save the keys you want to use. Provider keys are user-scoped and encrypted at rest. Choose the analysis provider and model while reviewing each import.

Vite proxies `/api` to the API container during local development. Better Auth session cookies protect API, media, and PDF requests.

## Privacy note

WhatsApp exports can contain sensitive personal data from every participant in a conversation. Only process conversations when you have the right to do so. Text, transcripts, and selected audio may be sent to the AI providers you configure for transcription and analysis, subject to those providers' data-retention policies.

## Architecture

- `apps/api`: Hono HTTP API, ZIP ingestion, persistence, media delivery
- `apps/web`: React, TanStack Query, Axios, shadcn UI primitives
- `apps/worker`: BullMQ transcription and analysis workers
- `packages/core`: domain types, constants, configuration, MongoDB models, queues, storage, parser

MongoDB keeps one source document per message. Audio transcripts are part of their source message. Generated insights live in versioned analysis documents so a conversation can be reprocessed without mutating source history. User corrections are separate documents so they remain explicit and auditable.

Each analysis batch also persists atomic observations in `insightcandidates` before synthesis. The dashboard exposes these candidates for exploration, while the main insight view selects a balanced, deduplicated set across categories. Conversation progress is stored on the conversation document and updated during transcription and every analysis batch.

Deleting a conversation removes its messages, retained audio, transcripts, analyses, candidates, corrections, import history, and queued jobs.

Audio is retained under `storage/uploads` through an `ObjectStorage` interface. An S3 implementation can replace local storage without changing ingestion or workers.

ZIP uploads are sent in resumable 8 MB requests, assembled in `storage/imports`, and can be up to 10 GB. This avoids mobile-browser failures caused by one very large HTTP request. Preview and ingestion reuse the same staged upload. The ZIP is scanned lazily: chat text and supported audio are processed, while images, videos, documents, and other media are skipped without extraction. Completed and cancelled imports are removed immediately; abandoned staged files expire after 24 hours.

Completed previews are persisted as user-scoped pending imports. Closing or reloading the browser does not discard them. The review dialog supports an inclusive date range and recalculates message, audio, and cost metrics before import.

## Cost tracking

The dashboard shows cumulative estimated spend per conversation, split between transcription and analysis. Each transcript stores its audio duration, per-minute rate, and estimate. Each analysis stores input, cached-input, and output tokens together with the pricing rates used for that run.

The selected analysis model's pricing snapshot is stored with each run. Transcription defaults reflect `gpt-4o-mini-transcribe`. Estimates are operational guidance, not billing records; the provider usage dashboard remains authoritative.

## Verification

```bash
docker compose exec web pnpm check
docker compose exec web pnpm test:integration
```

Provider calls are tested behind interfaces and fakes; testing a live OpenAI call requires a configured API key and incurs provider usage.

## License

WhatsApp Analyzer is licensed under the GNU Affero General Public License v3.0. See [LICENSE](./LICENSE).
