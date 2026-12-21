# Azalea Unlimited billing

The iOS reader opens the existing web signup page. The web and iOS clients
both use get_membership_access. Provider redirects alone never grant access.
The published plan is USD 9 per month. Existing grandfathered access takes priority.

## Stripe

The account's payment method settings must enable Cards, Apple Pay, Google Pay
and Link. Hosted Checkout accepts card and link. Stripe presents card wallets
according to device, browser, wallet and country eligibility. When PayPal is
unconfigured the site goes directly to Stripe. Keep the portal enabled for
updating payment details and canceling subscriptions. Register checkout.session.completed
and customer.subscription.created, updated and deleted events at
/api/stripe/webhook. Configure STRIPE_WEBHOOK_SECRET for that endpoint.

## Direct PayPal setup

1. Apply supabase/migrations/20261221000000_paypal_billing.sql in a transaction
   to the target Supabase project. Keep sandbox, test Stripe and live billing
   on separate databases. Check that the new claim_billing_lock RPC is
   accessible only to the service role. The migration preserves Stripe rows.
2. In PayPal Business create a REST app, a digital service product and an
   active plan with one unlimited monthly REGULAR cycle at USD 9.00. Use
   no trial, shipping, setup fee or extra tax. Disable automatic collection
   of accumulated balances. Make a new plan for price changes. Do not
   change the plan on existing customers.
3. Register an HTTPS webhook at the canonical origin plus /api/paypal/webhook.
   Subscribe to PAYMENT.SALE.COMPLETED, PAYMENT.SALE.REFUNDED,
   PAYMENT.SALE.REVERSED, BILLING.SUBSCRIPTION.ACTIVATED,
   BILLING.SUBSCRIPTION.UPDATED, BILLING.SUBSCRIPTION.PAYMENT.FAILED,
   BILLING.SUBSCRIPTION.SUSPENDED, BILLING.SUBSCRIPTION.CANCELLED and
   BILLING.SUBSCRIPTION.EXPIRED. Use a dedicated app for this subscription.
4. Configure the five PAYPAL_ variables from .env.example in the server
   environment. Set NEXT_PUBLIC_SITE_URL to the checkout origin. Use sandbox
   mode with an isolated database outside production. Use live mode only in
   production, after testing. Never put credentials in a public variable.
5. Verify a sandbox buyer can approve, return to the confirmation screen,
   confirm once, see a completed sale and unlock the reader. Test duplicate
   and out-of-order events, cancellation, re-entry, renewal, failure, refund,
   and concurrent Stripe/PayPal tabs. Check the account page and the reader
   after app foregrounding. Check a real eligible browser for each Stripe wallet.
6. Register the production webhook at https://www.azalea-labs.com/api/paypal/webhook,
   configure live variables on Vercel and deploy. Keep the variables available
   while any PayPal subscription can renew. The browser never sees the API secret.

## Recovery

A PayPal approval uses CONTINUE. Only a signed-in confirmation POST can
activate the latest matching subscription, after any open Stripe checkout
has expired. The account page can refresh an uncertain payment and cancel
renewals. The processor remains the source of truth. Retry failed webhook
deliveries in the provider dashboard after an outage. PayPal reconciliation
fetches the latest 33 days of transactions and recognizes USD 9 monthly
payments. Manually reconcile older or exceptional adjustments with the
provider reports. Gross revenue includes the full value of partially
refunded sales. Full reversals are excluded from PayPal sales.

Run npm test and npm run test:membership-db for the application and local
Postgres checks. These tests use fixtures and do not authorize a live charge.
