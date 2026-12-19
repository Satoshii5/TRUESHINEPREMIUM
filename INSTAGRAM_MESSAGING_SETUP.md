# Instagram Messaging API setup for TrueShine

This document configures the adapter added to `worker.js`. It does not create Meta credentials or connect an account automatically.

## Prerequisites

- Instagram Professional (Business or Creator) account.
- Meta developer app with Instagram messaging product/API enabled.
- The Instagram account connected to the required Meta business/Page configuration.
- Messaging permissions and app review/business verification where Meta requires them.
- A Cloudflare Worker deployment of this branch.

## Cloudflare configuration

Store credentials as Worker secrets; never commit them to GitHub:

- `META_APP_SECRET` — Meta app secret, used to verify `X-Hub-Signature-256`.
- `META_VERIFY_TOKEN` — a long random verification string chosen by the administrator.
- `META_ACCESS_TOKEN` — access token with the approved Instagram messaging permissions.
- `META_IG_USER_ID` — Instagram professional account ID used by the send API.

Set `META_GRAPH_API_VERSION` as a Worker variable to a currently supported Graph API version, in the form `vN.N`. The Worker deliberately requires this value rather than guessing a version.

## Meta webhook

Callback URL:
`https://<deployed-worker-host>/instagram/webhook`

Verification token:
the exact value stored in `META_VERIFY_TOKEN`.

Subscribe the app to the Instagram messaging event field(s) required by the current Meta product configuration. The adapter currently processes `entry[].messaging[].message.text`, skips echo events, and uses the message ID for duplicate suppression.

The GET verification endpoint checks `hub.mode=subscribe`, the verification token and returns `hub.challenge`. POST deliveries are verified using the HMAC SHA-256 signature in `X-Hub-Signature-256` before messages are processed.

## Production validation

1. Confirm Meta's current product-specific permissions and messaging-window policies.
2. Verify webhook subscription from the Meta developer dashboard.
3. Send a test DM from an allowed test account.
4. Confirm the inbound message and AI response are recorded in D1.
5. Confirm the reply is delivered to the same Instagram user.
6. Test duplicate webhook delivery, invalid signature, unsupported event types, expired/invalid token and API rate limiting.
7. Keep automatic messaging disabled until the order approval/handoff workflow and price catalogue are complete.

## Important

- Do not use unofficial scraping or browser automation for Instagram DMs.
- Do not send unsolicited promotional messages.
- Respect Meta's current messaging policies, permissions and allowed response windows.
- Do not expose access tokens, app secrets, customer messages or personal data in public logs.
