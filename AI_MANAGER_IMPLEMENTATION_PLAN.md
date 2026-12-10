# TrueShine AI Manager — implementation plan

Status: planning branch; no production code or Cloudflare resources changed.
Target: one AI sales manager for Instagram, Telegram and the TrueShine website.
Operating mode: autonomous first-line support and qualification.
Human approval: every order must be approved by an administrator before it is confirmed to the customer.

## Existing project inventory

- Cloudflare Worker: `trueshine-telegram-leads`, source in `worker.js`.
- D1 binding: `DB` -> `trueshine-crm`, configured in `wrangler.toml`.
- Website: `index.html`; current chat calls the Worker `/chat` endpoint.
- CRM: `crm.html`, with authenticated `/crm/*` routes.
- Telegram webhook: `/telegram/webhook`; currently handles admin analytics callbacks, /start, and customer phone-sharing/linking. It does not yet act as the general customer AI inbox.
- Existing `/lead` route sends leads to Telegram but does not provide a unified persistent conversation/order approval workflow.
- Existing AI prompt contains pricing values that must be reconciled with the current published website price list before autonomous production use.

## Target architecture

1. Channel adapters:
   - Website widget -> existing Worker `/chat` endpoint, upgraded to persist conversations.
   - Telegram Bot API webhook -> `/telegram/webhook`, extended to pass ordinary customer messages to the AI manager while preserving admin analytics and account-linking commands.
   - Instagram Messaging API -> a new verified webhook endpoint and send-message adapter. Use Meta's official APIs only; no password-based scraping or unofficial automation.

2. Shared conversation service:
   - Normalize each incoming message into channel, external user ID, message ID, text, timestamp and consent/metadata.
   - Deduplicate provider webhook deliveries.
   - Load recent conversation history and customer profile from D1.
   - Generate an answer using OpenAI API and a versioned TrueShine knowledge base.
   - Persist inbound and outbound messages, model metadata and delivery state.
   - Keep channel-specific delivery outside the AI prompt logic.

3. Order approval state machine:
   - AI qualifies the request and collects service, area, address/area of Minsk, requested date/time window, contact details and special requirements.
   - AI creates a draft/pending approval request; it must not tell the customer that the order is booked.
   - Administrator receives a private Telegram card with customer summary and Approve / Reject / Request details actions.
   - On approval, record the administrator, approved scope, final price and confirmed schedule; only then send confirmation to the customer.
   - On rejection or request for details, send a clear status update and let the AI continue the conversation.
   - Use idempotency keys and transactional D1 writes so repeated webhooks/callbacks cannot create duplicate orders.

4. CRM:
   - Extend D1 additively; preserve all existing customers, orders, loyalty and analytics records.
   - Proposed tables: `conversations`, `conversation_messages`, `ai_order_requests`, `channel_identities`, `webhook_events`, and `knowledge_base_versions`.
   - Add CRM views for inbox, conversation history, pending approvals, assignment and handoff status.
   - Store only information needed to quote and fulfil cleaning services. Apply retention and access controls.

## Delivery phases

### Phase 0 — readiness and source-of-truth
- Confirm the production Worker URL and inspect current deployed secrets/bindings without exposing their values.
- Reconcile all service names, minimum prices, add-ons, subscription prices and discount rules against the live website and current business-approved price list.
- Create one versioned knowledge base. The AI must quote only values from this source and must mark estimates as preliminary.
- Define service areas, working hours, supported languages, cancellation rules, payment policy and escalation rules.

### Phase 1 — shared AI core and website
- Upgrade `/chat` to accept a stable conversation ID and channel metadata.
- Persist messages and recent context in D1; add rate limiting, input-size limits and safe error handling.
- Add structured intent extraction: FAQ, quote request, booking request, complaint, existing order, human request.
- Website booking request creates a pending approval item, not a confirmed order.
- Test against a curated set of real-world customer questions before enabling automatic replies.

### Phase 2 — Telegram customer channel
- Preserve the existing webhook secret check, admin analytics callback, /start and phone-linking behaviour.
- Route ordinary customer text messages to the shared AI core and reply to the originating private chat.
- Add Telegram admin approval cards with callback authorization restricted to configured admin IDs.
- Verify webhook retries, duplicate update IDs, bot privacy settings and message delivery errors.

### Phase 3 — Instagram
- Create/configure a Meta developer app and connect the Instagram professional account.
- Configure webhook verification and required messaging permissions; complete any Meta app review/business verification required for the account.
- Add signature/verification checks, event deduplication and the Instagram send adapter.
- Respect Meta messaging-window and platform policy restrictions; do not send unsolicited marketing or bypass the official API.
- Test with permitted test accounts before production.

### Phase 4 — order approvals and CRM inbox
- Add pending approvals list and conversation history to `crm.html`.
- Telegram approval actions and CRM actions must use the same server-side state machine.
- Require explicit administrator approval for every order, final price and schedule.
- Log every approval/rejection/change with actor and timestamp.

### Phase 5 — controlled rollout
- First run in shadow mode (AI drafts only), then limited live auto-replies for FAQs, then all supported routine conversations.
- Keep orders pending until approved. Keep human escalation available at all times.
- Monitor answer quality, response latency, handoff rate, duplicate events, failed deliveries and conversion to approved orders.
- Provide a one-switch kill switch to disable automatic sending without disabling the website or CRM.

## Required Cloudflare secrets / variables

Existing secrets should be checked, not copied into GitHub or chat:
- `OPENAI_API_KEY`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `TELEGRAM_WEBHOOK_SECRET`
- `TELEGRAM_ADMIN_IDS`
- `CRM_ADMIN_TOKEN`

New configuration to add only when implementation is ready:
- `META_APP_SECRET` (secret)
- `META_VERIFY_TOKEN` (secret)
- `META_PAGE_ACCESS_TOKEN` / Instagram messaging access token (secret, exact credential depends on the approved Meta setup)
- `AI_AUTO_REPLY_ENABLED` (variable/kill switch)
- `AI_ORDER_APPROVAL_CHAT_ID` (private administrator destination; may reuse the configured admin chat if appropriate)

Never commit API keys, bot tokens, Meta tokens, CRM tokens or customer data.

## Acceptance criteria

- The same customer can continue a conversation across a supported channel without losing context where identity can be safely matched.
- All incoming and outgoing messages are persisted and deduplicated.
- No AI-generated answer can mark an order confirmed, set a final price or promise crew availability.
- Every order requires a human approval event before customer confirmation.
- Administrator actions are authenticated and audited.
- Instagram integration uses official Meta APIs and passes webhook verification.
- Existing site, CRM, analytics, Telegram admin commands and customer records continue to work.
- A kill switch stops automatic replies immediately.
- End-to-end tests pass for each channel, including retries, duplicate messages, provider outages and human handoff.

## Current blockers before live deployment

1. Access to the Cloudflare Worker and D1 dashboard is needed to verify deployed state and configure secrets/bindings.
2. OpenAI API key must be available as a Cloudflare secret; a ChatGPT subscription does not provide API credits.
3. Instagram professional account, Meta developer app and messaging permissions are needed.
4. Administrator Telegram destination and allowed Telegram user IDs must be confirmed.
5. The authoritative current TrueShine price list must be approved before live quoting.
