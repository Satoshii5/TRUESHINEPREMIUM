# TrueShine AI Manager — operations layer

This change adds an additive database foundation for reliable operations. It does not change the live Worker, apply a migration, enable automatic replies, or send messages.

## Included tables
- ai_webhook_events: provider event idempotency and processing state.
- ai_delivery_outbox: durable outbound delivery queue with retry schedule, attempts and idempotency key.
- ai_admin_audit: append-only record of administrator actions and before/after state.
- ai_order_decisions: immutable approval/rejection/request-details decisions with actor, final approved service, amount and schedule.
- ai_manager_settings: persistent feature flags. Both automatic replies and automatic order confirmation default to OFF.

## Required implementation contract
1. Insert the provider event using INSERT OR IGNORE before processing. A duplicate event must not call the model or send a second reply.
2. Persist an outbound message in ai_delivery_outbox before attempting delivery. Use a deterministic idempotency key derived from channel + provider event + response sequence.
3. Claim due outbox rows atomically; increment attempts and move failed deliveries to retry with bounded exponential backoff. Move exhausted rows to dead and expose them to the administrator.
4. Read auto_reply_enabled server-side before any customer-facing automatic send. Missing setting means OFF. The website can still create a draft while sending is disabled.
5. Every order decision must verify the administrator identity on the server, validate the request current state, record an immutable decision and append an audit row in the same D1 batch.
6. Approval requires explicit final price, currency, service scope and confirmed date/time. Only after the decision transaction commits may a customer confirmation be queued.
7. Rejection and request-details actions must be idempotent and must never create a confirmed legacy order implicitly.
8. Do not expose message bodies, phone numbers, access tokens or secrets in logs. CRM endpoints must use the existing server-side CRM authentication.

## CRM inbox API contract to implement
All endpoints below are proposals and must be wired into the existing authenticated /crm/* route guard before the UI is connected.
- GET /crm/ai/overview: counts by channel, status, pending orders, failed deliveries and kill-switch state.
- GET /crm/ai/conversations?status=&channel=&q=&cursor=: paginated conversation list with last-message preview.
- GET /crm/ai/conversations/:id: conversation metadata and paginated messages.
- POST /crm/ai/conversations/:id/assign: assign administrator and set human-handoff state.
- POST /crm/ai/conversations/:id/reply: queue an administrator reply through the correct channel adapter.
- GET /crm/ai/orders?status=: draft and pending-approval requests.
- POST /crm/ai/orders/:id/decision: approved | rejected | needs_details; approval requires approvedService, finalPriceMinor, currency and confirmedDatetime.
- POST /crm/ai/settings/auto-reply: authenticated explicit enable/disable, with audit entry. Default remains disabled.

## Release status
This is a schema and contract foundation only. Before production use: inspect current Worker route/auth code, add endpoint implementations and tests, stage the migration twice, verify indexes and foreign keys, test Telegram and website end-to-end, then connect Meta. No live resources have been changed by this commit.