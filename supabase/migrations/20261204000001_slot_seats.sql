-- One donor per seat, enforced by the database.
--
-- Capacity was checked by reading the existing bookings and then inserting,
-- which two donors tapping "book" in the same moment both pass: each reads a
-- slot with one place left, and both get in. The count cannot be made safe in
-- the application — the two requests never see each other.
--
-- So give every booking a seat number and make (facility, slot, seat) unique.
-- Capacity stops being something we check and becomes something the slot
-- cannot physically exceed: the loser of the race gets a unique violation and
-- is offered the next seat, or told the slot is full.
--
-- The index is partial on status: a cancelled booking releases its seat, which
-- is what a cancellation is for.

alter table public.appointments
  add column if not exists seat_no integer;

-- Existing rows predate the column. Number them within their own slot, oldest
-- first, so no two live bookings collide when the constraint goes on.
with numbered as (
  select id,
         row_number() over (
           partition by facility_id, scheduled_at
           order by created_at, id
         ) as rn
  from public.appointments
  where status <> 'cancelled'
)
update public.appointments a
   set seat_no = n.rn
  from numbered n
 where n.id = a.id
   and a.seat_no is null;

-- Cancelled rows hold no seat, but the column is not null, so park them at 1.
update public.appointments set seat_no = 1 where seat_no is null;

alter table public.appointments
  alter column seat_no set default 1;
alter table public.appointments
  alter column seat_no set not null;

alter table public.appointments
  drop constraint if exists appointments_seat_no_positive;
alter table public.appointments
  add constraint appointments_seat_no_positive check (seat_no between 1 and 50);

-- The guard itself. Nulls would be distinct from each other and leave a hole,
-- which is why seat_no is not null above.
create unique index if not exists appointments_one_booking_per_seat
  on public.appointments (facility_id, scheduled_at, seat_no)
  where status <> 'cancelled';
