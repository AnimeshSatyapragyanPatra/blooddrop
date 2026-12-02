-- Donor credits.
--
-- What this is, stated precisely, because the distinction is legal rather
-- than cosmetic. A donor whose donation is confirmed earns credit that can
-- be set against **BloodDrop's own service fee** on a future request of
-- their own. It is a waiver of what we would charge them, nothing else.
--
-- It is specifically NOT:
--   * money - it cannot be withdrawn, refunded or transferred;
--   * a way to buy blood - it can never reduce the facility's processing
--     charge, which is the clinical cost and is owed to the blood bank;
--   * open-ended - it expires, so it cannot accrue into a cash-like balance.
--
-- Paying a donor for blood is barred in India, and the Drugs and Cosmetics
-- Rules reach consideration "in cash or kind". A credit redeemable only
-- against our own fee, with no cash value and no transferability, is a
-- discount on our service rather than a payment for blood.

-- A ledger, not a balance column. Every grant and every redemption is a row,
-- so the balance is derivable and an error is visible rather than overwritten.
create table if not exists public.donor_credits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,

  -- Positive on grant, negative on redemption. Paise, integer.
  delta_paise integer not null check (delta_paise <> 0),

  reason text not null check (reason in ('donation_confirmed', 'redeemed_against_platform_fee', 'expired', 'adjustment')),

  -- What produced the row, for audit. A grant points at the appointment that
  -- was confirmed; a redemption points at the charge it reduced.
  appointment_id uuid references public.appointments (id) on delete set null,
  charge_id uuid references public.charges (id) on delete set null,

  -- Grants expire. Redemptions and expiries do not.
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

-- One grant per confirmed donation, so a double confirmation cannot mint twice.
create unique index if not exists donor_credits_one_grant_per_appointment
  on public.donor_credits (appointment_id)
  where reason = 'donation_confirmed';

create index if not exists donor_credits_user_idx on public.donor_credits (user_id, created_at desc);

alter table public.donor_credits enable row level security;

drop policy if exists "own credits" on public.donor_credits;
create policy "own credits" on public.donor_credits
  for select using (auth.uid() = user_id);

-- How much of a charge was met by credit. Kept on the charge so a receipt
-- reads correctly years later without replaying the ledger.
alter table public.charges
  add column if not exists credit_applied_paise integer not null default 0
    check (credit_applied_paise >= 0);

comment on column public.charges.credit_applied_paise is
  'Donor credit set against the platform fee only. Never against the facility processing fee.';
