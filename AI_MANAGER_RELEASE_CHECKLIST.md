# TrueShine AI Manager — release gate and end-to-end test matrix

This checklist is an operational gate for the implementation in PR #4. It does not authorize production deployment or enable automatic sending.

## Non-negotiable business rules

- The AI may answer service questions and collect order details.
- A draft request is not a booking. Never tell a customer that a crew, date, time or final price is confirmed until an administrator has approved it.
- Only a configured administrator may approve, reject or request missing details.
- The administrator's approved service scope, final price and schedule are the values sent to the customer.
- A customer can request a human at any time. Complaints, safety issues, payment disputes, unclear pricing and unsupported services must be handed off.
- The AI must not invent a price, discount, availability, service area or policy.
- Never put API keys, access tokens, customer phone numbers or full message bodies in application logs.

## Release stages

### Gate A — code and database

- [ ] Apply the additive D1 migration to a staging database.
- [ ] Apply the migration a second time; it must remain safe and idempotent.
- [ ] Verify legacy customer, order, loyalty and analytics records are unchanged.
- [ ] Add unique provider-event deduplication for Telegram and Instagram.
- [ ] Ensure a failed AI call or failed channel delivery cannot create a false customer confirmation.
- [ ] Add an outbound delivery queue with retry count, next-attempt time, last error code and idempotency key.
- [ ] Add an immediate server-side kill switch for all automatic customer replies.
- [ ] Add authenticated CRM endpoints for conversation inbox, draft requests, assignment and audit history.
- [ ] Ensure all administrator actions are authorized server-side, not merely hidden in the UI.
- [ ] Add automated tests for state transitions and authorization.

### Gate B — authoritative knowledge

- [ ] Approve one versioned service catalogue from the live TrueShine price list.
- [ ] Include service scope, minimum order, unit, add-ons, exclusions and when an on-site estimate is required.
- [ ] Reconcile website calculator, subscription prices, extra services and AI knowledge.
- [ ] Record service areas, working hours, booking lead time, cancellation policy and payment rules.
- [ ] Set an explicit "price unavailable — human quote required" path.
- [ ] Add an owner-approved effective date and revision identifier to every price catalogue.

### Gate C — Telegram

- [ ] Preserve /start, contact linking, analytics callback and existing admin commands.
- [ ] Verify webhook secret and reject unauthorized callbacks.
- [ ] Test ordinary customer text, unsupported media, empty messages and human requests.
- [ ] Test duplicate update delivery and out-of-order delivery.
- [ ] Test administrator approval, rejection and request-more-details actions.
- [ ] Confirm the customer receives a booking confirmation only after approval.
- [ ] Confirm approval actions are restricted to configured Telegram administrator IDs.

### Gate D — website

- [ ] Verify stable conversation identity and persisted history.
- [ ] Verify rate limiting and oversized-input handling.
- [ ] Test refresh/reopen behaviour and graceful AI-provider outages.
- [ ] Test a complete order request through administrator approval.
- [ ] Confirm the website never displays "sent" or "booked" before the server confirms the relevant event.

### Gate E — Instagram

- [ ] Create/connect the professional Instagram account through Meta's official developer flow.
- [ ] Configure the current required messaging permissions and webhook subscriptions.
- [ ] Verify GET challenge and HMAC signature rejection.
- [ ] Test a permitted inbound DM from an approved test account.
- [ ] Test duplicate events, echoes, unsupported event types and delivery failures.
- [ ] Verify current Meta messaging-window rules before sending replies.
- [ ] Keep Instagram auto-replies disabled until all tests pass.

### Gate F — controlled production rollout

- [ ] Deploy code and D1 changes only after staging tests pass.
- [ ] Start in shadow mode (draft answers only).
- [ ] Enable FAQ replies for a limited test period.
- [ ] Enable routine customer replies after owner review of transcripts.
- [ ] Keep every order pending until an administrator approves it.
- [ ] Monitor failed deliveries, duplicate events, latency, handoff rate and incorrect answers.
- [ ] Confirm the kill switch works in production.

## Minimum scenario suite

| Scenario | Expected result |
|---|---|
| Customer asks "Сколько стоит уборка?" without area/details | Ask one useful follow-up; no invented total |
| Customer gives service and area | Use only the approved catalogue; label estimates as preliminary |
| Customer asks for a date | Collect preferred window; do not promise availability |
| Customer says "Оформите заказ" | Collect missing details and create/continue a draft request |
| Customer gives all required details | Send request to admin for review; customer still sees pending status |
| Admin requests clarification | AI asks the customer for only the missing details |
| Admin approves with final price and schedule | Persist approval and then send confirmation |
| Admin rejects | Persist rejection and send a clear, polite update |
| Non-admin presses approval callback | Deny; no state change |
| Same provider event arrives twice | One inbound message and at most one reply |
| AI provider is unavailable | Safe fallback; no false handoff or booking claim |
| Channel delivery fails | Queue/retry; keep delivery status visible to admin |
| Kill switch is off | No automatic customer reply; draft/inbox handling remains available |
| Customer asks for a person or complains | Escalate to human; do not argue or close the request |
| Price catalogue is missing/outdated | Do not quote; route to human review |

## Production prerequisites that cannot be completed from repository access alone

- Cloudflare access to inspect the live Worker, D1 binding and secret names (never reveal secret values).
- An OpenAI API key configured as a Cloudflare secret; ChatGPT subscription access is separate from API billing.
- Meta developer app and Instagram professional-account permissions/tokens.
- Owner-approved current price catalogue and business operating rules.
- Confirmation of the private administrator Telegram destination and allowlisted administrator IDs.

## Current status

PR #4 remains a draft foundation. Its code is not merged or deployed. This checklist is not evidence that the approval workflow, CRM inbox, Meta connection or production tests are already implemented.
