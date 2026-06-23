# Production cleanup

This checklist tracks local-development shortcuts and production work that must be completed before releasing WhatsApp Analyzer.

## Release blockers

- [x] Move the Better Auth secret out of `apps/api/src/better-auth.ts` and require a strong `BETTER_AUTH_SECRET` environment variable.
- [x] Remove the seeded email and password constants from source code. Replace automatic startup seeding with an explicit, one-time admin bootstrap command.
- [x] Remove wildcard ngrok origins from Better Auth `trustedOrigins`.
- [x] Remove ngrok domains from Vite `allowedHosts` and remove the ngrok service and absolute local config path from `docker-compose.yml`.
- [ ] Do not serve production through the Vite development server or its proxy. Build static web assets and serve them through a production web server or hosting platform.
- [ ] Replace `API_URL`, `WEB_ORIGIN`, and cookie configuration with final production origins. Verify secure cookies, SameSite behavior, sign-in, sign-up, and sign-out over HTTPS.
- [ ] Decide whether public sign-up is allowed. If not, disable it and add invitations or admin-created accounts.
- [ ] Add email verification, password reset, account recovery, and abuse protection before allowing public sign-up.
- [ ] Complete and test user scoping on every database query, mutation, file, queue job, PDF, audio endpoint, pending import, analysis, candidate, and correction. Add cross-user access tests for every resource type.
- [ ] Replace the one-time legacy ownership claim with an explicit migration. Never let the first production request claim unowned records.
- [ ] Move `PROVIDER_KEY_ENCRYPTION_SECRET` to a production secret manager, rotate away from the local default before accepting keys, and document key rotation.

## Secrets and provider keys

- [ ] Store OpenAI, Anthropic, and Gemini keys encrypted at rest using a production key-management service. Never store provider keys in plaintext or return them from the API.
- [ ] Redact secrets from logs, errors, analytics, queue payloads, request inspection, and support exports.
- [ ] Add key validation, replacement, revocation, and last-used metadata without exposing the original value.
- [ ] Define which provider and model are allowed for transcription and analysis, including model deprecation behavior.
- [ ] Add per-user spending limits, request limits, concurrency limits, and cost warnings.
- [ ] Reconcile estimates against provider usage records and clearly distinguish estimated cost from billed cost.
- [ ] Review each provider's data retention and training settings and document what conversation data is transmitted.

## Authentication and application security

- [ ] Add API and authentication rate limiting, especially for sign-in, sign-up, password reset, uploads, analysis, and provider-key validation.
- [ ] Configure a strict Content Security Policy, security headers, trusted proxy behavior, and request-size limits at the public reverse proxy.
- [ ] Verify CSRF protection and cookie behavior against the final deployment topology.
- [ ] Add session management UI, session revocation, password changes, account deletion, and optional MFA.
- [ ] Prevent user enumeration and return consistent authentication errors.
- [ ] Add audit records for sign-ins, imports, deletions, provider-key changes, analysis starts, cancellations, and exports.
- [ ] Run dependency and container vulnerability scans and establish an update process.

## Uploads, storage, and privacy

- [ ] Replace local object storage and staged-import storage with private production object storage through the existing adapter boundary.
- [ ] Use multipart/resumable object-storage uploads rather than routing files up to 10 GB through one application instance.
- [ ] Bind every staged upload to its authenticated owner and use unguessable object keys.
- [ ] Add durable resume metadata, integrity hashes, expiration, cancellation, and cleanup for interrupted uploads.
- [ ] Enforce compressed and uncompressed ZIP limits, entry-count limits, per-file limits, MIME validation, path traversal protection, and decompression-bomb protection.
- [ ] Define retention periods for ZIPs, audio, transcripts, messages, analyses, candidates, corrections, usage data, and audit logs.
- [ ] Add complete account export and deletion workflows, including storage objects and queued jobs.
- [ ] Encrypt databases, backups, object storage, and internal network traffic where supported.
- [ ] Document privacy terms, consent expectations, subprocessors, and the handling of conversations belonging to third parties.

## Jobs and cancellation

- [ ] Make cancellation cooperative inside provider calls where SDKs support abort signals. Current cancellation can only stop at worker checkpoints after an in-flight request returns.
- [ ] Verify cancelled jobs cannot retry, enqueue follow-up work, persist final results, or overwrite a previous completed analysis.
- [ ] Add idempotency keys and ownership data to every BullMQ job.
- [ ] Configure Redis persistence, authentication, TLS, memory limits, eviction policy, queue retention, dead-letter handling, and operational alerts.
- [ ] Define worker concurrency independently for transcription and each LLM provider.
- [ ] Add recovery behavior for workers terminated during transcription, candidate extraction, synthesis, and deletion.

## Database and migrations

- [ ] Create repeatable migrations for `userId` ownership fields, Better Auth collections, compound conversation fingerprints, pending imports, provider configurations, and model selections.
- [ ] Remove obsolete indexes only through a reviewed migration, not application startup.
- [ ] Validate required indexes in deployment checks and test migration rollback or recovery.
- [ ] Add backup, restore, point-in-time recovery, and disaster-recovery procedures for MongoDB and object storage.
- [ ] Define deletion order and referential cleanup for users, conversations, messages, analyses, candidates, corrections, imports, and storage objects.

## Deployment and operations

- [ ] Create production Dockerfiles or deployment manifests for the API, workers, and web application using pinned image versions and non-root users.
- [ ] Remove local absolute paths, development volume mounts, localhost assumptions, and developer credentials from deployment configuration.
- [ ] Add health, readiness, and liveness checks for MongoDB, Redis, object storage, API, and workers.
- [ ] Add structured logs, request IDs, metrics, tracing, queue dashboards, error reporting, and alerts without logging conversation contents.
- [ ] Configure graceful shutdown so active uploads and jobs are not corrupted during deployments.
- [ ] Establish separate development, staging, and production environments with isolated data and secrets.
- [ ] Add a production rollback procedure and verify it before launch.

## Product and quality

- [ ] Add end-to-end tests for sign-up, sign-in, user isolation, large resumable uploads, pending imports, date filtering, provider configuration, model selection, cancellation, reanalysis, deletion, audio access, and PDF export.
- [ ] Add realistic scale tests for 10 GB uploads, large chat histories, candidate pagination, concurrent users, and worker backpressure.
- [ ] Test supported mobile browsers, interrupted uploads, backgrounding, low storage, unstable networks, and expired sessions.
- [ ] Add accessible labels, keyboard behavior, focus management, loading states, actionable errors, and responsive layouts to all new dialogs and settings screens.
- [ ] Define supported languages, providers, models, file formats, size limits, retention, and expected processing times in user-facing documentation.
- [ ] Add terms of service, privacy policy, support contact, incident response process, and a clear warning that users must have permission to process uploaded conversations.
