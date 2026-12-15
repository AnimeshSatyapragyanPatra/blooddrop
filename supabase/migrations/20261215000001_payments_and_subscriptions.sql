-- Taking payment, and selling a subscription.
--
-- Two things are payable to BloodDrop, and neither of them is blood:
--
--   a collection charge   the blood bank's processing fee plus our service
--                         fee, raised when a donation is booked
--   a subscription        a hospital or blood bank paying monthly for the
--                         service, which lowers our per-booking fee
--
-- The donor is on neither side of either transaction. Nothing here can
-- produce an amount payable to a donor, for the reasons set out in
-- 20261124000001_collection_charges.sql.
--
-- The gateway is pluggable and ships with a demo driver, so the flow can be
-- demonstrated and tested without an account, keys or a network call. What is
-- deliberately NOT faked is the shape: an order is created server-side for an
-- amount the server computed, the gateway reports back, and the report is
-- verified before anything is marked paid. Swapping in a real provider
-- replaces the driver, not the schema and not the controllers.

-- ---------------------------------------------------------------------------
-- Subscriptions
-- ---------------------------------------------------------------------------
-- The plan catalogue lives in code (backend/src/lib/plans.js), not here. Plans
-- change by deployment, and the fields that matter are copied onto the row at
-- purchase and then frozen — the same rule the charges table follows, so a
-- later price change cannot rewrite what somebody already bought.

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,

  plan_code text not null,
  plan_name text not null,
  price_paise integer not null check (price_paise >= 0),
  -- Our per-booking fee while this subscription is active, in basis points.
  -- Frozen at purchase: the subscriber keeps the rate they bought.
  platform_fee_bps integer not null check (platform_fee_bps between 0 and 2000),

  period_start timestamptz not null default now(),
  period_end timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'expired', 'cancelled')),

  created_at timestamptz not null default now(),
  check (period_end > period_start)
);

-- One live subscription per account. Partial, so expired and cancelled rows
-- accumulate as history without blocking the next purchase.
create unique index if not exists subscriptions_one_active_per_user
  on public.subscriptions (user_id)
  where status = 'active';

create index if not exists subscriptions_user_idx
  on public.subscriptions (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,

  -- Which gateway, and its own identifiers. Kept so a payment can be
  -- reconciled against the provider's dashboard without guessing.
  provider text not null,
  provider_order_id text not null,
  provider_payment_id text,

  purpose text not null check (purpose in ('collection_charge', 'subscription')),
  charge_id uuid references public.charges (id) on delete set null,
  subscription_id uuid references public.subscriptions (id) on delete set null,

  -- What the gateway was asked to collect, after credit was applied. Integer
  -- paise throughout; floating point is the wrong type for money.
  amount_paise integer not null check (amount_paise >= 0),
  credit_applied_paise integer not null default 0 check (credit_applied_paise >= 0),

  status text not null default 'created'
    check (status in ('created', 'paid', 'failed', 'cancelled')),
  failure_reason text,

  created_at timestamptz not null default now(),
  paid_at timestamptz,

  -- A payment is for exactly one of the two things it can be for.
  check (
    (purpose = 'collection_charge' and charge_id is not null and subscription_id is null)
    or (purpose = 'subscription' and subscription_id is not null and charge_id is null)
  )
);

-- The gateway's order id is the idempotency key: a callback replayed by the
-- provider, or a user refreshing the return page, must not pay twice.
create unique index if not exists payments_provider_order_key
  on public.payments (provider, provider_order_id);

create index if not exists payments_user_idx on public.payments (user_id, created_at desc);
create index if not exists payments_status_idx on public.payments (status, created_at desc);

-- ---------------------------------------------------------------------------
-- Credit may also be spent on a subscription
-- ---------------------------------------------------------------------------
-- Still a waiver of our own fee and nothing else: a subscription buys the
-- BloodDrop service, not blood. The facility's processing charge remains
-- outside everything credit can touch.

alter table public.donor_credits
  add column if not exists subscription_id uuid references public.subscriptions (id) on delete set null;

alter table public.donor_credits drop constraint if exists donor_credits_reason_check;
alter table public.donor_credits
  add constraint donor_credits_reason_check
  check (reason in (
    'donation_confirmed',
    'redeemed_against_platform_fee',
    'redeemed_against_subscription',
    'expired',
    'adjustment'
  ));

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
-- Both tables are written by the server with the service role. A user may
-- read their own rows and nothing else: money is not a social feature.

alter table public.subscriptions enable row level security;
alter table public.payments enable row level security;

drop policy if exists "read own subscription" on public.subscriptions;
create policy "read own subscription" on public.subscriptions
  for select using (auth.uid() = user_id);

drop policy if exists "read own payments" on public.payments;
create policy "read own payments" on public.payments
  for select using (auth.uid() = user_id);
