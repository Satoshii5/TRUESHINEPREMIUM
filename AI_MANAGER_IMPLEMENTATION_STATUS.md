# TrueShine AI Manager — implementation status

Updated: 2026-12-10
Branch: `feature/true-shine-ai-manager-plan`

## Implemented in this branch

- Added persistent D1 conversation storage for website and Telegram messages.
- Added a shared `runAiManager` service that loads recent dialogue from D1, calls the existing OpenAI Responses API integration, and stores the assistant reply.
- Website chat now creates a per-session conversation ID and stable browser visitor ID, so server-side context is retained across messages in that session.
- Telegram private text messages (other than existing commands/contact-sharing flows) are routed to the shared AI manager and answered in the originating private chat.
- Added an Instagram webhook adapter with Meta challenge verification, HMAC SHA-256 request-signature validation, incoming-message processing, duplicate-message suppression and official Graph API send support. It requires account-specific Meta configuration and has not been connected to a live account.
- Telegram webhook update IDs are stored as provider message IDs to suppress duplicate deliveries.
- Added an additive D1 migration at `migrations/2026-12-10_ai_manager.sql` for conversations, messages and draft order requests.
- Added initial order-intent capture. Details in an open request are accumulated; requests remain `awaiting_details` and are not represented as confirmed orders.
- Removed hardcoded numeric prices from the Worker AI system prompt and website chat's offline fallback because the current Worker prompt and website FAQ contain conflicting prices.

## Verification performed

- The D1 migration was executed twice against an in-memory SQLite database. It completed both times without errors, confirming the DDL is idempotent on SQLite.
- Repository source was inspected for the existing Worker, website chat and D1 binding.
- No live Cloudflare deployment, production D1 migration, Telegram webhook change or Instagram connection was performed.

## Important gaps before enabling production autonomous sales

1. **Authoritative price catalogue:** the Worker prompt and website FAQ previously contained conflicting values. Build and approve one structured catalogue before allowing price quotations.
2. **Order completion and human approval:** this branch only captures draft order intent. The administrator approval card, authenticated approve/reject actions, final-price/schedule confirmation and customer notification still need implementation.
3. **Instagram live connection:** the adapter is implemented in this branch, but Meta professional account/app credentials, webhook subscriptions, messaging permissions, app review/business verification (if required) and live delivery tests remain outstanding.
4. **CRM inbox:** pending conversations and order requests need a CRM interface and audit trail.
5. **Operational safety:** add a kill switch, delivery retry/outbox, stricter webhook deduplication and end-to-end tests.
6. **Production configuration:** verify Cloudflare secrets and bindings without exposing secret values.

## Safe rollout recommendation

Keep this pull request in draft until the remaining approval flow, price source, Instagram adapter and end-to-end tests are complete. Do not merge or deploy this branch as a full autonomous production manager yet. The code changes here are an implementation foundation only.


## Update — 2026-12-19: authenticated CRM inbox foundation

- Added authenticated read-only endpoints under `/crm/ai/*` for overview, conversation search, conversation details/messages and order-request listing. They are inside the existing `CRM_ADMIN_TOKEN` guard; no new public admin route was introduced.
- Added `crm-ai.html`, a separate responsive AI Inbox view using the existing CRM token stored in the same session key as the current CRM. It is read-only and does not send customer messages or change order states.
- Added `tests/validate_ai_manager.py` and `.github/workflows/ai-manager-checks.yml` to check Worker JavaScript syntax, dashboard inline JavaScript syntax, additive migration idempotency and default-OFF safety flags.
- Changes are on `feature/true-shine-ai-manager-plan` and included in draft PR #4. They are not merged or deployed.
- The migration has not been applied to the production D1 database. The new inbox endpoints depend on the existing AI conversation tables created by the AI service; a production rollout still requires staging validation and controlled deployment.
- Still outstanding: write-side handoff/reply/decision endpoints, durable outbox integration and retry worker, end-to-end tests with D1 and channel mocks, authoritative price catalogue, and Meta account connection.

- Added `AI_DIRECTOR_OPERATING_SYSTEM.md` with role definitions, autonomy boundaries, data-quality rules, privacy requirements and the daily owner-report format. Historical business figures are explicitly marked as unverified.
- Added a link from the existing CRM toolbar to the separate AI Inbox.
- GitHub Actions validation completed successfully on the latest workflow commit: Worker JavaScript syntax, both CRM page scripts, migration idempotency, preservation of a legacy data sentinel, and default-OFF automation flags all passed. This is repository-level validation, not a live Cloudflare/D1 end-to-end test.

- Added authenticated, audited CRM actions: human handoff, human replies to Telegram/Instagram conversations, and approve/reject/request-more-details decisions for order requests. Approval requires an explicitly entered final price in BYN and service description; it does not send a booking confirmation to the customer.
- Updated the AI runtime so conversations already handed to a human no longer receive AI-generated replies. New customer messages remain recorded for the human operator.
- Extended the AI Inbox with handoff/reply controls and order decision forms. Website-chat outbound replies are intentionally not enabled until a reliable browser polling/notification path is implemented.
- Important rollout dependency: the operations migration must be applied to the target D1 database before the audited write actions can run. No production migration or deployment has been performed.

## Five-role workspace update — 2026-12-19

- AI Director: authenticated 30-day snapshot endpoint and CRM dashboard; reads orders and lead pipeline.
- AI Sales: shared inbox, order-intent drafts, human handoff and human replies. Automatic customer replies are now controlled by the D1 setting and default OFF (also OFF when the settings migration is absent).
- AI Marketing: authenticated campaign draft endpoint and CRM form; drafts require owner review and are never published automatically.
- AI Analyst: paid/booked revenue reporting and an owner-entered expense ledger. The dashboard calculates paid revenue less entered expenses only; this is an operating remainder, not statutory net profit. The expense ledger requires the additive migration.
- AI Developer: feature-branch code changes, regression checks and PR workflow.

Release blockers remain: latest CI completion, D1 migration and staging verification, production deployment, end-to-end tests, website outbound CRM reply path, durable outbox/retry worker, Meta app/Instagram authorization, and owner-approved source-of-truth pricing/cost data. No production changes have been made.
