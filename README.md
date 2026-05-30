# Fresh Delight — Internal Ops

Supabase Edge Functions powering operational automation for Fresh Delight (sachet & bottled water producer, Awka, Nigeria).

## Functions

### `bank-reconcile`

Reconciles incoming bank-alert transactions (POSTed by n8n) against the Orders Google Sheet. Auto-matches high-confidence customer payments; routes everything else to a review queue for the admin to confirm.

Status: scaffolded, not yet implemented. Hard-stop is in effect — see `supabase/functions/bank-reconcile/index.ts`.

## Deploy

```
supabase functions deploy bank-reconcile
```

Secrets (Google service account JSON, Sheet ID, allowed bank senders) are set via `supabase secrets set` — not committed.
