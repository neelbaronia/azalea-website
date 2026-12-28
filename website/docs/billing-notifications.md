# Membership notifications

The auth trigger in azalea-backend/scripts/signup-email-notification.sql sends [SIGNUP] on account creation. Membership transitions send [TRIAL] or [PAID]. Creating a customer or reopening Stripe never implies a charge.

The production Vercel schedule calls GET /api/cron/billing-notifications every five minutes. Set CRON_SECRET in production, keep the membership Stripe and Supabase service credentials configured, and apply 20261228000000_billing_notifications.sql with pg_net and vault.resend_api_key configured before enabling the schedule. The Vault secret name is resend_api_key. Use the existing membership webhook for subscription synchronization. The scheduled job reads Stripe events directly, so no additional webhook subscriptions are required.

- New membership checkouts carry azalea_flow=membership_v1. A still-open checkout is eligible for one reminder from one hour after creation until expiry. A reader must opt in on signup or Account. The worker uses the current confirmed address and checks the preference at send time. The email links to /subscribe, requiring normal authentication. No payment link or credentials go in the email.
- An expired checkout triggers [CHECKOUT ABANDONED] internally. An open or canceled browser tab alone never triggers that label. A newer membership checkout supersedes an earlier one.
- Matching invoice.payment_failed and payment_intent.payment_failed events trigger [PAYMENT FAILED] internally. Matching includes the configured membership price and a linked customer. Uninvoiced initial failures also need a matching subscription checkout window, user, currency and amount. Ambiguous or unrelated payments can be skipped. Failures suppress recovery for that customer within the overlapping 48-hour scan.
- Stripe is rechecked ahead of dispatch. SQL enforces profile ownership, active and grandfathered membership exclusions, a deployment cutoff, and at most one reminder per reader within 24 hours. Only service_role can call the mail RPC. Pre-rollout sessions are excluded.

Check scheduler responses, then query aggregate delivery status with the SQL below. Resend acceptance does not confirm inbox delivery. A subsequent scan of an eligible event reconciles the asynchronous HTTP response and can retry transient errors with the same idempotency key. If eligibility changes or the window closes before reconciliation, a request can remain pending. Investigate repeated errors or stale pending rows against Resend before retrying manually. Never copy the pg_net queue headers into logs.

```sql
select kind, state, count(*), max(queued_at)
from public.billing_notification_log group by kind, state;
```

To pause dispatch immediately, move billing_notification_config.enabled_at to infinity. To resume without backfill, set it to now(). Rerunning the migration preserves this value. Run npm test and npm run test:membership-db to test using Stripe fixtures and an in-memory mail queue.
