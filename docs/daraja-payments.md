# Daraja (Safaricom M-Pesa) payments

The billing page offers MTN Mobile Money, Safaricom M-Pesa, and Polar as
separate payment choices. The initial selection is suggested from the
organization's `publicMetadata.country` (`UG` → MTN, `KE` → M-Pesa, otherwise
Polar), but the organization may choose either mobile-money rail. The choice is
saved as `publicMetadata.billingProvider`, and server-side billing, subscription
checks, and existing metered credits use that selected rail. Generation wallet
currency is independently selected as UGX or KES; it does not switch, combine,
or convert payment balances.

## Environment

Configure these server-only variables in the deployment environment:

| Variable | Purpose |
| --- | --- |
| `MPESA_ENABLED` | `false` by default; enable only with a live Kenyan shortcode |
| `DARAJA_CONSUMER_KEY` | Daraja app consumer key |
| `DARAJA_CONSUMER_SECRET` | Daraja app consumer secret |
| `DARAJA_SHORTCODE` | Paybill/Till shortcode enabled for STK Push |
| `DARAJA_PASSKEY` | STK Push passkey issued for the shortcode |
| `DARAJA_CALLBACK_URL` | Public HTTPS URL ending in `/api/callbacks/<DARAJA_CALLBACK_TOKEN>` |
| `DARAJA_CALLBACK_TOKEN` | Random callback path token, at least 32 characters |
| `DARAJA_ENVIRONMENT` | `sandbox` or `production` |
| `KES_PER_USD` | USD/KES mid-market rate plus pricing buffer; default `136.5` |
| `CRON_SECRET` | At least 32 characters; authorizes the scheduled stale-attempt reconcile job |

Use the `DARAJA_*` names for new configuration. For backwards compatibility,
the Daraja client and env checker also accept `MPESA_CONSUMER_KEY`,
`MPESA_CONSUMER_SECRET`, `MPESA_BUSINESS_SHORTCODE`, `MPESA_PASSKEY`, and
`MPESA_ENVIRONMENT` as aliases when the corresponding `DARAJA_*` value is
unset. `DARAJA_CALLBACK_URL` and `DARAJA_CALLBACK_TOKEN` are still required for
the tokenized wallet callback; the legacy `MPESA_CALLBACK_URL` does not replace
them. `MPESA_ENABLED` is a separate feature flag and defaults to `false`.

Use the sandbox credentials and a publicly reachable callback URL for testing.
Production credentials, shortcode, passkey, and callback configuration must be
the production values issued for the business. Never expose these values to the
browser.

## Wallet and payment behavior

UGX and KES are separate wallets. No exchange conversion is used for wallet
balances, generation reservations, or refunds. Studio quotes the USD generation
cost at submit time, applies the existing song/image/clip multipliers and the
provider fee, converts KES pricing using `KES_PER_USD`, and rounds KES upward to
the next 10 shillings. The initial default of `136.5` uses the Nov 19, 2026
USD/KES reference rate of `129.972516` plus a 5% buffer; update it operationally
as the rate moves. The reference feed was
[ExchangeRate-API](https://www.exchangerate-api.com/docs/free).

Generation records store the reserved whole amount and currency. Usage records
store the matching charged amount and currency, and failed-generation refunds
return the exact reservation to the same wallet. The MTN wallet remains UGX;
Daraja STK top-ups credit the standalone KES wallet.

The tokenized `/api/callbacks/<token>` endpoint treats Daraja callbacks only as
triggers: it queries the STK request and applies a status-guarded, transactional
settlement. Browser polling is scoped to the signed-in organization. Stale
pending attempts can be reconciled with `POST /api/jobs/reconcile-wallet-topups`
using `Authorization: Bearer <CRON_SECRET>`. Vercel schedules this every five
minutes; `WALLET_RECONCILE_SECRET` is also accepted for a non-Vercel scheduler.

## Manual portal payments and bulk payouts

The Daraja integration in this application is for customer-initiated STK Push
collections. It does not create Safaricom Business Portal B2C payouts, export
payment batches, upload files to the portal, or import portal result reports.
The STK callback and status polling do not reconcile payments entered manually
in the portal.

Do not treat a CSV or spreadsheet from this application as a Safaricom bulk
payment upload file. Safaricom's published portal guides describe different
workflows: the older Org portal uses XML generated from its Excel template,
while the newer Business Portal accepts a downloaded and completed Excel
template. The guides do not establish a universal CSV upload format, exact
column headers, or header-row requirements. Any future portal export must be
based on the actual template downloaded from the organization's logged-in
portal; until then, no upload-compatible export is supported.

Portal result-report reconciliation is also not implemented. It must remain a
separate workflow from the automated STK Push payment confirmation above.

Production rollout order:

1. Back up the database and review the generated migration SQL.
2. Apply `prisma/migrations/20261119150000_add_currency_wallets/migration.sql`
   to production.
3. Deploy the application with `MPESA_ENABLED=false`; existing M-Pesa plan
   billing remains gated until the new feature is configured.
4. Configure and verify the callback URL and secret, then enable M-Pesa only
   after a live shortcode is provisioned.

Do not run sandbox or live payment checks without explicit approval.

## Sandbox verification checklist (approval required)

Use the signed-in wallet top-up page and sandbox shortcode only after approval.
For each created attempt, confirm amount/currency/provider and `phoneLast4`
without exposing a full phone number:

1. Complete a successful STK request, then verify one KES credit and one
   `topup` ledger row.
2. Cancel an STK request and confirm `cancelled`, no credit, and no ledger row.
3. Enter a wrong PIN and confirm `wrong_pin` with no balance change.
4. POST a forged callback body to the tokenized callback URL; confirm that the
   callback only triggers a Daraja STK query and cannot credit a wallet.
5. Replay a successful callback and confirm the status-guarded claim prevents
   a second credit or ledger row.
6. Submit a generation that fails after reservation; confirm the exact KES
   reservation is refunded to KES and the refund ledger is in KES.
7. With only KES funds, submit a UGX quote and confirm the request returns 402
   without debiting either wallet.

Before deploying, also regression-test the existing Studio MTN top-up flow.
Sandbox runs and all real payments remain untested until approved.
