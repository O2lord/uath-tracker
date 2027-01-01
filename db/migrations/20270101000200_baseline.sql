-- Baseline: every earlier migration in one file, in the order they were applied.
-- migrate.mjs reads the lines below: a database that already has all of them records this file without running it.

-- ===== 20261006000000_consumables_schema.sql =====
-- Phase 0: create the tracker's own schema and lock it down.
-- Only the server (the application's Postgres role) touches these tables.

create schema if not exists consumables;

revoke all on schema consumables from public;

-- Tiny table used by /api/health to prove the schema is reachable.
create table consumables.app_meta (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

-- RLS on, no policies: deny by default for anything that is not a superuser or the table owner.
alter table consumables.app_meta enable row level security;

insert into consumables.app_meta (key, value) values ('schema_version', '0');
;

-- ===== 20261006000100_init.sql =====
-- Phase 1 / M1: core tables.
-- Server-only access (the application's Postgres role). RLS is enabled everywhere with no policies,
-- so no other role gets anything even if the schema were ever exposed.

-- ---------------------------------------------------------------------------
-- Enums (stable vocabularies). Event types use a CHECK constraint instead,
-- because that list will grow in later phases.
-- ---------------------------------------------------------------------------
create type consumables.location_type as enum ('STORE', 'LAB', 'WARD', 'THEATRE', 'OTHER');
create type consumables.tracking_mode as enum ('SERIAL', 'QUANTITY');
create type consumables.unit_state as enum (
  'IN_STOCK', 'IN_TRANSIT', 'MISSING_IN_TRANSIT', 'ISSUED', 'RETURNED', 'VOIDED', 'WRITTEN_OFF'
);
create type consumables.user_role as enum (
  'STORE_KEEPER', 'DISTRIBUTOR', 'SUPERVISOR', 'AUDITOR', 'ADMIN'
);
create type consumables.batch_source as enum ('PHARMACY_GRN', 'MANUAL');

-- Keeps updated_at honest on mutable tables.
create function consumables.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- locations
-- ---------------------------------------------------------------------------
create table consumables.locations (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  type consumables.location_type not null,
  external_system text check (external_system in ('PHARMACY', 'LAB_DESTINATION', 'WARD')),
  external_id text,
  allow_unused_reuse boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- users: one row per staff member.
-- There is no password_hash column yet; the auth phase adds it in its own migration.
-- ---------------------------------------------------------------------------
create table consumables.users (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null unique,
  name text not null,
  role consumables.user_role not null,
  home_location_id uuid references consumables.locations (id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- item_types
-- ---------------------------------------------------------------------------
create table consumables.item_types (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  category text not null,
  tracking_mode consumables.tracking_mode not null,
  container_type text,
  unit_of_measure text not null default 'each',
  reorder_level integer not null default 0 check (reorder_level >= 0),
  pharmacy_catalog_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- batches: one delivery of one item type.
-- `code` is the value printed on the batch/box label for QUANTITY items.
-- ---------------------------------------------------------------------------
create table consumables.batches (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  item_type_id uuid not null references consumables.item_types (id),
  lot_no text,
  expiry_date date,
  supplier text,
  quantity integer not null check (quantity > 0),
  source consumables.batch_source not null default 'MANUAL',
  pharmacy_grn_id text,
  pharmacy_batch_id text,
  received_by uuid not null references consumables.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index batches_item_type_idx on consumables.batches (item_type_id);

-- ---------------------------------------------------------------------------
-- units: one row per physical item, SERIAL items only.
-- current_transfer_id gets its foreign key in Phase 2, when transfers exist.
-- ---------------------------------------------------------------------------
create table consumables.units (
  id uuid primary key default gen_random_uuid(),
  serial text not null unique,
  item_type_id uuid not null references consumables.item_types (id),
  batch_id uuid not null references consumables.batches (id),
  state consumables.unit_state not null default 'IN_STOCK',
  current_location_id uuid not null references consumables.locations (id),
  current_transfer_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index units_state_idx on consumables.units (state);
create index units_location_idx on consumables.units (current_location_id);
create index units_batch_idx on consumables.units (batch_id);

-- ---------------------------------------------------------------------------
-- events: the append-only ledger. `id` is the client-generated UUID, which is what
-- makes offline sync idempotent (a duplicate insert hits the primary key).
-- No updated_at: rows are never changed.
-- ---------------------------------------------------------------------------
create table consumables.events (
  id uuid primary key,
  unit_id uuid references consumables.units (id),
  batch_id uuid references consumables.batches (id),
  quantity integer not null default 1 check (quantity <> 0),
  type text not null check (type in (
    'STOCKED', 'DISPATCHED', 'RECEIVED', 'ISSUED', 'USED', 'RETURNED', 'RETURNED_UNUSED',
    'VOIDED', 'WASTED', 'ADJUSTED', 'MISSING_IN_TRANSIT', 'FOUND', 'WRITTEN_OFF'
  )),
  from_state consumables.unit_state,
  to_state consumables.unit_state,
  location_id uuid not null references consumables.locations (id),
  user_id uuid not null references consumables.users (id),
  transfer_id uuid,
  reference_type text,
  reference_ref text,
  reason_code text,
  note text,
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  device_id text,
  constraint events_has_subject check (unit_id is not null or batch_id is not null)
);
create index events_unit_idx on consumables.events (unit_id, recorded_at);
create index events_batch_idx on consumables.events (batch_id, recorded_at);
create index events_location_idx on consumables.events (location_id, recorded_at);
create index events_user_idx on consumables.events (user_id, recorded_at);

-- ---------------------------------------------------------------------------
-- void_reasons: controlled list. Application rules rely on these codes, so they ship here.
-- ---------------------------------------------------------------------------
create table consumables.void_reasons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  label text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into consumables.void_reasons (code, label) values
  ('BROKEN', 'Broken or damaged'),
  ('CONTAMINATED', 'Contaminated'),
  ('WRONG_TUBE', 'Wrong tube or container type'),
  ('EXPIRED', 'Expired'),
  ('UNUSED', 'Returned unused (reuse not allowed at this location)'),
  ('CANCELLED_INVESTIGATION', 'Investigation cancelled');

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
create trigger locations_updated_at before update on consumables.locations
  for each row execute function consumables.set_updated_at();
create trigger users_updated_at before update on consumables.users
  for each row execute function consumables.set_updated_at();
create trigger item_types_updated_at before update on consumables.item_types
  for each row execute function consumables.set_updated_at();
create trigger batches_updated_at before update on consumables.batches
  for each row execute function consumables.set_updated_at();
create trigger units_updated_at before update on consumables.units
  for each row execute function consumables.set_updated_at();
create trigger void_reasons_updated_at before update on consumables.void_reasons
  for each row execute function consumables.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: on, no policies (deny by default for everything except the table owner)
-- ---------------------------------------------------------------------------
alter table consumables.locations enable row level security;
alter table consumables.users enable row level security;
alter table consumables.item_types enable row level security;
alter table consumables.batches enable row level security;
alter table consumables.units enable row level security;
alter table consumables.events enable row level security;
alter table consumables.void_reasons enable row level security;
;

-- ===== 20261006000200_events_append_only.sql =====
-- The events table is an append-only ledger: corrections are new events, never edits.
-- A trigger rejects UPDATE/DELETE/TRUNCATE for everyone, including the table owner.

create function consumables.events_reject_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'consumables.events is append-only: % is not allowed', tg_op
    using errcode = 'restrict_violation';
end;
$$;

create trigger events_no_update_delete
  before update or delete on consumables.events
  for each row execute function consumables.events_reject_mutation();

create trigger events_no_truncate
  before truncate on consumables.events
  for each statement execute function consumables.events_reject_mutation();
;

-- ===== 20261007000000_transfers.sql =====
-- Phase 2 / M2: transfers (dispatch and receive), discrepancy tracking, reporting views.
-- Same rules as before: server-only access, RLS on with no policies.

-- ---------------------------------------------------------------------------
-- transfers: one movement of stock between two locations. `code` is printed on the slip.
-- Status is text with a CHECK (not an enum) so it can grow in later phases.
--   DRAFT                      being built by the store keeper; nothing has left the store yet
--   DISPATCHED                 confirmed; SERIAL units are IN_TRANSIT
--   RECEIVING                  receipt opened at the destination
--   RECEIVED                   receipt closed, everything accounted for
--   RECEIVED_WITH_DISCREPANCY  receipt closed with unscanned units or a quantity shortfall
--   DISCREPANCY_RESOLVED       every missing item has been resolved by a supervisor
--   CANCELLED                  draft abandoned
-- ---------------------------------------------------------------------------
create table consumables.transfers (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  from_location_id uuid not null references consumables.locations (id),
  to_location_id uuid not null references consumables.locations (id),
  status text not null default 'DRAFT' check (status in (
    'DRAFT', 'DISPATCHED', 'RECEIVING', 'RECEIVED',
    'RECEIVED_WITH_DISCREPANCY', 'DISCREPANCY_RESOLVED', 'CANCELLED'
  )),
  -- Manual link to the matching Pharmacy transfer until the API integration (Phase 7).
  pharmacy_transfer_id text,
  pharmacy_quantity integer check (pharmacy_quantity is null or pharmacy_quantity >= 0),
  pharmacy_sync_status text,
  -- Required at confirm time when the scanned total differs from pharmacy_quantity.
  quantity_mismatch_note text,
  note text,
  created_by uuid not null references consumables.users (id),
  dispatched_by uuid references consumables.users (id),
  dispatched_at timestamptz,
  receipt_started_by uuid references consumables.users (id),
  receipt_started_at timestamptz,
  receipt_closed_by uuid references consumables.users (id),
  receipt_closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transfers_different_locations check (from_location_id <> to_location_id),
  constraint transfers_pharmacy_pair check ((pharmacy_transfer_id is null) = (pharmacy_quantity is null))
);
create index transfers_status_idx on consumables.transfers (status);
create index transfers_from_idx on consumables.transfers (from_location_id);
create index transfers_to_idx on consumables.transfers (to_location_id);

-- ---------------------------------------------------------------------------
-- transfer_items: what is on a transfer. Either one serialized unit (unit_id) or a quantity of
-- one batch (batch_id), never both.
--   open: true while the transfer is DRAFT, DISPATCHED or RECEIVING. The services set it false
--         when the receipt closes or the draft is cancelled. It backs the rule "one serialized
--         unit on at most one open transfer" (a partial unique index cannot look at transfers.status).
--   quantity_missing / quantity_found / quantity_written_off: set when the receipt closes (and as a
--         supervisor resolves). A serialized unit is 1 missing, then 1 found or 1 written off.
-- ---------------------------------------------------------------------------
create table consumables.transfer_items (
  id uuid primary key default gen_random_uuid(),
  transfer_id uuid not null references consumables.transfers (id) on delete restrict,
  unit_id uuid references consumables.units (id),
  batch_id uuid references consumables.batches (id),
  quantity_dispatched integer not null default 1 check (quantity_dispatched > 0),
  quantity_received integer check (quantity_received is null or quantity_received >= 0),
  received_at timestamptz,
  received_by uuid references consumables.users (id),
  quantity_missing integer not null default 0 check (quantity_missing >= 0),
  quantity_found integer not null default 0 check (quantity_found >= 0),
  quantity_written_off integer not null default 0 check (quantity_written_off >= 0),
  resolution text check (resolution in ('FOUND', 'WRITTEN_OFF', 'SPLIT')),
  resolved_by uuid references consumables.users (id),
  resolved_at timestamptz,
  resolution_note text,
  open boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transfer_items_one_subject check ((unit_id is null) <> (batch_id is null)),
  constraint transfer_items_serial_is_one check (unit_id is null or quantity_dispatched = 1),
  constraint transfer_items_resolved_within_missing
    check (quantity_found + quantity_written_off <= quantity_missing)
);
create unique index transfer_items_unit_uq
  on consumables.transfer_items (transfer_id, unit_id) where unit_id is not null;
create unique index transfer_items_batch_uq
  on consumables.transfer_items (transfer_id, batch_id) where batch_id is not null;
create unique index transfer_items_one_open_transfer_per_unit
  on consumables.transfer_items (unit_id) where open and unit_id is not null;
create index transfer_items_transfer_idx on consumables.transfer_items (transfer_id);

-- ---------------------------------------------------------------------------
-- Foreign keys that waited for this table (Phase 1 left them as plain uuid columns).
-- ---------------------------------------------------------------------------
alter table consumables.units
  add constraint units_current_transfer_fk
  foreign key (current_transfer_id) references consumables.transfers (id);

alter table consumables.events
  add constraint events_transfer_fk
  foreign key (transfer_id) references consumables.transfers (id);

create index events_transfer_idx on consumables.events (transfer_id, recorded_at)
  where transfer_id is not null;

-- ---------------------------------------------------------------------------
-- updated_at triggers and RLS
-- ---------------------------------------------------------------------------
create trigger transfers_updated_at before update on consumables.transfers
  for each row execute function consumables.set_updated_at();
create trigger transfer_items_updated_at before update on consumables.transfer_items
  for each row execute function consumables.set_updated_at();

alter table consumables.transfers enable row level security;
alter table consumables.transfer_items enable row level security;

-- ---------------------------------------------------------------------------
-- v_quantity_balance: on-hand quantity per batch per location, derived from the ledger.
-- Only QUANTITY movements count (events with no unit). The event's location_id is where the
-- movement happened: DISPATCHED at the sending location, RECEIVED and FOUND at the destination.
-- MISSING_IN_TRANSIT and WRITTEN_OFF do not change any location's balance: the quantity already
-- left the sender at dispatch and never arrived.
-- Phase 3 replaces this view to add issue, return and wastage events.
-- ---------------------------------------------------------------------------
create view consumables.v_quantity_balance with (security_invoker = true) as
select
  e.batch_id,
  b.code as batch_code,
  it.id as item_type_id,
  it.name as item_name,
  e.location_id,
  sum(
    case e.type
      when 'STOCKED' then e.quantity
      when 'RECEIVED' then e.quantity
      when 'FOUND' then e.quantity
      when 'DISPATCHED' then -e.quantity
      when 'ADJUSTED' then e.quantity
      else 0
    end
  )::int as on_hand
from consumables.events e
join consumables.batches b on b.id = e.batch_id
join consumables.item_types it on it.id = b.item_type_id
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, b.code, it.id, it.name, e.location_id;

-- ---------------------------------------------------------------------------
-- v_open_discrepancies: transfers closed with unscanned units or quantity shortfalls, listing the
-- exact serial or batch and how much is still unresolved.
-- ---------------------------------------------------------------------------
create view consumables.v_open_discrepancies with (security_invoker = true) as
select
  ti.id as transfer_item_id,
  t.id as transfer_id,
  t.code as transfer_code,
  t.status as transfer_status,
  t.from_location_id,
  lf.name as from_location_name,
  t.to_location_id,
  lt.name as to_location_name,
  t.receipt_closed_at,
  ti.unit_id,
  u.serial,
  u.state as unit_state,
  b.id as batch_id,
  b.code as batch_code,
  it.name as item_name,
  ti.quantity_dispatched,
  coalesce(ti.quantity_received, 0) as quantity_received,
  ti.quantity_missing,
  ti.quantity_found,
  ti.quantity_written_off,
  ti.quantity_missing - ti.quantity_found - ti.quantity_written_off as quantity_outstanding
from consumables.transfer_items ti
join consumables.transfers t on t.id = ti.transfer_id
join consumables.locations lf on lf.id = t.from_location_id
join consumables.locations lt on lt.id = t.to_location_id
left join consumables.units u on u.id = ti.unit_id
join consumables.batches b on b.id = coalesce(ti.batch_id, u.batch_id)
join consumables.item_types it on it.id = b.item_type_id
where ti.quantity_missing > ti.quantity_found + ti.quantity_written_off;
;

-- ===== 20261007000100_issue_return_void.sql =====
-- Phase 3 / M3: issue, return and void.
-- Adds the test catalog, issue policies and the `links` table that ties an item to what it was
-- used for, and teaches v_quantity_balance about issue, return and wastage events.
-- Same rules as before: server-only access, RLS on with no policies.

-- ---------------------------------------------------------------------------
-- test_catalog: local copy of tests and the container each one needs. Entered through the admin
-- screen now, later synced from the EMR (Phase 8).
-- ---------------------------------------------------------------------------
create table consumables.test_catalog (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  required_container_type text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- issue_policies: whether payment or a charge is needed before issuing.
--   MUST_BE_PAID         block when the reference is known to be unpaid; record UNVERIFIED when
--                        payment cannot be checked (never silently passed)
--   CHARGE_TO_ADMISSION  inpatient: no prepayment, the charge goes to the admission bill
--   NONE                 no check
-- patient_type 'ANY' is the fallback for a reference type.
-- ---------------------------------------------------------------------------
create table consumables.issue_policies (
  id uuid primary key default gen_random_uuid(),
  reference_type text not null check (reference_type in (
    'INVESTIGATION', 'ADMISSION', 'VISIT', 'PROCEDURE', 'SURGERY', 'DEPARTMENT'
  )),
  patient_type text not null check (patient_type in ('OUTPATIENT', 'INPATIENT', 'WALK_IN', 'ANY')),
  rule text not null check (rule in ('MUST_BE_PAID', 'CHARGE_TO_ADMISSION', 'NONE')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint issue_policies_unique unique (reference_type, patient_type)
);

insert into consumables.issue_policies (reference_type, patient_type, rule) values
  ('INVESTIGATION', 'OUTPATIENT', 'MUST_BE_PAID'),
  ('INVESTIGATION', 'WALK_IN', 'MUST_BE_PAID'),
  ('INVESTIGATION', 'INPATIENT', 'CHARGE_TO_ADMISSION'),
  ('ADMISSION', 'ANY', 'CHARGE_TO_ADMISSION'),
  ('VISIT', 'ANY', 'NONE'),
  ('PROCEDURE', 'ANY', 'NONE'),
  ('SURGERY', 'ANY', 'NONE'),
  ('DEPARTMENT', 'ANY', 'NONE');

-- ---------------------------------------------------------------------------
-- links: many-to-many between an item and what it was used for. One bottle can serve several
-- investigations of the same patient (several rows for one unit_id), and one investigation can
-- use several bottles. Returning a unit unused sets cleared_at; history is never deleted.
--   unit_id is null for QUANTITY items (batch_id and quantity say what was issued).
--   issue_event_id points at the ISSUED ledger event that created the link.
--   override_*: set when a supervisor overrode a block (container mismatch, unpaid), and reported.
-- ---------------------------------------------------------------------------
create table consumables.links (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid references consumables.units (id),
  batch_id uuid not null references consumables.batches (id),
  quantity integer not null default 1 check (quantity > 0),
  reference_type text not null check (reference_type in (
    'INVESTIGATION', 'ADMISSION', 'VISIT', 'PROCEDURE', 'SURGERY', 'DEPARTMENT'
  )),
  reference_ref text not null,
  reference_source text not null default 'manual'
    check (reference_source in ('manual', 'slip_scan', 'csv', 'emr')),
  test_code text,
  patient_hospital_no text,
  patient_type text check (patient_type in ('OUTPATIENT', 'INPATIENT', 'WALK_IN')),
  payment_check text not null check (payment_check in ('VERIFIED', 'UNVERIFIED', 'NOT_REQUIRED')),
  issue_event_id uuid not null references consumables.events (id),
  issued_by uuid not null references consumables.users (id),
  location_id uuid not null references consumables.locations (id),
  collector_type text check (collector_type in ('PATIENT', 'NURSE', 'PORTER', 'OTHER')),
  collector_name text,
  override_by uuid references consumables.users (id),
  override_reason text,
  cleared_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint links_serial_is_one check (unit_id is null or quantity = 1),
  constraint links_override_pair check ((override_by is null) = (override_reason is null))
);
create unique index links_unit_reference_active_uq
  on consumables.links (unit_id, reference_type, reference_ref)
  where cleared_at is null and unit_id is not null;
create index links_unit_idx on consumables.links (unit_id) where unit_id is not null;
create index links_reference_idx on consumables.links (reference_type, reference_ref);
create index links_patient_idx on consumables.links (patient_hospital_no) where patient_hospital_no is not null;
create index links_batch_idx on consumables.links (batch_id);

-- ---------------------------------------------------------------------------
-- updated_at triggers and RLS
-- ---------------------------------------------------------------------------
create trigger test_catalog_updated_at before update on consumables.test_catalog
  for each row execute function consumables.set_updated_at();
create trigger issue_policies_updated_at before update on consumables.issue_policies
  for each row execute function consumables.set_updated_at();
create trigger links_updated_at before update on consumables.links
  for each row execute function consumables.set_updated_at();

alter table consumables.test_catalog enable row level security;
alter table consumables.issue_policies enable row level security;
alter table consumables.links enable row level security;

-- ---------------------------------------------------------------------------
-- v_quantity_balance, now with issue, return and wastage (replaces the Phase 2 version).
--   ISSUED           leaves the location's shelf
--   RETURNED_UNUSED  goes back on the shelf
--   WASTED           payload.source = 'RETURN': the quantity already left the shelf when it was
--                    issued, so no change; any other source (a shelf void) removes it now
--   USED             no change (it was counted out at issue)
-- Same columns as before, so `create or replace` is allowed.
-- ---------------------------------------------------------------------------
create or replace view consumables.v_quantity_balance with (security_invoker = true) as
select
  e.batch_id,
  b.code as batch_code,
  it.id as item_type_id,
  it.name as item_name,
  e.location_id,
  sum(
    case
      when e.type = 'STOCKED' then e.quantity
      when e.type = 'RECEIVED' then e.quantity
      when e.type = 'FOUND' then e.quantity
      when e.type = 'DISPATCHED' then -e.quantity
      when e.type = 'ADJUSTED' then e.quantity
      when e.type = 'ISSUED' then -e.quantity
      when e.type = 'RETURNED_UNUSED' then e.quantity
      when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
      else 0
    end
  )::int as on_hand
from consumables.events e
join consumables.batches b on b.id = e.batch_id
join consumables.item_types it on it.id = b.item_type_id
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, b.code, it.id, it.name, e.location_id;

-- ---------------------------------------------------------------------------
-- v_quantity_issued_outstanding: quantity issued from a location and not yet returned or written
-- off through the return flow. A return can never exceed this.
-- ---------------------------------------------------------------------------
create view consumables.v_quantity_issued_outstanding with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type = 'ISSUED' then e.quantity
      when e.type = 'RETURNED_UNUSED' then -e.quantity
      when e.type = 'WASTED' and e.payload ->> 'source' = 'RETURN' then -e.quantity
      else 0
    end
  )::int as outstanding
from consumables.events e
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, e.location_id;
;

-- ===== 20261007000200_reports.sql =====
-- Phase 4 / M4: reports. Read-only views and one function over the ledger; no tables, no data changes.
-- Server-only access like everything else in this schema: security_invoker views, nothing exposed.

-- ---------------------------------------------------------------------------
-- location_reconciliation(p_from, p_to): per location and item type, what came in, what went out
-- and where it ended up, for a period, for SERIAL and QUANTITY items alike.
--
-- Everything is derived from the append-only ledger. Each event has a "shelf effect" (delta) on the
-- location where it happened:
--   +  STOCKED, RECEIVED, FOUND, RETURNED_UNUSED, ADJUSTED
--   -  DISPATCHED, ISSUED, a VOIDED unit that was on the shelf (from_state IN_STOCK), and a WASTED
--      quantity that did not come back through a return (payload.source <> 'RETURN')
--   0  everything else (RETURNED, MISSING_IN_TRANSIT, WRITTEN_OFF, a voided issued unit, ...)
-- This is the same arithmetic as v_quantity_balance, applied to serialized units too.
--
-- opening / closing are the ledger balance before p_from / before p_to. The flow columns count
-- events recorded in [p_from, p_to). "unaccounted" only exists for SERIAL items: it is the number of
-- units actually IN_STOCK at the location now (the units table) minus the ledger balance now. Zero
-- means the units table and the ledger agree; anything else means a unit's state or location was
-- changed without an event. QUANTITY items have no independent count to compare with (only the
-- ledger), so their unaccounted is null until physical stock counts exist.
-- ---------------------------------------------------------------------------
create or replace function consumables.location_reconciliation(p_from timestamptz, p_to timestamptz)
returns table (
  location_id uuid,
  location_name text,
  item_type_id uuid,
  item_name text,
  tracking_mode consumables.tracking_mode,
  opening integer,
  stocked integer,
  received integer,
  found integer,
  dispatched integer,
  issued integer,
  returned_used integer,
  restocked integer,
  voided_or_wasted integer,
  missing integer,
  closing integer,
  on_hand_now integer,
  actual_in_stock integer,
  unaccounted integer
)
language sql
stable
as $$
  with deltas as (
    select
      e.location_id,
      it.id as item_type_id,
      e.type,
      e.quantity,
      e.recorded_at,
      case
        when e.type in ('STOCKED', 'RECEIVED', 'FOUND', 'RETURNED_UNUSED', 'ADJUSTED') then e.quantity
        when e.type in ('DISPATCHED', 'ISSUED') then -e.quantity
        when e.type = 'VOIDED' and e.from_state = 'IN_STOCK' then -e.quantity
        when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
        else 0
      end as delta
    from consumables.events e
    join consumables.batches b on b.id = e.batch_id
    join consumables.item_types it on it.id = b.item_type_id
    where e.batch_id is not null
  ),
  agg as (
    select
      d.location_id,
      d.item_type_id,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_from), 0) as opening,
      coalesce(sum(d.quantity) filter (where d.type = 'STOCKED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as stocked,
      coalesce(sum(d.quantity) filter (where d.type = 'RECEIVED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as received,
      coalesce(sum(d.quantity) filter (where d.type = 'FOUND' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as found,
      coalesce(sum(d.quantity) filter (where d.type = 'DISPATCHED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as dispatched,
      coalesce(sum(d.quantity) filter (where d.type = 'ISSUED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as issued,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as returned_used,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED_UNUSED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as restocked,
      coalesce(sum(d.quantity) filter (where d.type in ('VOIDED', 'WASTED') and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as voided_or_wasted,
      coalesce(sum(d.quantity) filter (where d.type = 'MISSING_IN_TRANSIT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as missing,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_to), 0) as closing,
      coalesce(sum(d.delta), 0) as on_hand_now
    from deltas d
    group by d.location_id, d.item_type_id
  ),
  actual as (
    select u.current_location_id as location_id, u.item_type_id, count(*)::integer as n
    from consumables.units u
    where u.state = 'IN_STOCK'
    group by u.current_location_id, u.item_type_id
  )
  select
    a.location_id,
    l.name,
    a.item_type_id,
    it.name,
    it.tracking_mode,
    a.opening::integer,
    a.stocked::integer,
    a.received::integer,
    a.found::integer,
    a.dispatched::integer,
    a.issued::integer,
    a.returned_used::integer,
    a.restocked::integer,
    a.voided_or_wasted::integer,
    a.missing::integer,
    a.closing::integer,
    a.on_hand_now::integer,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) end,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) - a.on_hand_now::integer end
  from agg a
  join consumables.locations l on l.id = a.location_id
  join consumables.item_types it on it.id = a.item_type_id
  left join actual ac on ac.location_id = a.location_id and ac.item_type_id = a.item_type_id
  order by l.name, it.name
$$;

-- ---------------------------------------------------------------------------
-- v_outstanding_issued: serialized units still ISSUED, with how long they have been out. The report
-- filters on OUTSTANDING_HOURS (default 24); the view lists them all.
-- ---------------------------------------------------------------------------
create view consumables.v_outstanding_issued with (security_invoker = true) as
select
  u.id as unit_id,
  u.serial,
  it.name as item_name,
  u.current_location_id as location_id,
  l.name as location_name,
  ie.recorded_at as issued_at,
  round((extract(epoch from (now() - ie.recorded_at)) / 3600.0)::numeric, 1) as hours_out,
  (
    select string_agg(k.reference_type || ' ' || k.reference_ref, ', ' order by k.created_at)
    from consumables.links k
    where k.unit_id = u.id and k.cleared_at is null
  ) as issued_for,
  (
    select max(k.patient_hospital_no)
    from consumables.links k
    where k.unit_id = u.id and k.cleared_at is null
  ) as patient_hospital_no
from consumables.units u
join consumables.item_types it on it.id = u.item_type_id
join consumables.locations l on l.id = u.current_location_id
join lateral (
  select e.recorded_at
  from consumables.events e
  where e.unit_id = u.id and e.type = 'ISSUED'
  order by e.recorded_at desc, e.occurred_at desc
  limit 1
) ie on true
where u.state = 'ISSUED';

-- ---------------------------------------------------------------------------
-- v_unverified_issues: links whose payment could not be checked when the item was issued.
-- v_issue_overrides: links a supervisor pushed through past a block, with the reason.
-- ---------------------------------------------------------------------------
create view consumables.v_unverified_issues with (security_invoker = true) as
select
  k.id as link_id,
  k.reference_type,
  k.reference_ref,
  k.test_code,
  k.patient_hospital_no,
  k.patient_type,
  k.quantity,
  coalesce(u.serial, b.code) as item_ref,
  it.name as item_name,
  k.location_id,
  l.name as location_name,
  k.issued_by,
  us.name as issued_by_name,
  k.created_at as issued_at,
  k.cleared_at
from consumables.links k
join consumables.batches b on b.id = k.batch_id
join consumables.item_types it on it.id = b.item_type_id
join consumables.locations l on l.id = k.location_id
join consumables.users us on us.id = k.issued_by
left join consumables.units u on u.id = k.unit_id
where k.payment_check = 'UNVERIFIED';

create view consumables.v_issue_overrides with (security_invoker = true) as
select
  k.id as link_id,
  k.reference_type,
  k.reference_ref,
  k.patient_hospital_no,
  k.quantity,
  coalesce(u.serial, b.code) as item_ref,
  it.name as item_name,
  l.name as location_name,
  us.name as issued_by_name,
  ov.name as override_by_name,
  k.override_reason,
  k.created_at as issued_at
from consumables.links k
join consumables.batches b on b.id = k.batch_id
join consumables.item_types it on it.id = b.item_type_id
join consumables.locations l on l.id = k.location_id
join consumables.users us on us.id = k.issued_by
join consumables.users ov on ov.id = k.override_by
left join consumables.units u on u.id = k.unit_id
where k.override_by is not null;

-- ---------------------------------------------------------------------------
-- v_unit_ledger_mismatch: units whose current state is not what their latest ledger event says
-- (or that have no events at all). On clean data this is empty; a row means a unit was changed
-- without going through a service that writes the event.
-- ---------------------------------------------------------------------------
create view consumables.v_unit_ledger_mismatch with (security_invoker = true) as
select
  u.id as unit_id,
  u.serial,
  it.name as item_name,
  u.state as unit_state,
  le.to_state as ledger_state,
  le.type as last_event_type,
  le.recorded_at as last_event_at,
  l.name as location_name
from consumables.units u
join consumables.item_types it on it.id = u.item_type_id
join consumables.locations l on l.id = u.current_location_id
left join lateral (
  select e.to_state, e.type, e.recorded_at
  from consumables.events e
  where e.unit_id = u.id
  order by e.recorded_at desc, e.occurred_at desc
  limit 1
) le on true
where le.to_state is distinct from u.state;
;

-- ===== 20261007000300_investigation_imports.sql =====
-- Phase 6 / M6 (first slice): investigation imports, the import log and the orphan-issue check.
-- Same rules as before: server-only access, RLS on with no policies.
--
-- The tracker defines the import standard (architecture section 9); the EMR exports to fit it.
-- Rows are upserted by investigation number, so a status change in a later export updates the row.
-- Nothing is ever deleted by an import. The original row is kept in `raw`.

-- ---------------------------------------------------------------------------
-- sync_log: one row per import (and later per EMR sync).
-- ---------------------------------------------------------------------------
create table consumables.sync_log (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('INVESTIGATIONS')),
  source text not null default 'FILE' check (source in ('FILE', 'API')),
  file_name text,
  detail jsonb not null default '{}'::jsonb,
  rows_total integer not null default 0,
  rows_inserted integer not null default 0,
  rows_updated integer not null default 0,
  rows_rejected integer not null default 0,
  -- First rejected rows only ({row, message}); the full list is not kept.
  errors jsonb not null default '[]'::jsonb,
  imported_by uuid references consumables.users (id),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index sync_log_started_idx on consumables.sync_log (started_at desc);

-- ---------------------------------------------------------------------------
-- investigation_imports: one row per investigation (one per test).
--   queue           LAB, IMAGING or OTHER: investigation numbers are one sequence across all of them
--   test_code       optional; matching to the test catalog falls back to test_name
--   patient_type    null when the export does not say
--   payment_status  null when the export does not say. Never inferred from an amount.
-- ---------------------------------------------------------------------------
create table consumables.investigation_imports (
  id uuid primary key default gen_random_uuid(),
  investigation_ref text not null unique,
  patient_hospital_no text not null,
  queue text not null default 'LAB' check (queue in ('LAB', 'IMAGING', 'OTHER')),
  test_code text,
  test_name text not null,
  patient_type text check (patient_type in ('OUTPATIENT', 'INPATIENT', 'WALK_IN')),
  payment_status text check (payment_status in ('PAID', 'UNPAID', 'CHARGED_TO_ADMISSION')),
  destination text,
  status text,
  amount numeric(14, 2),
  raised_at timestamptz,
  raw jsonb not null default '{}'::jsonb,
  sync_log_id uuid references consumables.sync_log (id),
  imported_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index investigation_imports_patient_idx on consumables.investigation_imports (patient_hospital_no);
create index investigation_imports_status_idx on consumables.investigation_imports (status);

create trigger investigation_imports_updated_at before update on consumables.investigation_imports
  for each row execute function consumables.set_updated_at();

alter table consumables.sync_log enable row level security;
alter table consumables.investigation_imports enable row level security;

-- ---------------------------------------------------------------------------
-- v_orphan_issues: links against an investigation that the imports do not back.
--   NOT_IN_IMPORT  the number is not in any import (a typo, a phantom investigation, or the import
--                  is stale: the report page says when the last import ran)
--   MRN_MISMATCH   the number exists, but for a different patient than the link recorded
-- Cleared links (a bottle returned unused) stay listed: it was still issued against that number.
-- ---------------------------------------------------------------------------
create view consumables.v_orphan_issues with (security_invoker = true) as
select
  l.id as link_id,
  l.reference_ref,
  l.test_code,
  l.patient_hospital_no,
  case when ii.id is null then 'NOT_IN_IMPORT' else 'MRN_MISMATCH' end as problem,
  ii.patient_hospital_no as imported_patient_hospital_no,
  coalesce(u.serial, b.code) as item_ref,
  it.name as item_name,
  loc.name as location_name,
  usr.name as issued_by_name,
  l.created_at as issued_at,
  l.cleared_at
from consumables.links l
left join consumables.investigation_imports ii on ii.investigation_ref = upper(l.reference_ref)
join consumables.batches b on b.id = l.batch_id
join consumables.item_types it on it.id = b.item_type_id
left join consumables.units u on u.id = l.unit_id
join consumables.locations loc on loc.id = l.location_id
join consumables.users usr on usr.id = l.issued_by
where l.reference_type = 'INVESTIGATION'
  and (
    ii.id is null
    or (
      l.patient_hospital_no is not null
      and upper(replace(ii.patient_hospital_no, ' ', '')) <> upper(replace(l.patient_hospital_no, ' ', ''))
    )
  );
;

-- ===== 20261007000400_pharmacy_imports.sql =====
-- Phase 6 / M6 (second slice): Pharmacy exports and the mismatch views.
-- Same rules as before: server-only access, RLS on with no policies.
--
-- The tracker defines the import standard (architecture section 9); the Pharmacy exports to fit it.
-- Rows are upserted by a natural key (below), so a later export updates the quantity or status of a
-- row already loaded. Nothing is deleted by an import. The original row is kept in `raw`.

-- sync_log.kind: allow the three Pharmacy imports next to INVESTIGATIONS.
alter table consumables.sync_log drop constraint sync_log_kind_check;
alter table consumables.sync_log add constraint sync_log_kind_check
  check (kind in ('INVESTIGATIONS', 'PHARMACY_INVENTORY', 'PHARMACY_GRN', 'PHARMACY_TRANSFERS'));

-- ---------------------------------------------------------------------------
-- norm_text: lower-case letters and digits only, so "Bat-342", "BAT 342" and "bat342" compare equal,
-- and "Main Store" matches "MAIN-STORE". Used for batch numbers and location names.
-- ---------------------------------------------------------------------------
create function consumables.norm_text(p text) returns text
language sql immutable as $$
  select regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]', '', 'g')
$$;

-- ---------------------------------------------------------------------------
-- pharmacy_imports: one row per Pharmacy line, of three kinds.
--   INVENTORY  stock on hand of one batch at one location. natural_key: location | item | batch.
--              The export has no location column, so the upload says which tracker location it is for.
--   GRN_LINE   one line of a goods received note. natural_key: GRN number | item | batch.
--   TRANSFER   one Pharmacy transfer (totals only; the export has no batch lines).
--              natural_key: the Pharmacy transfer id when the file has one, otherwise
--              type | from | to | requested at | requester.
--              location_label is always where the stock came FROM and destination_label where it went
--              TO: a "request" (the destination asked the location to send) is flipped on import.
-- ---------------------------------------------------------------------------
create table consumables.pharmacy_imports (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('INVENTORY', 'GRN_LINE', 'TRANSFER')),
  natural_key text not null,
  pharmacy_ref text,
  location_id uuid references consumables.locations (id),
  location_label text,
  destination_label text,
  generic_name text,
  strength text,
  brand text,
  item_label text,
  item_key text,
  batch_no text,
  expiry_date date,
  quantity integer not null check (quantity >= 0),
  unit_cost numeric(14, 2),
  unit text,
  category text,
  supplier text,
  transfer_type text,
  status text,
  requested_by text,
  requested_at timestamptz,
  lines integer check (lines is null or lines >= 0),
  raw jsonb not null default '{}'::jsonb,
  sync_log_id uuid references consumables.sync_log (id),
  imported_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pharmacy_imports_key_uq unique (kind, natural_key)
);
create index pharmacy_imports_location_idx on consumables.pharmacy_imports (location_id, kind);
create index pharmacy_imports_batch_idx on consumables.pharmacy_imports (kind, (consumables.norm_text(batch_no)));
create index pharmacy_imports_ref_idx on consumables.pharmacy_imports (pharmacy_ref) where pharmacy_ref is not null;

create trigger pharmacy_imports_updated_at before update on consumables.pharmacy_imports
  for each row execute function consumables.set_updated_at();

alter table consumables.pharmacy_imports enable row level security;

-- ---------------------------------------------------------------------------
-- v_pharmacy_mismatch: tracker stock versus Pharmacy inventory, per location and batch number.
--   QUANTITY_DIFFERS  both sides have the batch at the location, with different quantities
--   NOT_IN_TRACKER    Pharmacy has stock the tracker has never seen at that location
--   NOT_IN_PHARMACY   the tracker has stock the Pharmacy inventory does not list. Only checked for
--                     locations that have an inventory import, so a location never imported is not flagged.
-- Matching is on the batch number (lot_no on the tracker side), normalised. A tracker batch with no lot
-- number cannot be matched and is left out. Tracker stock is the quantity balance for QUANTITY items
-- plus the IN_STOCK units for SERIAL items; units in transit count for neither location.
-- `difference` is tracker minus Pharmacy.
-- ---------------------------------------------------------------------------
create view consumables.v_pharmacy_mismatch with (security_invoker = true) as
with tracker as (
  select
    x.location_id,
    consumables.norm_text(b.lot_no) as batch_key,
    min(b.lot_no) as batch_no,
    string_agg(distinct it.name, ', ') as item_name,
    sum(x.qty)::int as qty
  from (
    select q.batch_id, q.location_id, q.on_hand as qty
    from consumables.v_quantity_balance q
    union all
    select u.batch_id, u.current_location_id, count(*)::int
    from consumables.units u
    where u.state = 'IN_STOCK'
    group by u.batch_id, u.current_location_id
  ) x
  join consumables.batches b on b.id = x.batch_id
  join consumables.item_types it on it.id = b.item_type_id
  where b.lot_no is not null and consumables.norm_text(b.lot_no) <> '' and x.qty <> 0
  group by x.location_id, consumables.norm_text(b.lot_no)
),
pharmacy as (
  select
    p.location_id,
    consumables.norm_text(p.batch_no) as batch_key,
    min(p.batch_no) as batch_no,
    string_agg(distinct p.item_label, ', ') as item_label,
    sum(p.quantity)::int as qty,
    max(p.imported_at) as imported_at
  from consumables.pharmacy_imports p
  where p.kind = 'INVENTORY'
    and p.location_id is not null
    and p.batch_no is not null
    and consumables.norm_text(p.batch_no) <> ''
  group by p.location_id, consumables.norm_text(p.batch_no)
),
covered as (
  select distinct location_id from pharmacy
)
select
  case
    when t.location_id is null then 'NOT_IN_TRACKER'
    when p.location_id is null then 'NOT_IN_PHARMACY'
    else 'QUANTITY_DIFFERS'
  end as problem,
  loc.id as location_id,
  loc.name as location_name,
  coalesce(p.batch_no, t.batch_no) as batch_no,
  p.item_label as pharmacy_item,
  t.item_name as tracker_item,
  p.qty as pharmacy_quantity,
  t.qty as tracker_quantity,
  coalesce(t.qty, 0) - coalesce(p.qty, 0) as difference,
  p.imported_at as pharmacy_imported_at
from pharmacy p
full join tracker t on t.location_id = p.location_id and t.batch_key = p.batch_key
join consumables.locations loc on loc.id = coalesce(p.location_id, t.location_id)
where (p.location_id is not null or t.location_id in (select location_id from covered))
  and coalesce(p.qty, 0) <> coalesce(t.qty, 0);

-- ---------------------------------------------------------------------------
-- v_pharmacy_transfer_check: tracker transfers against imported Pharmacy transfers, by total quantity.
-- The Pharmacy transfer export has no transfer id and no batch lines, so a tracker transfer is paired with
-- an imported one by: the id typed on the tracker transfer (pharmacy_transfer_id) when it has one,
-- otherwise the same from and to location and a Pharmacy request time within a day of the dispatch
-- (the closest wins). Location names are matched to the tracker's name, code or external id.
--   QUANTITY_DIFFERS       paired, but the scanned total differs from the Pharmacy quantity
--   NO_PHARMACY_TRANSFER   a dispatched tracker transfer with no Pharmacy transfer found
--   NO_TRACKER_TRANSFER    a Pharmacy transfer between known locations with no tracker transfer
--   UNMAPPED_LOCATION      a Pharmacy transfer whose location names match no tracker location
--   OK                     paired and the totals agree (the report page leaves these out)
-- `difference` is tracker minus Pharmacy.
-- ---------------------------------------------------------------------------
create view consumables.v_pharmacy_transfer_check with (security_invoker = true) as
with tr as (
  select
    t.id,
    t.code,
    t.status,
    t.pharmacy_transfer_id,
    t.dispatched_at,
    t.from_location_id,
    t.to_location_id,
    fl.name as from_name,
    tl.name as to_name,
    coalesce((
      select sum(ti.quantity_dispatched) from consumables.transfer_items ti where ti.transfer_id = t.id
    ), 0)::int as tracker_quantity
  from consumables.transfers t
  join consumables.locations fl on fl.id = t.from_location_id
  join consumables.locations tl on tl.id = t.to_location_id
  where t.status not in ('DRAFT', 'CANCELLED')
),
ph as (
  select
    p.id,
    p.pharmacy_ref,
    p.status,
    p.requested_by,
    p.requested_at,
    p.quantity,
    p.location_label,
    p.destination_label,
    (
      select l.id from consumables.locations l
      where consumables.norm_text(p.location_label) <> ''
        and consumables.norm_text(p.location_label) in (
          consumables.norm_text(l.name), consumables.norm_text(l.code), consumables.norm_text(l.external_id)
        )
      order by l.active desc, l.name
      limit 1
    ) as from_location_id,
    (
      select l.id from consumables.locations l
      where consumables.norm_text(p.destination_label) <> ''
        and consumables.norm_text(p.destination_label) in (
          consumables.norm_text(l.name), consumables.norm_text(l.code), consumables.norm_text(l.external_id)
        )
      order by l.active desc, l.name
      limit 1
    ) as to_location_id
  from consumables.pharmacy_imports p
  where p.kind = 'TRANSFER'
),
matched as (
  select tr.*, cand.id as pharmacy_import_id
  from tr
  left join lateral (
    select ph.id
    from ph
    where (tr.pharmacy_transfer_id is not null and ph.pharmacy_ref = tr.pharmacy_transfer_id)
       or (
         tr.pharmacy_transfer_id is null
         and ph.from_location_id = tr.from_location_id
         and ph.to_location_id = tr.to_location_id
         and ph.requested_at is not null
         and tr.dispatched_at is not null
         and abs(extract(epoch from (ph.requested_at - tr.dispatched_at))) <= 86400
       )
    order by abs(extract(epoch from (ph.requested_at - tr.dispatched_at))) nulls last
    limit 1
  ) cand on true
)
select
  case
    when m.pharmacy_import_id is null then 'NO_PHARMACY_TRANSFER'
    when m.tracker_quantity <> p.quantity then 'QUANTITY_DIFFERS'
    else 'OK'
  end as problem,
  m.code as tracker_code,
  m.status as tracker_status,
  m.from_name as from_label,
  m.to_name as to_label,
  m.dispatched_at,
  m.tracker_quantity,
  p.id as pharmacy_import_id,
  p.pharmacy_ref,
  p.status as pharmacy_status,
  p.requested_by as pharmacy_requested_by,
  p.requested_at as pharmacy_requested_at,
  p.quantity as pharmacy_quantity,
  case when p.id is null then null else m.tracker_quantity - p.quantity end as difference,
  coalesce(m.dispatched_at, p.requested_at) as sort_at
from matched m
left join ph p on p.id = m.pharmacy_import_id
union all
select
  case
    when p.from_location_id is null or p.to_location_id is null then 'UNMAPPED_LOCATION'
    else 'NO_TRACKER_TRANSFER'
  end,
  null::text,
  null::text,
  p.location_label,
  p.destination_label,
  null::timestamptz,
  null::int,
  p.id,
  p.pharmacy_ref,
  p.status,
  p.requested_by,
  p.requested_at,
  p.quantity,
  null::int,
  p.requested_at
from ph p
where not exists (select 1 from matched m where m.pharmacy_import_id = p.id);
;

-- ===== 20261007000500_grn_receipt.sql =====
-- Phase 6/7 bridge: receiving stock from an imported Pharmacy GRN line.
--
-- A batch received from a GRN line stores the GRN number in pharmacy_grn_id and the Pharmacy batch
-- number in both pharmacy_batch_id and lot_no (the Pharmacy mismatch view matches on lot_no).
-- The same GRN line must never create two batches, even when two people press the button together,
-- so this is enforced here as well as in the service. The batch number is compared normalised,
-- like everywhere else ("Bat-342" and "BAT 342" are one batch).
create unique index batches_pharmacy_line_uq
  on consumables.batches (upper(pharmacy_grn_id), consumables.norm_text(pharmacy_batch_id), item_type_id)
  where pharmacy_grn_id is not null;
;

-- ===== 20261007000600_pharmacy_reconcile_runs.sql =====
-- Phase 7: a log of Pharmacy reconcile runs.
--
-- A run snapshots the two Pharmacy comparisons (stock per location and batch, and transfer totals) so the
-- count of problems can be followed over time, and so "shadow mode" has something to read: mismatches are
-- recorded without blocking anyone. Runs come from the daily job (POST /api/pharmacy/sync with the shared
-- secret) or from a person pressing the button on the Pharmacy report. Same rules as before: server-only
-- access, RLS on with no policies.
create table consumables.pharmacy_reconcile_runs (
  id uuid primary key default gen_random_uuid(),
  triggered_by text not null check (triggered_by in ('JOB', 'USER')),
  -- Which Pharmacy provider the run compared against (csv: the imported exports).
  provider text not null check (provider in ('manual', 'csv', 'emr')),
  run_by uuid references consumables.users (id),
  -- Problem counts by kind, as returned by the reconcile summary.
  summary jsonb not null default '{}'::jsonb,
  problems_total integer not null default 0,
  -- How old the data compared against was; a run on stale exports proves little.
  inventory_imported_at timestamptz,
  transfers_imported_at timestamptz,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index pharmacy_reconcile_runs_started_idx on consumables.pharmacy_reconcile_runs (started_at desc);

alter table consumables.pharmacy_reconcile_runs enable row level security;
;

-- ===== 20261007000700_transfer_batch_parts.sql =====
-- Batch parts: when one batch is sent in pieces, each piece is a lettered part (A, B, C ...).
--
-- A transfer has exactly one destination, so "6 to Fast Track, 2 to EPU, 2 to A&E" from one box is
-- three transfers. This table gives each (batch, transfer) pair its letter, in dispatch order:
--   BT7K2M9QXR4 part A -> Fast Track,  part B -> EPU,  part C -> A&E
--
-- Rules:
--   * The letter is assigned when the transfer is CONFIRMED (dispatched), never on a draft, so a
--     cancelled draft never uses up a letter.
--   * The service locks the batch row before assigning, so two simultaneous dispatches cannot both
--     get the same letter. The unique constraint below is the backstop.
--   * Letters run A..Z, then AA, AB, ... (spreadsheet style).
--   * A batch sent whole in one transfer simply has one part, A.
--
-- Same rules as the other tables: server-only access, RLS on with no policies.

create table consumables.transfer_batch_parts (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references consumables.batches (id),
  transfer_id uuid not null references consumables.transfers (id) on delete restrict,
  part_letter text not null check (part_letter ~ '^[A-Z]{1,3}$'),
  created_at timestamptz not null default now(),
  constraint transfer_batch_parts_batch_letter_uq unique (batch_id, part_letter),
  constraint transfer_batch_parts_batch_transfer_uq unique (batch_id, transfer_id)
);
create index transfer_batch_parts_transfer_idx on consumables.transfer_batch_parts (transfer_id);

alter table consumables.transfer_batch_parts enable row level security;

-- ---------------------------------------------------------------------------
-- Backfill: give every batch already dispatched its parts, oldest dispatch first.
-- Supports up to 702 parts per batch (A..Z, AA..ZZ), far beyond any real box.
-- ---------------------------------------------------------------------------
insert into consumables.transfer_batch_parts (batch_id, transfer_id, part_letter, created_at)
select
  ranked.batch_id,
  ranked.transfer_id,
  case
    when ranked.n <= 26 then chr(64 + ranked.n)
    else chr(64 + (ranked.n - 1) / 26) || chr(65 + (ranked.n - 1) % 26)
  end,
  ranked.dispatched_at
from (
  select
    pairs.batch_id,
    pairs.transfer_id,
    pairs.dispatched_at,
    row_number() over (partition by pairs.batch_id order by pairs.dispatched_at, pairs.transfer_id)::int as n
  from (
    select distinct
      coalesce(ti.batch_id, u.batch_id) as batch_id,
      t.id as transfer_id,
      t.dispatched_at
    from consumables.transfer_items ti
    join consumables.transfers t on t.id = ti.transfer_id
    left join consumables.units u on u.id = ti.unit_id
    where t.dispatched_at is not null
      and t.status <> 'CANCELLED'
  ) pairs
) ranked;
;

-- ===== 20261007000800_stock_requests.sql =====
-- Stock requests: a lab (or any location) asks the store for consumables.
--
-- A request names one item type and a quantity. The store keeper sees every open request and either
-- fulfils it (optionally pointing at the transfer that sent the stock) or declines it with a reason; the
-- person who asked can cancel it while it is still open. Requests do not move stock themselves, so they
-- are not events: the transfer is what moves it. Same rules as before: server-only access, RLS on with
-- no policies.
create table consumables.stock_requests (
  id uuid primary key default gen_random_uuid(),
  -- Printed and quoted on screen, for example REQ7K2M9QXR4.
  code text not null unique,
  -- Where the stock is wanted, and the store it is asked of.
  requesting_location_id uuid not null references consumables.locations (id),
  store_location_id uuid not null references consumables.locations (id),
  item_type_id uuid not null references consumables.item_types (id),
  quantity integer not null check (quantity > 0 and quantity <= 1000000),
  urgency text not null default 'NORMAL' check (urgency in ('NORMAL', 'URGENT')),
  needed_by date,
  note text,
  status text not null default 'OPEN' check (status in ('OPEN', 'FULFILLED', 'DECLINED', 'CANCELLED')),
  requested_by uuid not null references consumables.users (id),
  -- Set when the request is closed: the store's reply (required when declining), who closed it, and the
  -- transfer that fulfilled it, if one was named.
  response_note text,
  closed_by uuid references consumables.users (id),
  closed_at timestamptz,
  transfer_id uuid references consumables.transfers (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requesting_location_id <> store_location_id)
);
create index stock_requests_status_idx on consumables.stock_requests (status, created_at desc);
create index stock_requests_requesting_idx on consumables.stock_requests (requesting_location_id, created_at desc);
create index stock_requests_store_idx on consumables.stock_requests (store_location_id, status);

alter table consumables.stock_requests enable row level security;
;

-- ===== 20261007000900_stock_requests_v2.sql =====
-- Stock requests v2: a lab asks the store for item types and quantities; the store approves, adjusts
-- or rejects; approval creates a linked draft transfer. Replaces the single-item table from
-- 20261007000800, which no code ever used.
--
-- Rules (the service enforces them; the checks below are the backstop):
--   * A request has one or more lines, one per item type. Labs ask by item type and quantity; the store
--     picks the batches and bottles at dispatch.
--   * Lifecycle: DRAFT -> SUBMITTED -> APPROVED | REJECTED -> PARTIALLY_FULFILLED -> FULFILLED | CLOSED.
--     A lab can CANCEL while DRAFT or SUBMITTED.
--   * quantity_approved is set at review. quantity_dispatched can never exceed it, and quantity_received
--     can never exceed what was dispatched. The open balance of a line is approved - dispatched.
--   * A line that stays short can be left open (a later transfer fills it) or closed with a reason.
--   * Requests do not move stock. The transfer does.
-- Same rules as the other tables: server-only access, RLS on with no policies.

do $$
begin
  if exists (select 1 from consumables.stock_requests) then
    raise exception 'consumables.stock_requests has rows; migrate them before applying stock_requests_v2';
  end if;
end $$;

drop table consumables.stock_requests;

create table consumables.stock_requests (
  id uuid primary key default gen_random_uuid(),
  -- Printed and quoted on screen, for example REQ7K2M9QXR4.
  code text not null unique,
  requesting_location_id uuid not null references consumables.locations (id),
  store_location_id uuid not null references consumables.locations (id),
  status text not null default 'DRAFT' check (
    status in ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CLOSED', 'CANCELLED')
  ),
  note text,
  requested_by uuid not null references consumables.users (id),
  submitted_at timestamptz,
  reviewed_by uuid references consumables.users (id),
  reviewed_at timestamptz,
  -- The store's reply. Required when rejecting.
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requesting_location_id <> store_location_id),
  check (status <> 'REJECTED' or (review_note is not null and length(btrim(review_note)) > 0))
);
create index stock_requests_status_idx on consumables.stock_requests (status, created_at desc);
create index stock_requests_requesting_idx on consumables.stock_requests (requesting_location_id, created_at desc);
create index stock_requests_store_idx on consumables.stock_requests (store_location_id, status);

create table consumables.stock_request_lines (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references consumables.stock_requests (id) on delete restrict,
  item_type_id uuid not null references consumables.item_types (id),
  quantity_requested integer not null check (quantity_requested > 0 and quantity_requested <= 1000000),
  -- Null until the store reviews the request. May be 0 (line declined).
  quantity_approved integer check (quantity_approved >= 0 and quantity_approved <= 1000000),
  -- Counted from confirmed (dispatched) transfers linked to the request.
  quantity_dispatched integer not null default 0 check (quantity_dispatched >= 0),
  -- Counted from received quantities on those transfers.
  quantity_received integer not null default 0 check (quantity_received >= 0),
  -- Set when the store gives up on the open balance. A reason is required.
  closed_at timestamptz,
  closed_by uuid references consumables.users (id),
  close_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_request_lines_item_uq unique (request_id, item_type_id),
  check (quantity_approved is null or quantity_dispatched <= quantity_approved),
  check (quantity_received <= quantity_dispatched),
  check (closed_at is null or (close_reason is not null and length(btrim(close_reason)) > 0))
);
create index stock_request_lines_request_idx on consumables.stock_request_lines (request_id);

-- A transfer can trace back to the request it fills. Null for transfers made without a request.
alter table consumables.transfers
  add column request_id uuid references consumables.stock_requests (id);
create index transfers_request_idx on consumables.transfers (request_id) where request_id is not null;

alter table consumables.stock_requests enable row level security;
alter table consumables.stock_request_lines enable row level security;
;

-- ===== 20261007001000_extension_reference_source.sql =====
-- Chrome extension (side panel on the staff portal): issues and returns bottles from the investigation
-- page the attendant already has open. Links created that way record reference_source = 'extension',
-- so reports can tell screen-read references apart from typed (manual) and imported (csv) ones.

alter table consumables.links drop constraint links_reference_source_check;
alter table consumables.links add constraint links_reference_source_check
  check (reference_source in ('manual', 'slip_scan', 'csv', 'emr', 'extension'));
;

-- ===== 20261007001100_investigation_portal_sync.sql =====
-- Chrome extension (side panel on the staff portal): keeps an imported investigation's status and invoice
-- number current from the portal page the attendant has open.
--
--   invoice_number     the portal's invoice number for the investigation (null when it has none, for
--                      example inpatient investigations that are charged to the admission)
--   portal_synced_at   when the extension last changed this row's status or invoice number
--   portal_synced_by   who had the portal open at the time
--
-- Only these two values are ever written from the portal, and only on a row an import already created.
-- Payment is deliberately NOT written here: it stays whatever the EMR import says, so a figure read off a
-- screen can never become the "verified" payment that other flows trust.

alter table consumables.investigation_imports
  add column invoice_number text,
  add column portal_synced_at timestamptz,
  add column portal_synced_by uuid references consumables.users (id);
;

-- ===== 20261007001200_issue_policies_none.sql =====
-- Issue policies: payment no longer blocks or flags an issue.
--
-- Investigations now come from the Chrome extension, which reads the staff portal. The EMR itself decides
-- whether a test goes ahead, so the tracker does not judge payment: every rule becomes NONE.
--   - MUST_BE_PAID (outpatient and walk-in investigations) stopped issues when the portal showed Unpaid
--     and recorded UNVERIFIED when payment could not be read. With NONE both stop: new links are recorded
--     as NOT_REQUIRED and nothing is blocked.
--   - CHARGE_TO_ADMISSION never blocked anything, but is set to NONE too so the Issue policies screen
--     tells one simple story.
-- Existing links keep the payment_check they were recorded with; nothing is rewritten.
-- An admin can still change any rule on the Issue policies screen if payment checks are wanted again.

update consumables.issue_policies
set rule = 'NONE'
where rule <> 'NONE';
;

-- ===== 20261008000100_investigation_release_details.sql =====
-- Chrome extension: what the portal shows about an investigation's progress, kept so that scanning a bottle
-- can show its journey and each test's status without opening the portal.
--
--   portal_id                  the portal's own id for the investigation (its address is /lab-tests/<id>), so
--                              the panel can open that page
--   portal_started_at/by       when sample work started, and who
--   portal_prepared_at/by      when results were prepared, and who
--   portal_verified_at/by      when results were verified (released), and who
--   portal_completed_at        when the investigation was completed
--
-- Times and staff names only. The results themselves (values, remarks, interpretations) are clinical data
-- and are deliberately NOT stored here: the panel links to the portal's Results tab instead.

alter table consumables.investigation_imports
  add column portal_id text,
  add column portal_started_at timestamptz,
  add column portal_started_by text,
  add column portal_prepared_at timestamptz,
  add column portal_prepared_by text,
  add column portal_verified_at timestamptz,
  add column portal_verified_by text,
  add column portal_completed_at timestamptz;
;

-- ===== 20261008000200_roles.sql =====
-- Roles you can edit and add to.
--
-- Until now the five roles were a fixed enum and what each could do was written in the code. Now a role
-- is a row: a stable code, a name admins can change, and the list of things it may do.
--   * The five built-in roles are seeded below with the permissions they always had.
--     Their codes (STORE_KEEPER, DISTRIBUTOR, SUPERVISOR, AUDITOR, ADMIN) never change, so existing
--     users and scripts keep working. Their names and permissions can be edited.
--   * ADMIN is locked: its permissions come from the application code (it always has every
--     administration screen), and it cannot be deleted. That way someone can always manage roles.
--   * Custom roles get a generated code and are managed under Admin > Roles.
-- consumables.users.role stays a column of the same name; it now holds the role's code.

-- The column change below needs a brief exclusive lock on users. If another connection (a running dev
-- server, a stuck session) holds that table, fail after 20 seconds with a clear "lock timeout" instead of
-- waiting out the pooler's short statement timeout.
set lock_timeout = '20s';
set statement_timeout = '2min';

create table consumables.roles (
  code text primary key check (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  name text not null check (length(btrim(name)) between 1 and 60),
  description text not null default '',
  permissions text[] not null default '{}',
  locked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Two roles cannot share a name, ignoring case.
create unique index roles_name_unique on consumables.roles (lower(btrim(name)));

create trigger roles_updated_at before update on consumables.roles
  for each row execute function consumables.set_updated_at();

alter table consumables.roles enable row level security;

insert into consumables.roles (code, name, description, permissions, locked) values
  (
    'STORE_KEEPER', 'Store keeper',
    'Receives deliveries into the store, dispatches to the labs and answers their stock requests.',
    array['view_dashboard','stock_in','dispatch','view_store_reports','view_discrepancies','check_labels','review_requests'],
    false
  ),
  (
    'DISTRIBUTOR', 'Distributor',
    'Works at one location: receives, issues, returns and voids bottles, and requests stock.',
    array['view_dashboard','receive','issue','return','void','view_location_stock','check_labels','create_request'],
    false
  ),
  (
    'SUPERVISOR', 'Supervisor',
    'Everything the store keeper and distributor can do, at any location, plus overrides, resolving discrepancies and all reports.',
    array[
      'view_dashboard','stock_in','dispatch','view_store_reports','view_discrepancies','check_labels','review_requests',
      'receive','issue','return','void','view_location_stock','create_request',
      'resolve_discrepancy','approve_override','view_reports','work_any_location'
    ],
    false
  ),
  (
    'AUDITOR', 'Auditor',
    'Read-only: dashboard, reports and discrepancies.',
    array['view_dashboard','view_reports','view_discrepancies'],
    false
  ),
  (
    'ADMIN', 'Admin',
    'Sees every screen, including administration, and works at any location. Cannot be changed or deleted, so there is always someone who can manage the system.',
    array[
      'view_dashboard','stock_in','dispatch','view_store_reports','view_discrepancies','check_labels',
      'receive','issue','return','void','view_location_stock','create_request','review_requests',
      'view_reports','work_any_location',
      'manage_users','manage_roles','manage_locations','manage_item_types','manage_policies',
      'manage_test_catalog','manage_void_reasons','manage_imports'
    ],
    true
  );

-- users.role: enum -> text, and every value must be a real role.
alter table consumables.users alter column role type text using role::text;
alter table consumables.users
  add constraint users_role_fkey foreign key (role) references consumables.roles (code);
drop type consumables.user_role;
;

-- ===== 20261009000100_encrypt_patient_numbers.sql =====
-- Patient numbers (MRN) are now stored encrypted, with a separate "blind index" for searching.
--
--   patient_hospital_no       holds scrambled text ("enc:v1:..."), written and read by the app
--                             (server/security/field-crypto.ts). The database can no longer read it, compare
--                             it or sort it. The key is in the app's environment, never in this database.
--   patient_hospital_no_idx   an HMAC of the normalised MRN (hex). The same MRN always gives the same value, so
--                             it is what lookups and joins compare. It cannot be reversed without the key.
--
-- Run `npm run encrypt-existing` after applying this if the tables already hold real or test numbers in the
-- clear; the app still reads old plain values meanwhile, but the report below cannot compare them until the
-- index is filled. (Starting from a reset database, there is nothing to convert.)

alter table consumables.links add column if not exists patient_hospital_no_idx text;
alter table consumables.investigation_imports add column if not exists patient_hospital_no_idx text;

-- The old indexes were on the number itself, which is now random text: useless. Index the fingerprint instead.
drop index if exists consumables.links_patient_idx;
drop index if exists consumables.investigation_imports_patient_idx;
create index links_patient_idx on consumables.links (patient_hospital_no_idx)
  where patient_hospital_no_idx is not null;
create index investigation_imports_patient_idx on consumables.investigation_imports (patient_hospital_no_idx);

-- v_orphan_issues compared the two numbers in SQL. It now compares their fingerprints. The columns are the
-- same as before; patient_hospital_no and imported_patient_hospital_no come out scrambled, and the report
-- service decrypts them. A link with no fingerprint yet (old data) is not reported as a mismatch.
create or replace view consumables.v_orphan_issues with (security_invoker = true) as
select
  l.id as link_id,
  l.reference_ref,
  l.test_code,
  l.patient_hospital_no,
  case when ii.id is null then 'NOT_IN_IMPORT' else 'MRN_MISMATCH' end as problem,
  ii.patient_hospital_no as imported_patient_hospital_no,
  coalesce(u.serial, b.code) as item_ref,
  it.name as item_name,
  loc.name as location_name,
  usr.name as issued_by_name,
  l.created_at as issued_at,
  l.cleared_at
from consumables.links l
left join consumables.investigation_imports ii on ii.investigation_ref = upper(l.reference_ref)
join consumables.batches b on b.id = l.batch_id
join consumables.item_types it on it.id = b.item_type_id
left join consumables.units u on u.id = l.unit_id
join consumables.locations loc on loc.id = l.location_id
join consumables.users usr on usr.id = l.issued_by
where l.reference_type = 'INVESTIGATION'
  and (
    ii.id is null
    or (
      l.patient_hospital_no_idx is not null
      and ii.patient_hospital_no_idx is distinct from l.patient_hospital_no_idx
    )
  );
;

-- ===== 20261009000200_discrepancy_people_permission.sql =====
-- A new permission: see who was involved in a discrepancy (who dispatched, received and closed the
-- transfer). It is chosen per role on Admin > Roles, like every other permission.
--
-- The built-in Supervisor and Auditor roles get it so what they could already see stays as complete as
-- the new page allows. Other roles, including custom ones, do not have it until an admin ticks it.
-- ADMIN is locked, so its permissions come from the application code; it is updated here only so the
-- stored row matches. The statement is safe to run again.

update consumables.roles
set permissions = array_append(permissions, 'view_discrepancy_people')
where code in ('SUPERVISOR', 'AUDITOR', 'ADMIN')
  and not ('view_discrepancy_people' = any (permissions));
;

-- ===== 20261011000100_consumables_list_fit.sql =====
-- Fit to the hospital's consumables list (corrections.md, C2 + C3).
--
-- C2: what a location does for stock (service role), and which roles an item type may be sent to.
--     A null service_role or null allowed_service_roles means "no restriction", so existing rows
--     keep working exactly as before.
-- C3: an editable pack size. The ledger counts in the item's own stock unit and never converts,
--     so changing pack_size never changes a stock count or rewrites an event. It is only used to
--     display equivalents ("40 packs, about 4,000 pieces").

alter table consumables.locations
  add column service_role text
    check (service_role in ('STORE', 'COLLECTION_POINT', 'BENCH', 'BLOOD_BANK'));

alter table consumables.item_types
  add column allowed_service_roles text[]
    check (
      allowed_service_roles is null
      or (
        cardinality(allowed_service_roles) > 0
        and allowed_service_roles <@ array['STORE', 'COLLECTION_POINT', 'BENCH', 'BLOOD_BANK']::text[]
      )
    );

alter table consumables.item_types
  add column pack_size integer not null default 1 check (pack_size >= 1),
  add column pack_size_confirmed boolean not null default false;
;

-- ===== 20261011000200_transfer_carrier.sql =====
-- C5 (corrections.md): who is carrying the stock, typed by the store keeper at dispatch.
-- Stored on the transfer; each DISPATCHED event already points to its transfer through
-- transfer_id, so the ledger holds no names. Old transfers keep a null value ("Not recorded").

alter table consumables.transfers add column carried_by_name text;

-- Write-once: once set at dispatch, it can't be changed.
create function consumables.transfers_carrier_write_once() returns trigger
language plpgsql as $$
begin
  if old.carried_by_name is not null and new.carried_by_name is distinct from old.carried_by_name then
    raise exception 'carried_by_name cannot be changed once set';
  end if;
  return new;
end;
$$;

create trigger transfers_carrier_write_once before update on consumables.transfers
  for each row execute function consumables.transfers_carrier_write_once();
;

-- ===== 20261011000300_container_alternates.sql =====
-- Fit to the hospital's consumables list (corrections.md, C4).
--
-- A test names one required container, but the hospital stocks both plain and gel tubes and many
-- chemistry tests can use either. alternate_container_types lists the other containers that also
-- satisfy the test. A test is satisfied by its required container or any alternate.
--
-- An empty list means "no alternates", so every existing row behaves exactly as before. Alternates
-- only mean something when required_container_type is set (a test with no required container
-- accepts any container already), and the app strips a repeat of the required type.

alter table consumables.test_catalog
  add column alternate_container_types text[] not null default '{}';
;

-- ===== 20261011000400_stock_counts.sql =====
-- C7: target stock per location (par levels) and periodic stock counts.
--
-- Bulk items are not scanned at every use, so accountability comes from regular counts compared with what
-- the ledger expects. Rules (the service enforces them; the checks below are the backstop):
--   * A par level is a target (and a minimum) for one item type at one location. It never moves stock.
--   * A count covers batches of QUANTITY items at one location. The attendant enters counted quantities
--     before seeing the expected figure; the expected figure is captured when the count is submitted.
--   * A count is OPEN until it is posted or cancelled. Only one count can be open per location.
--   * Posting writes one ADJUSTED event per line whose counted and expected quantities differ (the event's
--     quantity is the signed variance, which v_quantity_balance already adds). A reason is required then.
-- Same rules as the other tables: server-only access, RLS on with no policies.

create table consumables.par_levels (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references consumables.locations (id),
  item_type_id uuid not null references consumables.item_types (id),
  target_quantity integer not null check (target_quantity > 0 and target_quantity <= 1000000),
  -- At or below this the item is flagged as low. 0 means no minimum.
  minimum_quantity integer not null default 0 check (minimum_quantity >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint par_levels_location_item_uq unique (location_id, item_type_id),
  check (minimum_quantity <= target_quantity)
);
create index par_levels_item_idx on consumables.par_levels (item_type_id);
create trigger par_levels_updated_at before update on consumables.par_levels
  for each row execute function consumables.set_updated_at();

create table consumables.stock_counts (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references consumables.locations (id),
  status text not null default 'OPEN' check (status in ('OPEN', 'POSTED', 'CANCELLED')),
  counted_by uuid not null references consumables.users (id),
  counted_at timestamptz not null default now(),
  note text,
  posted_by uuid references consumables.users (id),
  posted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'POSTED' or (posted_by is not null and posted_at is not null))
);
create index stock_counts_location_idx on consumables.stock_counts (location_id, counted_at desc);
-- One open count per location, so two people cannot post competing adjustments.
create unique index stock_counts_one_open_per_location on consumables.stock_counts (location_id) where status = 'OPEN';
create trigger stock_counts_updated_at before update on consumables.stock_counts
  for each row execute function consumables.set_updated_at();

create table consumables.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  count_id uuid not null references consumables.stock_counts (id) on delete restrict,
  batch_id uuid not null references consumables.batches (id),
  counted_quantity integer not null check (counted_quantity >= 0 and counted_quantity <= 10000000),
  -- The ledger balance when the count was submitted (refreshed at posting if stock moved).
  expected_quantity integer not null,
  -- Why the count differs. Required at posting when counted and expected differ.
  reason_code text,
  note text,
  -- The ADJUSTED event this line posted. Null until posted, and for lines with no variance.
  adjustment_event_id uuid references consumables.events (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_count_lines_batch_uq unique (count_id, batch_id)
);
create index stock_count_lines_count_idx on consumables.stock_count_lines (count_id);
create index stock_count_lines_batch_idx on consumables.stock_count_lines (batch_id);
create trigger stock_count_lines_updated_at before update on consumables.stock_count_lines
  for each row execute function consumables.set_updated_at();

alter table consumables.par_levels enable row level security;
alter table consumables.stock_counts enable row level security;
alter table consumables.stock_count_lines enable row level security;

-- Two new permissions, chosen per role on Admin > Roles like every other one.
--   count_stock        enter and post stock counts at the person's own location
--   manage_par_levels  set target and minimum stock per location
-- The built-in roles that already run stock get them; custom roles do not until an admin ticks them.
-- ADMIN is locked (its permissions come from the code); it is updated so the stored row matches.
-- Safe to run again.
update consumables.roles
set permissions = array_append(permissions, 'count_stock')
where code in ('STORE_KEEPER', 'DISTRIBUTOR', 'SUPERVISOR', 'ADMIN')
  and not ('count_stock' = any (permissions));

update consumables.roles
set permissions = array_append(permissions, 'manage_par_levels')
where code in ('SUPERVISOR', 'ADMIN')
  and not ('manage_par_levels' = any (permissions));
;

-- ===== 20261011000500_container_confirmed.sql =====
-- Fit to the hospital's consumables list (corrections.md, C4): flag the container mapping as unconfirmed.
--
-- The plain/gel mappings are best guesses until the lab has said which tubes each test accepts, so each
-- test carries a flag for "the lab has confirmed this test's container and its alternates". It is shown
-- on the admin Test catalog screen and never blocks anything: the issue check works the same either way.
--
-- Every existing test starts unconfirmed (false). A test with no required container accepts any container,
-- so there is nothing to confirm for it and the screen leaves it out of the count.

alter table consumables.test_catalog
  add column containers_confirmed boolean not null default false;
;

-- ===== 20261011000600_cold_storage.sql =====
-- Fit to the hospital's consumables list (corrections.md, C9): a cold-storage flag on item types.
--
-- Display only. It marks items that must be kept in the fridge so a "Keep cold" tag shows on the admin
-- Item types screen, on Stock here, on the transfer page and on the receive screen. Nothing is blocked or
-- measured (no temperatures, no alerts): whether the tracker should do more is for the blood bank to say.
--
-- Every item starts as not cold (false). The anti-sera and AHG are fridge reagents, so the items already
-- seeded from the hospital's list are flagged once here; the seed script sets the same flag on a fresh
-- database. Test kits and strips are left unflagged because the storage condition depends on the maker:
-- tick "Needs cold storage" on the item type if the lab says so.

alter table consumables.item_types
  add column cold_storage boolean not null default false;

update consumables.item_types
  set cold_storage = true
  where code in ('ANTI-A', 'ANTI-B', 'ANTI-D', 'AHG');
;

-- ===== 20261012000100_test_standard_items.sql =====
-- C9 (parked item, build-now part): standard consumption per test.
--
-- Each test in the catalog can list the bulk items one run of it normally uses, with a quantity per test.
-- At the point of issue the person picks a test and a number of tests, the screen pre-fills those items
-- (quantity per test x number of tests), and they can change a quantity, remove a line or add another item
-- before confirming. What they confirm is what leaves stock; this table never moves stock by itself.
--
-- The quantities are the lab's to correct. Until they have confirmed a test's list, it is flagged
-- "Unconfirmed" on the Test catalog screen. The flag is display only and blocks nothing.
--
-- Only QUANTITY items (reagents, kits, strips) can be listed. A serialized bottle or tube is still scanned
-- and issued on its own, because the ledger needs to know which one it was (the service enforces this).
-- Same rules as the other tables: server-only access, RLS on with no policies.

create table consumables.test_standard_items (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references consumables.test_catalog (id) on delete cascade,
  item_type_id uuid not null references consumables.item_types (id),
  -- How much one run of the test uses, in the item's stock unit.
  quantity integer not null check (quantity > 0 and quantity <= 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint test_standard_items_test_item_uq unique (test_id, item_type_id)
);
create index test_standard_items_item_idx on consumables.test_standard_items (item_type_id);
create trigger test_standard_items_updated_at before update on consumables.test_standard_items
  for each row execute function consumables.set_updated_at();

alter table consumables.test_standard_items enable row level security;

-- True once the lab has confirmed this test's list of items and quantities. Display only.
-- A test with no items listed has nothing to confirm, so the screen leaves it out of the count.
alter table consumables.test_catalog
  add column consumption_confirmed boolean not null default false;
;

-- ===== 20261012000200_loose_pieces.sql =====
-- Loose pieces: a pack can be opened and part of it sent on.
--
-- Until now the ledger counted whole packs only. Now a location can hold sealed packs AND loose pieces
-- (an opened pack with some pieces taken out). Example: the store has 10 sealed packs of 100 and sends
-- 20 pieces. One pack is opened (OPENED, -1 sealed pack, +100 loose), then 20 pieces leave
-- (DISPATCHED with quantity 0 and pieces 20). The store now holds 9 sealed packs and 80 loose pieces.
--
-- How it fits the existing ledger:
--   * events.quantity stays a whole number of packs. Every existing report and view keeps adding it up
--     correctly. A piece movement is an event with quantity 0 and pieces > 0, so existing sums ignore it.
--   * events.pieces is new. It is the number of loose pieces an event adds or removes (the sign comes
--     from the event type, the same way it does for quantity).
--   * OPENED is a new event type: quantity = sealed packs opened (they leave the sealed balance),
--     pieces = quantity * pack size (they join the loose pieces).
--   * v_quantity_balance still means SEALED packs. v_loose_pieces is the loose pieces per batch and location.
--   * transfer_items.in_pieces / stock_request_lines.in_pieces say a row's quantities are in pieces
--     (all of them: dispatched, received, missing, found, written off, requested, approved).
--
-- Nothing changes for existing data or for anyone who never uses pieces.

-- ---------------------------------------------------------------------------
-- events: pieces column, and the two checks that assumed whole packs.
-- ---------------------------------------------------------------------------
alter table consumables.events
  add column pieces integer not null default 0 check (pieces >= 0);

-- Drop the old "quantity <> 0" check and the old event type list (both were unnamed in the first migration,
-- so find them by what they say) and put back versions that know about pieces.
do $$
declare
  c record;
begin
  for c in
    select conname, pg_get_constraintdef(oid) as def
    from pg_constraint
    where conrelid = 'consumables.events'::regclass and contype = 'c'
  loop
    if (c.def like '%quantity <> 0%' and c.def not like '%pieces%') or c.def like '%''STOCKED''%' then
      execute format('alter table consumables.events drop constraint %I', c.conname);
    end if;
  end loop;
end $$;

alter table consumables.events
  add constraint events_quantity_or_pieces check (quantity <> 0 or pieces <> 0);

-- Loose pieces only exist for bulk batches, never for a single serialized unit.
alter table consumables.events
  add constraint events_pieces_bulk_only check (pieces = 0 or unit_id is null);

alter table consumables.events
  add constraint events_type_check check (type in (
    'STOCKED', 'DISPATCHED', 'RECEIVED', 'ISSUED', 'USED', 'RETURNED', 'RETURNED_UNUSED',
    'VOIDED', 'WASTED', 'ADJUSTED', 'MISSING_IN_TRANSIT', 'FOUND', 'WRITTEN_OFF', 'OPENED'
  ));

-- ---------------------------------------------------------------------------
-- Rows that count in pieces. Default false, so every existing row keeps meaning "the item's own unit".
-- ---------------------------------------------------------------------------
alter table consumables.transfer_items
  add column in_pieces boolean not null default false,
  add constraint transfer_items_pieces_bulk_only check (not in_pieces or unit_id is null);

alter table consumables.stock_request_lines
  add column in_pieces boolean not null default false;

-- ---------------------------------------------------------------------------
-- v_quantity_balance: sealed packs. Same columns as before; the only change is that opening a pack
-- takes it off the sealed balance (replaces the issue/return/void version).
-- ---------------------------------------------------------------------------
create or replace view consumables.v_quantity_balance with (security_invoker = true) as
select
  e.batch_id,
  b.code as batch_code,
  it.id as item_type_id,
  it.name as item_name,
  e.location_id,
  sum(
    case
      when e.type = 'STOCKED' then e.quantity
      when e.type = 'RECEIVED' then e.quantity
      when e.type = 'FOUND' then e.quantity
      when e.type = 'DISPATCHED' then -e.quantity
      when e.type = 'ADJUSTED' then e.quantity
      when e.type = 'ISSUED' then -e.quantity
      when e.type = 'RETURNED_UNUSED' then e.quantity
      when e.type = 'OPENED' then -e.quantity
      when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
      else 0
    end
  )::int as on_hand
from consumables.events e
join consumables.batches b on b.id = e.batch_id
join consumables.item_types it on it.id = b.item_type_id
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, b.code, it.id, it.name, e.location_id;

-- ---------------------------------------------------------------------------
-- v_loose_pieces: loose pieces per batch per location.
--   +  OPENED (the pieces of the pack that was opened), RECEIVED, FOUND
--   -  DISPATCHED
-- MISSING_IN_TRANSIT and WRITTEN_OFF change nothing here, the same as they change nothing in
-- v_quantity_balance: the pieces already left when they were dispatched.
-- ---------------------------------------------------------------------------
create view consumables.v_loose_pieces with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type in ('OPENED', 'RECEIVED', 'FOUND') then e.pieces
      when e.type = 'DISPATCHED' then -e.pieces
      else 0
    end
  )::int as loose
from consumables.events e
where e.unit_id is null and e.batch_id is not null and e.pieces > 0
group by e.batch_id, e.location_id;

-- ---------------------------------------------------------------------------
-- location_reconciliation: the same function plus an `opened` column (sealed packs opened in the
-- period). Opening a pack takes it off the shelf in the pack count, so closing stays equal to
-- v_quantity_balance. Piece events have quantity 0, so none of the other columns move.
-- Return type changes (a new column), so the function is dropped and recreated.
-- ---------------------------------------------------------------------------
drop function consumables.location_reconciliation(timestamptz, timestamptz);

create function consumables.location_reconciliation(p_from timestamptz, p_to timestamptz)
returns table (
  location_id uuid,
  location_name text,
  item_type_id uuid,
  item_name text,
  tracking_mode consumables.tracking_mode,
  opening integer,
  stocked integer,
  received integer,
  found integer,
  dispatched integer,
  issued integer,
  returned_used integer,
  restocked integer,
  voided_or_wasted integer,
  missing integer,
  closing integer,
  on_hand_now integer,
  actual_in_stock integer,
  unaccounted integer,
  opened integer
)
language sql
stable
as $$
  with deltas as (
    select
      e.location_id,
      it.id as item_type_id,
      e.type,
      e.quantity,
      e.recorded_at,
      case
        when e.type in ('STOCKED', 'RECEIVED', 'FOUND', 'RETURNED_UNUSED', 'ADJUSTED') then e.quantity
        when e.type in ('DISPATCHED', 'ISSUED', 'OPENED') then -e.quantity
        when e.type = 'VOIDED' and e.from_state = 'IN_STOCK' then -e.quantity
        when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
        else 0
      end as delta
    from consumables.events e
    join consumables.batches b on b.id = e.batch_id
    join consumables.item_types it on it.id = b.item_type_id
    where e.batch_id is not null
  ),
  agg as (
    select
      d.location_id,
      d.item_type_id,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_from), 0) as opening,
      coalesce(sum(d.quantity) filter (where d.type = 'STOCKED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as stocked,
      coalesce(sum(d.quantity) filter (where d.type = 'RECEIVED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as received,
      coalesce(sum(d.quantity) filter (where d.type = 'FOUND' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as found,
      coalesce(sum(d.quantity) filter (where d.type = 'DISPATCHED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as dispatched,
      coalesce(sum(d.quantity) filter (where d.type = 'ISSUED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as issued,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as returned_used,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED_UNUSED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as restocked,
      coalesce(sum(d.quantity) filter (where d.type in ('VOIDED', 'WASTED') and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as voided_or_wasted,
      coalesce(sum(d.quantity) filter (where d.type = 'MISSING_IN_TRANSIT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as missing,
      coalesce(sum(d.quantity) filter (where d.type = 'OPENED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as opened,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_to), 0) as closing,
      coalesce(sum(d.delta), 0) as on_hand_now
    from deltas d
    group by d.location_id, d.item_type_id
  ),
  actual as (
    select u.current_location_id as location_id, u.item_type_id, count(*)::integer as n
    from consumables.units u
    where u.state = 'IN_STOCK'
    group by u.current_location_id, u.item_type_id
  )
  select
    a.location_id,
    l.name,
    a.item_type_id,
    it.name,
    it.tracking_mode,
    a.opening::integer,
    a.stocked::integer,
    a.received::integer,
    a.found::integer,
    a.dispatched::integer,
    a.issued::integer,
    a.returned_used::integer,
    a.restocked::integer,
    a.voided_or_wasted::integer,
    a.missing::integer,
    a.closing::integer,
    a.on_hand_now::integer,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) end,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) - a.on_hand_now::integer end,
    a.opened::integer
  from agg a
  join consumables.locations l on l.id = a.location_id
  join consumables.item_types it on it.id = a.item_type_id
  left join actual ac on ac.location_id = a.location_id and ac.item_type_id = a.item_type_id
  order by l.name, it.name
$$;
;

-- ===== 20261013000100_stock_count_pieces.sql =====
-- Stock counts can now count loose pieces as well as sealed packs.
--
-- Until now a count covered sealed packs only (v_quantity_balance). A location can also hold loose pieces of a
-- batch (v_loose_pieces: an opened pack, or pieces received in a transfer counted in pieces). Those could never
-- be counted, so a batch that held only loose pieces did not appear on the count sheet at all.
--
-- A count line now carries two independent figures, each optional:
--   * sealed packs: counted_quantity / expected_quantity (counted_quantity is now nullable: null = packs not counted)
--   * loose pieces: counted_pieces / expected_pieces     (counted_pieces is nullable: null = pieces not counted)
-- At least one of the two must be counted. Each figure has its own variance, its own reason and its own
-- ADJUSTED event when it is posted.
--
-- Posting a piece variance: an ADJUSTED event with quantity 0 and pieces = the size of the variance. events.pieces
-- cannot be negative, so the direction travels in the payload (piecesDirection = 'ADD' | 'REMOVE') and
-- v_loose_pieces reads it. Piece events have quantity 0, so v_quantity_balance and the reconciliation report
-- are not affected.

alter table consumables.stock_count_lines
  alter column counted_quantity drop not null;

alter table consumables.stock_count_lines
  add column counted_pieces integer check (counted_pieces is null or (counted_pieces >= 0 and counted_pieces <= 10000000)),
  add column expected_pieces integer not null default 0,
  add column pieces_reason_code text,
  add column pieces_note text,
  add column pieces_adjustment_event_id uuid references consumables.events (id),
  add constraint stock_count_lines_something_counted check (counted_quantity is not null or counted_pieces is not null);

-- v_loose_pieces: same columns as before. The only change is that an ADJUSTED event (a stock count correction)
-- adds pieces, or removes them when its payload says REMOVE.
create or replace view consumables.v_loose_pieces with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type in ('OPENED', 'RECEIVED', 'FOUND') then e.pieces
      when e.type = 'DISPATCHED' then -e.pieces
      when e.type = 'ADJUSTED' and coalesce(e.payload ->> 'piecesDirection', '') = 'REMOVE' then -e.pieces
      when e.type = 'ADJUSTED' then e.pieces
      else 0
    end
  )::int as loose
from consumables.events e
where e.unit_id is null and e.batch_id is not null and e.pieces > 0
group by e.batch_id, e.location_id;
;

-- ===== 20261013000200_issue_pieces.sql =====
-- Issue for a test can now take loose pieces from a pack item.
--
-- A pack item (unit "Pack", pack size above 1) can be issued in pieces, the same way a transfer can already send
-- pieces: loose pieces are used first, and only when they run out is a sealed pack opened (an OPENED event, which
-- takes one sealed pack off v_quantity_balance and adds its pieces to the loose ones). The pieces themselves then
-- leave as an ISSUED event with quantity 0 and pieces > 0, so every existing sum over quantity ignores it.
--
-- Two changes make that work:
--   * v_loose_pieces: an ISSUED event now takes its pieces off the loose balance (before, only DISPATCHED did, so an
--     issue of pieces would never have reduced the loose count).
--   * links.in_pieces: says a link's quantity is loose pieces rather than the item's own unit, the same flag
--     transfer_items and stock_request_lines already carry. links.quantity stays > 0 (it holds the number of pieces).
--
-- Nothing changes for existing data: the flag defaults to false, and no existing ISSUED event has pieces.

alter table consumables.links
  add column in_pieces boolean not null default false,
  add constraint links_pieces_bulk_only check (not in_pieces or unit_id is null);

-- v_loose_pieces: same columns as before. The only change is the ISSUED line.
create or replace view consumables.v_loose_pieces with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type in ('OPENED', 'RECEIVED', 'FOUND') then e.pieces
      when e.type in ('DISPATCHED', 'ISSUED') then -e.pieces
      when e.type = 'ADJUSTED' and coalesce(e.payload ->> 'piecesDirection', '') = 'REMOVE' then -e.pieces
      when e.type = 'ADJUSTED' then e.pieces
      else 0
    end
  )::int as loose
from consumables.events e
where e.unit_id is null and e.batch_id is not null and e.pieces > 0
group by e.batch_id, e.location_id;
;

-- ===== 20261015000100_bench_supply.sql =====
-- Bench supplies: a flag on item types for shared supplies that are not used up one test or one patient at a time.
--
-- Cotton wool (a roll), gloves, markers, sample stickers and the like serve many patients. They are sent to the
-- lab with a transfer and counted down in stock counts. They are not listed against a test, offered in the
-- extension's "items used" list, or issued on the Issue for test screen, so they are never tied to one patient.
--
-- The flag blocks nothing on stock: transfers, receiving, issuing in bulk and counting work as before.
--
-- The items below are flagged once here (the seed script sets the same on a fresh database). Slides and cover
-- slips are left unflagged until the lab says whether they are per test or shared. Tick or untick "Bench supply"
-- on the item type to change any of them.
--
-- Any bench item already listed against a test is removed from that list, so the rule holds for data entered
-- before this change. Saving a test's items never touches stock.

alter table consumables.item_types
  add column bench_supply boolean not null default false;

update consumables.item_types
  set bench_supply = true
  where code in (
    'COTTON-WOOL-500G', 'STICKER-SAMPLE', 'MARKER-SAMPLE', 'TOURNIQUET', 'SPIRIT-METHYL-2L',
    'GLOVES-LATEX', 'MASK-FACE', 'BAG-ZIPLOCK', 'PIPETTE-PASTEUR', 'TIP-MICROPIPETTE', 'TUBE-ROHREN',
    'ANTI-A', 'ANTI-B', 'ANTI-D', 'AHG'
  );

delete from consumables.test_standard_items
  where item_type_id in (select id from consumables.item_types where bench_supply);
;

-- ===== 20261015000200_lab_usage.sql =====
-- Used for test: what the lab used at the bench, entered by the lab with no patient ("1 pack cotton wool, 10 AHG").
--
-- It is recorded as a USED event on the ledger. The event type already exists, but until now nothing wrote it and the
-- shelf views ignored it ("counted out at issue"). Now a USED event takes stock off the shelf:
--   * quantity: whole packs or units used (v_quantity_balance)
--   * pieces:   loose pieces used (v_loose_pieces), with quantity 0, the same way a piece issue works
-- USED is deliberately NOT in v_quantity_issued_outstanding, so used stock never shows as "out" and can never be
-- returned: nobody owes the lab anything for it. The ISSUED event stays for items tied to a patient.
--
-- payload.usedOn (the day it was used, which can be earlier than the day it was entered) and payload.section (an
-- optional test or section label such as "Blood bank") live in the event payload. Neither holds personal data.
--
-- Three views and one function change, and one permission is added. Nothing changes for existing data: no USED
-- event exists yet.

-- ---------------------------------------------------------------------------
-- v_quantity_balance: sealed packs. The only change is the USED line.
-- ---------------------------------------------------------------------------
create or replace view consumables.v_quantity_balance with (security_invoker = true) as
select
  e.batch_id,
  b.code as batch_code,
  it.id as item_type_id,
  it.name as item_name,
  e.location_id,
  sum(
    case
      when e.type = 'STOCKED' then e.quantity
      when e.type = 'RECEIVED' then e.quantity
      when e.type = 'FOUND' then e.quantity
      when e.type = 'DISPATCHED' then -e.quantity
      when e.type = 'ADJUSTED' then e.quantity
      when e.type = 'ISSUED' then -e.quantity
      when e.type = 'USED' then -e.quantity
      when e.type = 'RETURNED_UNUSED' then e.quantity
      when e.type = 'OPENED' then -e.quantity
      when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
      else 0
    end
  )::int as on_hand
from consumables.events e
join consumables.batches b on b.id = e.batch_id
join consumables.item_types it on it.id = b.item_type_id
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, b.code, it.id, it.name, e.location_id;

-- ---------------------------------------------------------------------------
-- v_loose_pieces: same columns as before. The only change is that USED takes pieces off the loose balance.
-- ---------------------------------------------------------------------------
create or replace view consumables.v_loose_pieces with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type in ('OPENED', 'RECEIVED', 'FOUND') then e.pieces
      when e.type in ('DISPATCHED', 'ISSUED', 'USED') then -e.pieces
      when e.type = 'ADJUSTED' and coalesce(e.payload ->> 'piecesDirection', '') = 'REMOVE' then -e.pieces
      when e.type = 'ADJUSTED' then e.pieces
      else 0
    end
  )::int as loose
from consumables.events e
where e.unit_id is null and e.batch_id is not null and e.pieces > 0
group by e.batch_id, e.location_id;

-- ---------------------------------------------------------------------------
-- location_reconciliation: the same function plus a `used` column (stock used at the bench in the period). USED
-- takes stock off the shelf, so closing stays equal to v_quantity_balance. Return type changes (a new column), so
-- the function is dropped and recreated. Piece events have quantity 0, so a piece-only entry moves no other column.
-- ---------------------------------------------------------------------------
drop function consumables.location_reconciliation(timestamptz, timestamptz);

create function consumables.location_reconciliation(p_from timestamptz, p_to timestamptz)
returns table (
  location_id uuid,
  location_name text,
  item_type_id uuid,
  item_name text,
  tracking_mode consumables.tracking_mode,
  opening integer,
  stocked integer,
  received integer,
  found integer,
  dispatched integer,
  issued integer,
  returned_used integer,
  restocked integer,
  voided_or_wasted integer,
  missing integer,
  closing integer,
  on_hand_now integer,
  actual_in_stock integer,
  unaccounted integer,
  opened integer,
  used integer
)
language sql
stable
as $$
  with deltas as (
    select
      e.location_id,
      it.id as item_type_id,
      e.type,
      e.quantity,
      e.recorded_at,
      case
        when e.type in ('STOCKED', 'RECEIVED', 'FOUND', 'RETURNED_UNUSED', 'ADJUSTED') then e.quantity
        when e.type in ('DISPATCHED', 'ISSUED', 'USED', 'OPENED') then -e.quantity
        when e.type = 'VOIDED' and e.from_state = 'IN_STOCK' then -e.quantity
        when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
        else 0
      end as delta
    from consumables.events e
    join consumables.batches b on b.id = e.batch_id
    join consumables.item_types it on it.id = b.item_type_id
    where e.batch_id is not null
  ),
  agg as (
    select
      d.location_id,
      d.item_type_id,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_from), 0) as opening,
      coalesce(sum(d.quantity) filter (where d.type = 'STOCKED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as stocked,
      coalesce(sum(d.quantity) filter (where d.type = 'RECEIVED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as received,
      coalesce(sum(d.quantity) filter (where d.type = 'FOUND' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as found,
      coalesce(sum(d.quantity) filter (where d.type = 'DISPATCHED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as dispatched,
      coalesce(sum(d.quantity) filter (where d.type = 'ISSUED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as issued,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as returned_used,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED_UNUSED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as restocked,
      coalesce(sum(d.quantity) filter (where d.type in ('VOIDED', 'WASTED') and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as voided_or_wasted,
      coalesce(sum(d.quantity) filter (where d.type = 'MISSING_IN_TRANSIT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as missing,
      coalesce(sum(d.quantity) filter (where d.type = 'OPENED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as opened,
      coalesce(sum(d.quantity) filter (where d.type = 'USED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as used,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_to), 0) as closing,
      coalesce(sum(d.delta), 0) as on_hand_now
    from deltas d
    group by d.location_id, d.item_type_id
  ),
  actual as (
    select u.current_location_id as location_id, u.item_type_id, count(*)::integer as n
    from consumables.units u
    where u.state = 'IN_STOCK'
    group by u.current_location_id, u.item_type_id
  )
  select
    a.location_id,
    l.name,
    a.item_type_id,
    it.name,
    it.tracking_mode,
    a.opening::integer,
    a.stocked::integer,
    a.received::integer,
    a.found::integer,
    a.dispatched::integer,
    a.issued::integer,
    a.returned_used::integer,
    a.restocked::integer,
    a.voided_or_wasted::integer,
    a.missing::integer,
    a.closing::integer,
    a.on_hand_now::integer,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) end,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) - a.on_hand_now::integer end,
    a.opened::integer,
    a.used::integer
  from agg a
  join consumables.locations l on l.id = a.location_id
  join consumables.item_types it on it.id = a.item_type_id
  left join actual ac on ac.location_id = a.location_id and ac.item_type_id = a.item_type_id
  order by l.name, it.name
$$;

-- ---------------------------------------------------------------------------
-- A new permission: record what the lab used at the bench (the Used for test screen). It is chosen per role on
-- Admin > Roles, like every other permission.
--
-- The built-in Distributor and Supervisor roles get it, because they are who issue stock today. Custom roles do not
-- have it until an admin ticks it. ADMIN is locked, so its permissions come from the application code; it is updated
-- here only so the stored row matches. The statement is safe to run again.
-- ---------------------------------------------------------------------------
update consumables.roles
set permissions = array_append(permissions, 'record_usage')
where code in ('DISTRIBUTOR', 'SUPERVISOR', 'ADMIN')
  and not ('record_usage' = any (permissions));
;

-- ===== 20261015000300_deliveries.sql =====
-- Deliveries: one record for everything that arrives from a supplier together.
--
-- Until now every item in a delivery became its own batch with its own code, and the supplier was copied onto
-- each one, so nothing tied a delivery's batches together. A delivery is the parent: its own code, the supplier,
-- the store it was received into, who received it and when. Each item line is still a batch (own lot, expiry,
-- quantity and label), and now points at its delivery.
--
-- batches.delivery_id is nullable: batches received before this change, and single-item and Pharmacy GRN receipts
-- for now, have no delivery. Nothing that reads batches (stock, issue, transfer, counts, reports) is affected.
--
-- `reference` is free text for the supplier's invoice or delivery note number, filled in later if wanted.

create table consumables.deliveries (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  supplier text,
  location_id uuid not null references consumables.locations (id),
  reference text,
  received_by uuid not null references consumables.users (id),
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index deliveries_location_idx on consumables.deliveries (location_id, received_at);

create trigger deliveries_updated_at before update on consumables.deliveries
  for each row execute function consumables.set_updated_at();

-- Same as every other table: RLS on, no policies (server-only access).
alter table consumables.deliveries enable row level security;

alter table consumables.batches
  add column delivery_id uuid references consumables.deliveries (id);
create index batches_delivery_idx on consumables.batches (delivery_id) where delivery_id is not null;
;

-- ===== 20261015000400_pack_labels.sql =====
-- Pack labels: a barcode on every pack or roll that is received.
--
-- Packs and rolls stay QUANTITY items. The batch ledger (v_quantity_balance, v_loose_pieces) is still the only
-- authority on how much stock a location holds, and nothing that reads it changes. This table only adds an
-- identity to each physical pack, so a label can be stuck on it and scanned later.
--
-- Why a table of its own and not `units`: `units` means "a serialized bottle" all over the app (issue, transfer,
-- receive, return, stock and reports all treat a unit as something that moves between states), and the batch views
-- ignore every event that has a unit_id. A pack in `units` would be picked up by those screens as a bottle, and a
-- pack event with a unit_id would drop out of the batch balance. Here nothing reads these rows except the code that
-- prints and scans pack labels.
--
-- pieces_per_pack is the item's pack size when the pack was received (1 for a roll or a pack with no size set), and
-- pieces_remaining starts at the same number. Sending part of a pack will lower pieces_remaining; it never goes below
-- zero or above what the pack held. The ledger still carries the movement itself (an event with `pieces`), and names
-- the pack in the event payload.
--
-- location_id is where the pack was received. It is not kept in step with transfers yet; the step that sends packs by
-- scanning them will keep it current.
--
-- Existing batches get no pack rows: stock received before this change keeps its single batch label.

create table consumables.packs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  batch_id uuid not null references consumables.batches (id),
  item_type_id uuid not null references consumables.item_types (id),
  location_id uuid not null references consumables.locations (id),
  pieces_per_pack integer not null check (pieces_per_pack >= 1),
  pieces_remaining integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint packs_pieces_remaining_range check (pieces_remaining >= 0 and pieces_remaining <= pieces_per_pack)
);
create index packs_batch_idx on consumables.packs (batch_id);
create index packs_location_idx on consumables.packs (location_id);

create trigger packs_updated_at before update on consumables.packs
  for each row execute function consumables.set_updated_at();

-- Same as every other table: RLS on, no policies (server-only access).
alter table consumables.packs enable row level security;
;

-- ===== 20261015000500_transfer_item_pack.sql =====
-- Partial send by scanning a pack: a draft line can name the pack its pieces come from.
--
-- A transfer line is still one row per batch, and the batch ledger still moves the stock exactly as before. pack_id only
-- records which scanned pack the pieces were taken from, so that confirming the transfer can lower that pack's
-- pieces_remaining (see 20261015000400_pack_labels.sql). It is null for whole-pack lines, for pieces typed without
-- scanning a pack, and for every line made before this change.

alter table consumables.transfer_items
  add column pack_id uuid references consumables.packs (id);

create index transfer_items_pack_idx on consumables.transfer_items (pack_id) where pack_id is not null;
;

-- ===== 20261015000600_transfer_item_packs.sql =====
-- Whole packs on a transfer: each pack or roll that goes out is scanned, so its location follows the stock.
--
-- A whole-pack transfer line is still one row per batch (transfer_items.quantity_dispatched = number of packs) and the
-- batch ledger still moves the stock exactly as before. This table only records WHICH scanned packs make up that line,
-- so that receiving can move each pack's location (consumables.packs.location_id) to the destination.
--
-- Lines made before this change, and lines whose packs were typed rather than scanned, have no rows here. Their packs
-- keep the location they were received at.
--
-- `open` mirrors transfer_items.open: it is true from the moment a pack goes on a draft until the receipt is closed (or
-- the draft is cancelled or the line removed). The partial unique index keeps one pack on at most one open transfer,
-- the same rule bottles follow.
-- `received_at` is set when the pack's label is scanned at the receiving store.

create table consumables.transfer_item_packs (
  id uuid primary key default gen_random_uuid(),
  transfer_item_id uuid not null references consumables.transfer_items (id) on delete cascade,
  pack_id uuid not null references consumables.packs (id),
  open boolean not null default true,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  constraint transfer_item_packs_unique unique (transfer_item_id, pack_id)
);
create unique index transfer_item_packs_one_open_idx on consumables.transfer_item_packs (pack_id) where open;
create index transfer_item_packs_item_idx on consumables.transfer_item_packs (transfer_item_id);

alter table consumables.transfer_item_packs enable row level security;
;

-- ===== 20261015000700_void_reason_sample_not_adequate.sql =====
-- A returned bottle can now be voided as "Sample not adequate" (too little blood, clotted, wrong draw...).
-- The reasons are an admin-managed list; this adds one row and is safe to run twice.
insert into consumables.void_reasons (code, label)
values ('SAMPLE_NOT_ADEQUATE', 'Sample not adequate')
on conflict (code) do nothing;
;

-- ===== 20261021000100_remove_pharmacy.sql =====
-- Remove everything to do with Pharmacy.
--
-- The tracker no longer reads, imports, reconciles against or links to the EMR's Pharmacy module. The earlier
-- migrations are left as they were (they are already applied); this one undoes what they added.
--
-- What it drops:
--   views    v_pharmacy_mismatch, v_pharmacy_transfer_check
--   tables   pharmacy_reconcile_runs, pharmacy_imports (and the Pharmacy rows in sync_log)
--   columns  transfers.pharmacy_transfer_id / pharmacy_quantity / pharmacy_sync_status / quantity_mismatch_note,
--            batches.pharmacy_grn_id / pharmacy_batch_id, item_types.pharmacy_catalog_id
--   values   batch_source 'PHARMACY_GRN', locations.external_system 'PHARMACY', sync_log.kind 'PHARMACY_*'
--
-- Data this deletes: every Pharmacy import row and reconcile run, and the Pharmacy link on any transfer, batch or
-- item type. Batches received from a GRN line stay, as MANUAL batches. Locations mapped to 'PHARMACY' stay, with
-- no EMR mapping. Take a backup first if any of it might still be wanted.

-- Views first: they read pharmacy_imports and transfers.pharmacy_transfer_id.
drop view if exists consumables.v_pharmacy_transfer_check;
drop view if exists consumables.v_pharmacy_mismatch;

-- Tables. pharmacy_imports points at sync_log, so it goes before the sync_log rows do.
drop table if exists consumables.pharmacy_reconcile_runs;
drop table if exists consumables.pharmacy_imports;

-- sync_log: forget the Pharmacy imports and allow only INVESTIGATIONS again.
delete from consumables.sync_log where kind in ('PHARMACY_INVENTORY', 'PHARMACY_GRN', 'PHARMACY_TRANSFERS');
alter table consumables.sync_log drop constraint if exists sync_log_kind_check;
alter table consumables.sync_log add constraint sync_log_kind_check
  check (kind in ('INVESTIGATIONS'));

-- transfers: the link to a Pharmacy transfer and the note explaining a quantity difference against it.
alter table consumables.transfers drop constraint if exists transfers_pharmacy_pair;
alter table consumables.transfers
  drop column if exists pharmacy_transfer_id,
  drop column if exists pharmacy_quantity,
  drop column if exists pharmacy_sync_status,
  drop column if exists quantity_mismatch_note;

-- batches: the GRN link, then the 'PHARMACY_GRN' source value. Postgres cannot remove a value from an enum, so
-- the type is replaced.
drop index if exists consumables.batches_pharmacy_line_uq;
alter table consumables.batches
  drop column if exists pharmacy_grn_id,
  drop column if exists pharmacy_batch_id;

update consumables.batches set source = 'MANUAL' where source::text = 'PHARMACY_GRN';

alter type consumables.batch_source rename to batch_source_old;
create type consumables.batch_source as enum ('MANUAL');
alter table consumables.batches alter column source drop default;
alter table consumables.batches
  alter column source type consumables.batch_source using source::text::consumables.batch_source;
alter table consumables.batches alter column source set default 'MANUAL';
drop type consumables.batch_source_old;

-- item_types: the Pharmacy catalog link.
alter table consumables.item_types drop column if exists pharmacy_catalog_id;

-- locations: no 'PHARMACY' mapping any more.
update consumables.locations
set external_system = null, external_id = null
where external_system = 'PHARMACY';

alter table consumables.locations drop constraint if exists locations_external_system_check;
alter table consumables.locations add constraint locations_external_system_check
  check (external_system in ('LAB_DESTINATION', 'WARD'));
;

-- ===== 20261023000100_work_location.sql =====
-- The location a supervisor or admin is working at, set once from the app bar and used on every page.
--
-- Only people allowed to work at any location (the work_any_location permission) can choose it; everyone else
-- always works at their home location, so for them this column is never read. Null means "my home location".
-- It is stored here rather than in the browser so the Chrome extension, which signs in with a token and has no
-- cookie, and every tab and device agree on where the person is working.

alter table consumables.users
  add column work_location_id uuid references consumables.locations (id);
;

-- ===== 20261026000100_cartons.sql =====
-- Cartons: a barcode on every carton, and parent links from bottle to pack to carton to delivery.
--
-- Level structure of a delivery (each level has its own barcode):
--
--   DV  delivery   consumables.deliveries   (already existed)
--   CN  carton     consumables.cartons      (new)
--   PK  pack       consumables.packs        (already existed for pack and roll items; now also for bottles in packs)
--   CT  item       consumables.units        (already existed: one per bottle, tube or blood bag)
--
-- Every link is nullable: stock received before this change, and stock received by the piece, has no carton or pack
-- above it. A batch (one item line of a delivery) keeps its own BT label and still points at the delivery.
--
-- Like packs, cartons and the new links give identity and containment only. The batch ledger (events,
-- v_quantity_balance, v_loose_pieces) is still the only authority on how much stock a location holds, and nothing that
-- reads it changes.
--
-- packs.pieces_per_pack and pieces_remaining mean "sealed" for QUANTITY items. For a pack of bottles (SERIAL) the
-- bottles in `units` are the truth: pieces_remaining is written once at receipt and never maintained.
--
-- item_types.packs_per_carton is the number of packs (bags, rolls, bottles) in one carton as delivered. With
-- pack_size (pieces per pack) it lets a delivery be counted in cartons. Null means the item has no carton size.

alter table consumables.item_types
  add column packs_per_carton integer
    check (packs_per_carton is null or packs_per_carton >= 1);

create table consumables.cartons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  batch_id uuid not null references consumables.batches (id),
  item_type_id uuid not null references consumables.item_types (id),
  -- The delivery the batch arrived in, copied here so "everything in this delivery" needs no join through batches.
  delivery_id uuid references consumables.deliveries (id),
  -- Where the carton was received. Not kept in step with transfers yet; the scanning step will.
  location_id uuid not null references consumables.locations (id),
  -- What the carton held when it was received: packs, or the items themselves when the item has no pack level.
  packs_count integer not null check (packs_count >= 1),
  pieces_count integer not null check (pieces_count >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index cartons_batch_idx on consumables.cartons (batch_id);
create index cartons_delivery_idx on consumables.cartons (delivery_id) where delivery_id is not null;
create index cartons_location_idx on consumables.cartons (location_id);

create trigger cartons_updated_at before update on consumables.cartons
  for each row execute function consumables.set_updated_at();

-- Same as every other table: RLS on, no policies (server-only access).
alter table consumables.cartons enable row level security;

alter table consumables.packs
  add column carton_id uuid references consumables.cartons (id);
create index packs_carton_idx on consumables.packs (carton_id) where carton_id is not null;

-- A bottle points at its pack and, for "everything in this carton" lookups, at its carton too. A bottle in a carton
-- with no pack level (a carton of 6 bottles) has a carton and no pack.
alter table consumables.units
  add column pack_id uuid references consumables.packs (id),
  add column carton_id uuid references consumables.cartons (id);
create index units_pack_idx on consumables.units (pack_id) where pack_id is not null;
create index units_carton_idx on consumables.units (carton_id) where carton_id is not null;
;

-- ===== 20261026000200_hospital_list_sizes.sql =====
-- The hospital store's confirmed pack and carton sizes (handwritten list, 2026-10-25), and the items it separates.
--
-- Rules for this file:
--  - Items that are on the store's list take its names where the list splits them (blood bag 450 ml and 250 ml, yellow
--    and blue pipette tips, small and big ziploc) and its sizes (pieces per pack, packs per carton).
--  - Items that are NOT on the list are left exactly as they are (tourniquets, Rohren tubes, Pasture pipettes, and the
--    21G/23G split of the vacutainer needles, which both take the list's single "Vacutainer needle" sizes).
--  - A size an admin has already confirmed is never overwritten, and a pack size is not changed once any loose piece
--    of that item has moved (it would silently change old balances; see updateItemType in catalog.service.ts).
--    packs_per_carton is new, so it is always filled in.
--  - Sizes that were hard to read on the list stay marked "unconfirmed": blood bags (100 per pack looks high), blue
--    pipette tips (the bag count looks crossed out) and cover slips (the pack count is scribbled over).
--  - Names are only changed while they still read as the seed wrote them, so an edit made on the Item types screen
--    survives. Re-running the file changes nothing.
--  - New items are unrestricted (allowed_service_roles null) except the blood bag, which stays with the blood bank.
--
-- Needs 20261026000100_cartons.sql (item_types.packs_per_carton).

-- ---------------------------------------------------------------------------
-- Items the list separates or adds
-- ---------------------------------------------------------------------------
update consumables.item_types set name = 'Blood bag 450 ml'         where code = 'BAG-BLOOD'        and name = 'Blood bag';
update consumables.item_types set name = 'Yellow pipette tips'      where code = 'TIP-MICROPIPETTE' and name = 'Micropipette tips';
update consumables.item_types set name = 'Small ziploc (envelope)'  where code = 'BAG-ZIPLOCK'      and name = 'Zip-lock bags';

insert into consumables.item_types
  (code, name, category, tracking_mode, container_type, unit_of_measure, pack_size, pack_size_confirmed, packs_per_carton, allowed_service_roles, cold_storage, bench_supply)
values
  ('BAG-BLOOD-250',     'Blood bag 250 ml',             'BLOOD_BANK',   'SERIAL',   null, 'Pieces', 100,  false, 20,   array['BLOOD_BANK'], false, false),
  ('TIP-PIPETTE-BLUE',  'Blue pipette tips',            'LAB_SUPPLY',   'QUANTITY', null, 'Pack',   500,  false, 50,   null,             false, true),
  ('BAG-ZIPLOCK-BIG',   'Big ziploc (envelope)',        'LAB_SUPPLY',   'QUANTITY', null, 'Pack',   100,  true,  null, null,             false, true),
  ('STRIP-PREGNANCY',   'Pregnancy strip',              'REAGENT',      'QUANTITY', null, 'Pack',   50,   true,  null, null,             false, false),
  ('STRIP-URINALYSIS',  'Urinalysis strip (Combi 10)',  'REAGENT',      'QUANTITY', null, 'Pieces', 1,    true,  6,    null,             false, false),
  ('PLASTER-ROUND-BOIL','Round boil plaster',           'PHLEBOTOMY',   'QUANTITY', null, 'Pack',   100,  true,  100,  null,             false, false)
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------
-- Sizes from the list: pieces per pack, packs per carton (null = the list gives no carton count)
-- ---------------------------------------------------------------------------
with sizes (code, pack_size, packs_per_carton, confirmed) as (
  values
    ('BAG-BLOOD',          100,  20,   false),
    ('BAG-BLOOD-250',      100,  20,   false),
    ('GLOVES-LATEX',       100,  10,   true),
    ('CONT-URINE-30ML',    25,   16,   true),
    ('CONT-STOOL-30ML',    50,   8,    true),
    ('NEEDLE-BUTTERFLY',   100,  10,   true),
    ('SWAB-ALCOHOL',       100,  100,  true),
    ('SWAB-STICK',         100,  null, true),
    ('SLIDE-FROSTED',      50,   null, true),
    ('COVERSLIP',          100,  null, false),
    ('NEEDLE-VAC-21G',     100,  50,   true),
    ('NEEDLE-VAC-23G',     100,  50,   true),
    ('TIP-MICROPIPETTE',   1000, 50,   true),
    ('TIP-PIPETTE-BLUE',   500,  50,   false),
    ('STRIP-PREGNANCY',    50,   null, true),
    ('STRIP-HBV',          50,   null, true),
    ('STRIP-HCV',          50,   null, true),
    ('KIT-HIV-DETERMINE',  100,  null, true),
    ('STRIP-VDRL',         50,   null, true),
    ('PLASTER-ROUND-BOIL', 100,  100,  true),
    ('PLASTER-ADHESIVE',   100,  100,  true),
    ('MARKER-SAMPLE',      12,   null, true),
    ('TUBE-ESR',           100,  null, true),
    ('TUBE-PLAIN-5ML',     100,  18,   true),
    ('TUBE-EDTA-4ML',      100,  10,   true),
    ('TUBE-GEL-9ML',       100,  10,   true),
    ('TUBE-FLUORIDE-4ML',  100,  10,   true),
    ('TUBE-CITRATE-4ML',   100,  12,   true),
    ('SPIRIT-METHYL-2L',   1,    6,    true),
    ('STRIP-URINALYSIS',   1,    6,    true),
    ('MASK-FACE',          50,   null, true),
    ('COTTON-WOOL-500G',   1,    20,   true),
    ('CRYOVIAL-2ML',       500,  null, true),
    ('ANTI-A',             10,   null, true),
    ('ANTI-B',             10,   null, true),
    ('ANTI-D',             10,   null, true),
    ('AHG',                10,   null, true),
    ('BAG-ZIPLOCK',        100,  null, true),
    ('BAG-ZIPLOCK-BIG',    100,  null, true)
),
-- Item types where a loose piece has already moved: their pack size is fixed.
locked as (
  select distinct b.item_type_id
  from consumables.events e
  join consumables.batches b on b.id = e.batch_id
  where e.pieces > 0
)
update consumables.item_types it
set packs_per_carton = coalesce(s.packs_per_carton, it.packs_per_carton),
    pack_size = case
      when it.pack_size_confirmed or it.id in (select item_type_id from locked) then it.pack_size
      else s.pack_size
    end,
    pack_size_confirmed = it.pack_size_confirmed
      or (s.confirmed and it.id not in (select item_type_id from locked))
from sizes s
where it.code = s.code;
;

-- ===== 20261027000100_item_label_codes.sql =====
-- Item label codes: a bottle's serial starts with a two-letter code for its item, so the label says what it is.
--
--   PT07D81GN8D   a plain tube       (PT = plain tube)
--   ED4K2M9QXR1   an EDTA tube       (ED = EDTA)
--
-- Only bottles (units) use it. Cartons, packs, batches and deliveries keep CN, PK, BT and DV, so a scan of those
-- still says which level it is and the bottle's own page says everything else. Bottles made before this have a CT
-- prefix and stay valid: nothing is relabelled.
--
-- The code is two letters from the serial alphabet (no I, L, O or U, which read as other characters), and never one
-- of the prefixes that already mean something. It is only used for serial items; others keep it null. An item without
-- one is given a suggested code the first time bottles are made for it (see stock-in.service.ts), and an admin can
-- set it before that or change it until bottles with that code exist.

alter table consumables.item_types
  add column label_code text
    check (
      label_code is null
      or (label_code ~ '^[ABCDEFGHJKMNPQRSTVWXYZ]{2}$' and label_code not in ('CT', 'BT', 'DV', 'PK', 'CN'))
    );

-- Two items can never share a code, or a label would not say which item it is.
create unique index item_types_label_code_key on consumables.item_types (label_code) where label_code is not null;
;

-- ===== 20261027000200_pack_label_printed.sql =====
-- Which pack labels have been printed. A pack label counts as printed when its PDF or printer job is produced
-- (the preview does not count), so the store can see at a glance which packs still need a label stuck on.
--
--   label_printed_at   when it was last printed; null means it never has been
--   label_print_count  how many times, so a reprint is visible
--
-- Packs that exist today start as not printed. Nothing else reads these columns: they are a checklist, not a record
-- the ledger depends on.

alter table consumables.packs
  add column label_printed_at timestamptz,
  add column label_print_count integer not null default 0 check (label_print_count >= 0);
;

-- ===== 20261028000100_carton_pack_parts.sql =====
-- Carton parts and pack parts: the same lettering as batch parts, one level down each time.
--
--   batch  -> split by cartons: send one carton of a two-carton batch and it is part A, the other part B.
--   carton -> split by packs:   send one pack from an 18-pack carton and the carton has a part A, and so on to R.
--   pack   -> split by bottles: send a few bottles from a pack of 100 and the pack has a part A, and so on.
--
-- Rules (the same as transfer_batch_parts, see 20261007000700_transfer_batch_parts.sql):
--   * The letter is assigned when the transfer is CONFIRMED (dispatched), never on a draft, so a cancelled draft
--     never uses up a letter.
--   * A carton or pack only gets a letter when the transfer takes PART of it. One that goes whole is not split, so it
--     has no part; the level above it (carton or batch) carries the letter instead.
--   * The service locks the carton and pack rows before assigning, so two simultaneous dispatches cannot both get the
--     same letter. The unique constraints below are the backstop.
--   * Letters run A..Z, then AA, AB, ... (spreadsheet style).
--
-- No backfill: transfers dispatched before this existed keep their batch part only.
--
-- Same rules as the other tables: server-only access, RLS on with no policies.

create table consumables.transfer_carton_parts (
  id uuid primary key default gen_random_uuid(),
  carton_id uuid not null references consumables.cartons (id),
  transfer_id uuid not null references consumables.transfers (id) on delete restrict,
  part_letter text not null check (part_letter ~ '^[A-Z]{1,3}$'),
  created_at timestamptz not null default now(),
  constraint transfer_carton_parts_carton_letter_uq unique (carton_id, part_letter),
  constraint transfer_carton_parts_carton_transfer_uq unique (carton_id, transfer_id)
);
create index transfer_carton_parts_transfer_idx on consumables.transfer_carton_parts (transfer_id);

alter table consumables.transfer_carton_parts enable row level security;

create table consumables.transfer_pack_parts (
  id uuid primary key default gen_random_uuid(),
  pack_id uuid not null references consumables.packs (id),
  transfer_id uuid not null references consumables.transfers (id) on delete restrict,
  part_letter text not null check (part_letter ~ '^[A-Z]{1,3}$'),
  created_at timestamptz not null default now(),
  constraint transfer_pack_parts_pack_letter_uq unique (pack_id, part_letter),
  constraint transfer_pack_parts_pack_transfer_uq unique (pack_id, transfer_id)
);
create index transfer_pack_parts_transfer_idx on consumables.transfer_pack_parts (transfer_id);

alter table consumables.transfer_pack_parts enable row level security;
;

-- ===== 20261028000200_tests_per_unit.sql =====
-- Tests per container: how many tests one container of a reagent covers (100 litres of formalin = 100 tests).
--
-- Null means the item is not counted in tests. When it is set, the application also keeps pack_size equal to it, so a
-- container opened at the bench adds that many "pieces" (one piece is one test) to the loose balance and every test
-- recorded under Used for test takes one piece off, with the same ledger events and views a pack item already uses.
-- The ledger and the views do not change. Existing items are untouched.

alter table consumables.item_types
  add column if not exists tests_per_unit integer
  check (tests_per_unit is null or (tests_per_unit >= 1 and tests_per_unit <= 100000));
;

-- ===== 20261103000100_conversions.sql =====
-- Conversions: a lab turns stock it holds into a different item (concentrated formalin into a dilute working solution).
--
-- The input leaves the shelf and the output arrives on it in one transaction, and the two are linked so a dilute
-- bottle can be traced back to the concentrate batch it came from.
--
-- How it fits the ledger (same approach as loose pieces and USED):
--   * Two new event types. CONVERTED_OUT takes the input off the shelf, CONVERTED_IN puts the output on it (against a
--     new batch for the output item). Both follow the existing quantity / pieces split: whole units in `quantity`,
--     loose pieces in `pieces` with quantity 0. Taking 200 mL from a sealed 1 L pack is an OPENED event (-1 sealed,
--     +1000 loose) followed by a CONVERTED_OUT of 200 pieces, exactly as Used for test does it.
--   * v_quantity_balance, v_loose_pieces and location_reconciliation learn the two types, so the shelf figures, stock
--     counts and the reconciliation report stay correct. The dashboard keeps its own copy of these sums in
--     dashboard.service.ts; that is updated in the same change.
--   * CONVERTED_OUT is deliberately NOT in v_quantity_issued_outstanding (nothing is owed back) and is not "used":
--     the used figures on the dashboard and Stock here do not count it.
--
-- Tables:
--   * conversion_recipes: what an admin defines once. One input item, one output item, a fixed ratio, a shelf life.
--       input_amount : output_amount is the ratio, in the measure each item is counted in at the bench (a pack item or
--       a reagent counted in tests is counted in loose pieces, anything else in its own unit). 1 : 10 means every 1 mL
--       of concentrate makes 10 mL of the working solution. The service refuses an input that would not give a whole
--       number of output units.
--   * conversions: one row per conversion (who, where, when, which recipe).
--   * conversion_lines: the batches taken (INPUT, one line per batch drawn, earliest expiry first) and the batch made
--       (OUTPUT), each pointing at its ledger event.
--
-- Nothing changes for existing data: no CONVERTED event exists yet. A conversion cannot be voided yet; that comes
-- with its own migration.

-- ---------------------------------------------------------------------------
-- events: allow the two new types. The list is the one from 20261012000200_loose_pieces.sql plus the new ones.
-- ---------------------------------------------------------------------------
alter table consumables.events drop constraint if exists events_type_check;
alter table consumables.events
  add constraint events_type_check check (type in (
    'STOCKED', 'DISPATCHED', 'RECEIVED', 'ISSUED', 'USED', 'RETURNED', 'RETURNED_UNUSED',
    'VOIDED', 'WASTED', 'ADJUSTED', 'MISSING_IN_TRANSIT', 'FOUND', 'WRITTEN_OFF', 'OPENED',
    'CONVERTED_OUT', 'CONVERTED_IN'
  ));

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table consumables.conversion_recipes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  input_item_type_id uuid not null references consumables.item_types (id),
  output_item_type_id uuid not null references consumables.item_types (id),
  input_amount integer not null check (input_amount >= 1),
  output_amount integer not null check (output_amount >= 1),
  -- Days from the day of conversion until the output expires. Null means the output does not expire.
  shelf_life_days integer check (shelf_life_days is null or shelf_life_days >= 1),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint conversion_recipes_different_items check (input_item_type_id <> output_item_type_id)
);
create index conversion_recipes_input_idx on consumables.conversion_recipes (input_item_type_id);

create trigger conversion_recipes_updated_at before update on consumables.conversion_recipes
  for each row execute function consumables.set_updated_at();

create table consumables.conversions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  recipe_id uuid not null references consumables.conversion_recipes (id),
  location_id uuid not null references consumables.locations (id),
  converted_by uuid not null references consumables.users (id),
  converted_at timestamptz not null default now(),
  note text,
  created_at timestamptz not null default now()
);
create index conversions_location_idx on consumables.conversions (location_id, converted_at desc);
create index conversions_recipe_idx on consumables.conversions (recipe_id);

create table consumables.conversion_lines (
  id uuid primary key default gen_random_uuid(),
  conversion_id uuid not null references consumables.conversions (id),
  direction text not null check (direction in ('INPUT', 'OUTPUT')),
  item_type_id uuid not null references consumables.item_types (id),
  batch_id uuid not null references consumables.batches (id),
  -- In loose pieces when in_pieces, otherwise in the item's own unit.
  quantity integer not null check (quantity >= 1),
  in_pieces boolean not null default false,
  -- The CONVERTED_OUT (INPUT line) or CONVERTED_IN (OUTPUT line) event that moved the stock.
  event_id uuid not null unique references consumables.events (id),
  created_at timestamptz not null default now()
);
create index conversion_lines_conversion_idx on consumables.conversion_lines (conversion_id);
create index conversion_lines_batch_idx on consumables.conversion_lines (batch_id);

-- Same as every other table: RLS on, no policies (server-only access).
alter table consumables.conversion_recipes enable row level security;
alter table consumables.conversions enable row level security;
alter table consumables.conversion_lines enable row level security;

-- ---------------------------------------------------------------------------
-- v_quantity_balance: sealed packs and whole units. The only change is the two CONVERTED lines.
-- ---------------------------------------------------------------------------
create or replace view consumables.v_quantity_balance with (security_invoker = true) as
select
  e.batch_id,
  b.code as batch_code,
  it.id as item_type_id,
  it.name as item_name,
  e.location_id,
  sum(
    case
      when e.type = 'STOCKED' then e.quantity
      when e.type = 'RECEIVED' then e.quantity
      when e.type = 'FOUND' then e.quantity
      when e.type = 'DISPATCHED' then -e.quantity
      when e.type = 'ADJUSTED' then e.quantity
      when e.type = 'ISSUED' then -e.quantity
      when e.type = 'USED' then -e.quantity
      when e.type = 'CONVERTED_OUT' then -e.quantity
      when e.type = 'CONVERTED_IN' then e.quantity
      when e.type = 'RETURNED_UNUSED' then e.quantity
      when e.type = 'OPENED' then -e.quantity
      when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
      else 0
    end
  )::int as on_hand
from consumables.events e
join consumables.batches b on b.id = e.batch_id
join consumables.item_types it on it.id = b.item_type_id
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, b.code, it.id, it.name, e.location_id;

-- ---------------------------------------------------------------------------
-- v_loose_pieces: same columns as before. CONVERTED_IN adds pieces, CONVERTED_OUT takes them off.
-- ---------------------------------------------------------------------------
create or replace view consumables.v_loose_pieces with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type in ('OPENED', 'RECEIVED', 'FOUND', 'CONVERTED_IN') then e.pieces
      when e.type in ('DISPATCHED', 'ISSUED', 'USED', 'CONVERTED_OUT') then -e.pieces
      when e.type = 'ADJUSTED' and coalesce(e.payload ->> 'piecesDirection', '') = 'REMOVE' then -e.pieces
      when e.type = 'ADJUSTED' then e.pieces
      else 0
    end
  )::int as loose
from consumables.events e
where e.unit_id is null and e.batch_id is not null and e.pieces > 0
group by e.batch_id, e.location_id;

-- ---------------------------------------------------------------------------
-- location_reconciliation: the same function plus `converted_out` and `converted_in` columns (stock taken into and
-- made by conversions in the period). Both move the shelf, so closing stays equal to v_quantity_balance. Return type
-- changes (new columns), so the function is dropped and recreated. The report reads it with select *, so the extra
-- columns break nothing.
-- ---------------------------------------------------------------------------
drop function consumables.location_reconciliation(timestamptz, timestamptz);

create function consumables.location_reconciliation(p_from timestamptz, p_to timestamptz)
returns table (
  location_id uuid,
  location_name text,
  item_type_id uuid,
  item_name text,
  tracking_mode consumables.tracking_mode,
  opening integer,
  stocked integer,
  received integer,
  found integer,
  dispatched integer,
  issued integer,
  returned_used integer,
  restocked integer,
  voided_or_wasted integer,
  missing integer,
  closing integer,
  on_hand_now integer,
  actual_in_stock integer,
  unaccounted integer,
  opened integer,
  used integer,
  converted_out integer,
  converted_in integer
)
language sql
stable
as $$
  with deltas as (
    select
      e.location_id,
      it.id as item_type_id,
      e.type,
      e.quantity,
      e.recorded_at,
      case
        when e.type in ('STOCKED', 'RECEIVED', 'FOUND', 'RETURNED_UNUSED', 'ADJUSTED', 'CONVERTED_IN') then e.quantity
        when e.type in ('DISPATCHED', 'ISSUED', 'USED', 'OPENED', 'CONVERTED_OUT') then -e.quantity
        when e.type = 'VOIDED' and e.from_state = 'IN_STOCK' then -e.quantity
        when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
        else 0
      end as delta
    from consumables.events e
    join consumables.batches b on b.id = e.batch_id
    join consumables.item_types it on it.id = b.item_type_id
    where e.batch_id is not null
  ),
  agg as (
    select
      d.location_id,
      d.item_type_id,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_from), 0) as opening,
      coalesce(sum(d.quantity) filter (where d.type = 'STOCKED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as stocked,
      coalesce(sum(d.quantity) filter (where d.type = 'RECEIVED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as received,
      coalesce(sum(d.quantity) filter (where d.type = 'FOUND' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as found,
      coalesce(sum(d.quantity) filter (where d.type = 'DISPATCHED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as dispatched,
      coalesce(sum(d.quantity) filter (where d.type = 'ISSUED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as issued,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as returned_used,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED_UNUSED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as restocked,
      coalesce(sum(d.quantity) filter (where d.type in ('VOIDED', 'WASTED') and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as voided_or_wasted,
      coalesce(sum(d.quantity) filter (where d.type = 'MISSING_IN_TRANSIT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as missing,
      coalesce(sum(d.quantity) filter (where d.type = 'OPENED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as opened,
      coalesce(sum(d.quantity) filter (where d.type = 'USED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as used,
      coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_OUT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as converted_out,
      coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_IN' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as converted_in,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_to), 0) as closing,
      coalesce(sum(d.delta), 0) as on_hand_now
    from deltas d
    group by d.location_id, d.item_type_id
  ),
  actual as (
    select u.current_location_id as location_id, u.item_type_id, count(*)::integer as n
    from consumables.units u
    where u.state = 'IN_STOCK'
    group by u.current_location_id, u.item_type_id
  )
  select
    a.location_id,
    l.name,
    a.item_type_id,
    it.name,
    it.tracking_mode,
    a.opening::integer,
    a.stocked::integer,
    a.received::integer,
    a.found::integer,
    a.dispatched::integer,
    a.issued::integer,
    a.returned_used::integer,
    a.restocked::integer,
    a.voided_or_wasted::integer,
    a.missing::integer,
    a.closing::integer,
    a.on_hand_now::integer,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) end,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) - a.on_hand_now::integer end,
    a.opened::integer,
    a.used::integer,
    a.converted_out::integer,
    a.converted_in::integer
  from agg a
  join consumables.locations l on l.id = a.location_id
  join consumables.item_types it on it.id = a.item_type_id
  left join actual ac on ac.location_id = a.location_id and ac.item_type_id = a.item_type_id
  order by l.name, it.name
$$;

-- ---------------------------------------------------------------------------
-- Two new permissions, chosen per role on Admin > Roles like every other one.
--   record_conversion : do a conversion at the lab (Lab > Conversion). Built-in Distributor and Supervisor get it,
--                       because they are who record bench usage today. Custom roles do not until an admin ticks it.
--   manage_conversions: define the conversion recipes (Admin > Conversions). Admin only; ADMIN is locked, so its
--                       permissions come from the application code and is updated here only so the stored row matches.
-- Both statements are safe to run again.
-- ---------------------------------------------------------------------------
update consumables.roles
set permissions = array_append(permissions, 'record_conversion')
where code in ('DISTRIBUTOR', 'SUPERVISOR', 'ADMIN')
  and not ('record_conversion' = any (permissions));

update consumables.roles
set permissions = array_append(permissions, 'manage_conversions')
where code = 'ADMIN'
  and not ('manage_conversions' = any (permissions));
;

-- ===== 20261103000200_conversion_recipe_measure.sql =====
-- Conversion recipes: the word shown beside the amounts ("200 mL", not "200 pieces").
--
-- The ledger counts a pack item's loose pieces and an output item's own unit, and neither has a name for what one
-- piece is. The recipe carries it: measure_label is the word used for the input and output amounts on the Conversion
-- page and the recipe form. Display only; it never changes a quantity. A separate file from
-- 20261103000100_conversions.sql so that migration can stay as it was when it was applied.

alter table consumables.conversion_recipes
  add column measure_label text not null default 'pieces'
    check (length(btrim(measure_label)) between 1 and 20);
;

-- ===== 20261103000300_conversion_void.sql =====
-- Voiding a conversion. A conversion made by mistake (wrong amount, wrong recipe) is reversed with new ledger events,
-- never by deleting or editing anything: the input goes back on the shelf and the output comes off it.
--
-- Allowed only while nothing from the output batch has moved (no event on it except the CONVERTED_IN that made it),
-- so a bottle of dilute that was already used, sent or counted can never be voided out from under the people using it.
-- The rule is enforced in conversion.service.ts under a lock on the output batch; this migration gives it somewhere to
-- write.
--
-- New event types:
--   CONVERTED_OUT_VOIDED : reverses a CONVERTED_OUT. The input goes back on the shelf (whole units in `quantity`, or
--                          loose pieces in `pieces` with quantity 0, as the original did).
--   CONVERTED_IN_VOIDED  : reverses a CONVERTED_IN. The output comes off the shelf.
-- An OPENED event from the original conversion is NOT reversed: the pack stays open and its millilitres go back to
-- the loose balance, which is where they were taken from.
--
-- v_quantity_balance and v_loose_pieces count the two types. location_reconciliation keeps the same columns: its
-- converted_out and converted_in are NET of the reversals, so a voided conversion shows as nothing taken and nothing
-- made, and closing stock still equals the sum of the movements.
--
-- Tables: conversions gets voided_at / voided_by / void_reason (all set together, or all null), and each conversion
-- line gets the reversal event that undid it.

-- ---------------------------------------------------------------------------
-- events: allow the two new types. The list is the one from 20261103000100_conversions.sql plus the new ones.
-- ---------------------------------------------------------------------------
alter table consumables.events drop constraint if exists events_type_check;
alter table consumables.events
  add constraint events_type_check check (type in (
    'STOCKED', 'DISPATCHED', 'RECEIVED', 'ISSUED', 'USED', 'RETURNED', 'RETURNED_UNUSED',
    'VOIDED', 'WASTED', 'ADJUSTED', 'MISSING_IN_TRANSIT', 'FOUND', 'WRITTEN_OFF', 'OPENED',
    'CONVERTED_OUT', 'CONVERTED_IN', 'CONVERTED_OUT_VOIDED', 'CONVERTED_IN_VOIDED'
  ));

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
alter table consumables.conversions
  add column voided_at timestamptz,
  add column voided_by uuid references consumables.users (id),
  add column void_reason text,
  add constraint conversions_void_together check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (voided_at is not null and voided_by is not null and void_reason is not null)
  );

alter table consumables.conversion_lines
  add column void_event_id uuid unique references consumables.events (id);

-- ---------------------------------------------------------------------------
-- v_quantity_balance: sealed packs and whole units. The only change is the two VOIDED lines.
-- ---------------------------------------------------------------------------
create or replace view consumables.v_quantity_balance with (security_invoker = true) as
select
  e.batch_id,
  b.code as batch_code,
  it.id as item_type_id,
  it.name as item_name,
  e.location_id,
  sum(
    case
      when e.type = 'STOCKED' then e.quantity
      when e.type = 'RECEIVED' then e.quantity
      when e.type = 'FOUND' then e.quantity
      when e.type = 'DISPATCHED' then -e.quantity
      when e.type = 'ADJUSTED' then e.quantity
      when e.type = 'ISSUED' then -e.quantity
      when e.type = 'USED' then -e.quantity
      when e.type = 'CONVERTED_OUT' then -e.quantity
      when e.type = 'CONVERTED_IN' then e.quantity
      when e.type = 'CONVERTED_OUT_VOIDED' then e.quantity
      when e.type = 'CONVERTED_IN_VOIDED' then -e.quantity
      when e.type = 'RETURNED_UNUSED' then e.quantity
      when e.type = 'OPENED' then -e.quantity
      when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
      else 0
    end
  )::int as on_hand
from consumables.events e
join consumables.batches b on b.id = e.batch_id
join consumables.item_types it on it.id = b.item_type_id
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, b.code, it.id, it.name, e.location_id;

-- ---------------------------------------------------------------------------
-- v_loose_pieces: same columns as before. Reversing a CONVERTED_OUT gives its pieces back.
-- ---------------------------------------------------------------------------
create or replace view consumables.v_loose_pieces with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type in ('OPENED', 'RECEIVED', 'FOUND', 'CONVERTED_IN', 'CONVERTED_OUT_VOIDED') then e.pieces
      when e.type in ('DISPATCHED', 'ISSUED', 'USED', 'CONVERTED_OUT', 'CONVERTED_IN_VOIDED') then -e.pieces
      when e.type = 'ADJUSTED' and coalesce(e.payload ->> 'piecesDirection', '') = 'REMOVE' then -e.pieces
      when e.type = 'ADJUSTED' then e.pieces
      else 0
    end
  )::int as loose
from consumables.events e
where e.unit_id is null and e.batch_id is not null and e.pieces > 0
group by e.batch_id, e.location_id;

-- ---------------------------------------------------------------------------
-- location_reconciliation: same signature and columns as 20261103000100_conversions.sql, so `create or replace` is
-- enough. Two changes: the new types move the shelf, and converted_out / converted_in are net of the reversals.
-- ---------------------------------------------------------------------------
create or replace function consumables.location_reconciliation(p_from timestamptz, p_to timestamptz)
returns table (
  location_id uuid,
  location_name text,
  item_type_id uuid,
  item_name text,
  tracking_mode consumables.tracking_mode,
  opening integer,
  stocked integer,
  received integer,
  found integer,
  dispatched integer,
  issued integer,
  returned_used integer,
  restocked integer,
  voided_or_wasted integer,
  missing integer,
  closing integer,
  on_hand_now integer,
  actual_in_stock integer,
  unaccounted integer,
  opened integer,
  used integer,
  converted_out integer,
  converted_in integer
)
language sql
stable
as $$
  with deltas as (
    select
      e.location_id,
      it.id as item_type_id,
      e.type,
      e.quantity,
      e.recorded_at,
      case
        when e.type in ('STOCKED', 'RECEIVED', 'FOUND', 'RETURNED_UNUSED', 'ADJUSTED', 'CONVERTED_IN', 'CONVERTED_OUT_VOIDED') then e.quantity
        when e.type in ('DISPATCHED', 'ISSUED', 'USED', 'OPENED', 'CONVERTED_OUT', 'CONVERTED_IN_VOIDED') then -e.quantity
        when e.type = 'VOIDED' and e.from_state = 'IN_STOCK' then -e.quantity
        when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
        else 0
      end as delta
    from consumables.events e
    join consumables.batches b on b.id = e.batch_id
    join consumables.item_types it on it.id = b.item_type_id
    where e.batch_id is not null
  ),
  agg as (
    select
      d.location_id,
      d.item_type_id,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_from), 0) as opening,
      coalesce(sum(d.quantity) filter (where d.type = 'STOCKED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as stocked,
      coalesce(sum(d.quantity) filter (where d.type = 'RECEIVED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as received,
      coalesce(sum(d.quantity) filter (where d.type = 'FOUND' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as found,
      coalesce(sum(d.quantity) filter (where d.type = 'DISPATCHED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as dispatched,
      coalesce(sum(d.quantity) filter (where d.type = 'ISSUED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as issued,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as returned_used,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED_UNUSED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as restocked,
      coalesce(sum(d.quantity) filter (where d.type in ('VOIDED', 'WASTED') and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as voided_or_wasted,
      coalesce(sum(d.quantity) filter (where d.type = 'MISSING_IN_TRANSIT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as missing,
      coalesce(sum(d.quantity) filter (where d.type = 'OPENED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as opened,
      coalesce(sum(d.quantity) filter (where d.type = 'USED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as used,
      -- Net of reversals: a voided conversion reads as nothing taken and nothing made.
      coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_OUT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0)
        - coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_OUT_VOIDED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as converted_out,
      coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_IN' and d.recorded_at >= p_from and d.recorded_at < p_to), 0)
        - coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_IN_VOIDED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as converted_in,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_to), 0) as closing,
      coalesce(sum(d.delta), 0) as on_hand_now
    from deltas d
    group by d.location_id, d.item_type_id
  ),
  actual as (
    select u.current_location_id as location_id, u.item_type_id, count(*)::integer as n
    from consumables.units u
    where u.state = 'IN_STOCK'
    group by u.current_location_id, u.item_type_id
  )
  select
    a.location_id,
    l.name,
    a.item_type_id,
    it.name,
    it.tracking_mode,
    a.opening::integer,
    a.stocked::integer,
    a.received::integer,
    a.found::integer,
    a.dispatched::integer,
    a.issued::integer,
    a.returned_used::integer,
    a.restocked::integer,
    a.voided_or_wasted::integer,
    a.missing::integer,
    a.closing::integer,
    a.on_hand_now::integer,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) end,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0) - a.on_hand_now::integer end,
    a.opened::integer,
    a.used::integer,
    a.converted_out::integer,
    a.converted_in::integer
  from agg a
  join consumables.locations l on l.id = a.location_id
  join consumables.item_types it on it.id = a.item_type_id
  left join actual ac on ac.location_id = a.location_id and ac.item_type_id = a.item_type_id
  order by l.name, it.name
$$;
;

-- ===== 20261123000100_registers.sql =====
-- Registers: the issue register and the collection register (docs/registers.md).
--
-- They replace the lab's two paper books. Each row is a SNAPSHOT copied at the moment of issue or collection, not a
-- join: the portal sync keeps only open investigations, so a join to investigation_imports would lose the patient as
-- soon as an investigation closes. Patient names are kept for good (the paper book is permanent).
--
--   issue_register_entries       one row per bottle issued (written in the issue transaction).
--   collection_register_entries  one row per bottle collected, i.e. the Return (used) step. Carries the day code
--                                (M1, TH14 ...), taken from collection_day_counters in the same transaction.
--   collection_day_counters      one row per Lagos calendar day with the last number handed out. The next number is
--                                taken with an atomic upsert inside the return transaction, so two people collecting
--                                at once never get the same code and a failed return does not burn a number.
--
-- Privacy:
--   * patient_name and patient_phone are stored encrypted by the app (server/security/field-crypto.ts, contexts in
--     ENC_CONTEXT in server/db/schema.ts). The database cannot read, compare or sort them. There is deliberately no
--     blind index: the registers are read by day and searched by name in the app.
--   * Sex is plain. Age is text computed when the row is made ("10 years", "8 months", "12 days"). Date of birth is
--     never stored.
--   * The events ledger never receives any of these (it is append-only, so it could never be cleaned afterwards).
--   * No amount, receipt number or NHIS column: payment stays with the EMR.
--
-- Nothing changes for existing data. There is no backfill: only bottles issued or collected after this runs appear.
-- A bottle issued before go-live and collected after it gets a collection row with no patient details (the patient
-- columns of collection_register_entries are therefore nullable); the issue register requires them.

-- ---------------------------------------------------------------------------
-- issue_register_entries
-- ---------------------------------------------------------------------------
create table consumables.issue_register_entries (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references consumables.units (id),
  -- The bottle's ISSUED event. One row per event, so a replayed issue cannot write a second row.
  issue_event_id uuid not null unique references consumables.events (id),
  serial text not null,
  -- Every invoice of the investigations linked to the bottle, and the name of every test linked to it.
  invoice_numbers text[] not null default '{}',
  tests text[] not null default '{}',
  -- ENCRYPTED by the app ("enc:v1:...").
  patient_name text not null,
  sex text not null,
  -- Age at the time of issue, as text: "12 days" (under 1 month), "8 months" (under 2 years), otherwise "10 years".
  age_text text not null,
  -- ENCRYPTED by the app. Kept so the collection row can copy it; not shown on the Issue register.
  patient_phone text,
  -- Same values as patient_type elsewhere. Null when it is not known (a bottle issued on the web with no import).
  patient_context text check (patient_context in ('OUTPATIENT', 'INPATIENT', 'WALK_IN')),
  -- "Male Medical Ward, Bed 1" while the patient is admitted, otherwise null (the app falls back to the context).
  -- Copied to the collection row, where it can be edited.
  patient_location text,
  issued_by uuid not null references consumables.users (id),
  location_id uuid not null references consumables.locations (id),
  issued_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index issue_register_entries_issued_at_idx on consumables.issue_register_entries (issued_at desc);
-- The Return step looks up the latest issue row of the bottle it is collecting.
create index issue_register_entries_unit_idx on consumables.issue_register_entries (unit_id, issued_at desc);

-- ---------------------------------------------------------------------------
-- collection_day_counters
-- ---------------------------------------------------------------------------
create table consumables.collection_day_counters (
  -- The calendar date in Africa/Lagos time (a day runs 12:00 am to 11:59 pm; shifts are not modelled).
  day date primary key,
  last_no integer not null check (last_no >= 1)
);

-- ---------------------------------------------------------------------------
-- collection_register_entries
-- ---------------------------------------------------------------------------
create table consumables.collection_register_entries (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references consumables.units (id),
  -- The bottle's RETURNED event. A re-collection after "Sample not adequate" is a new collection with a new code.
  return_event_id uuid not null unique references consumables.events (id),
  serial text not null,
  -- The code belongs to the collected bottle, not to each investigation.
  day date not null,
  day_no integer not null check (day_no >= 1),
  day_code text not null check (day_code ~ '^(M|T|W|TH|F|S|SU)[0-9]+$'),
  invoice_numbers text[] not null default '{}',
  tests text[] not null default '{}',
  -- Copied from the bottle's issue row. Null when the bottle has none (issued before go-live).
  -- patient_name and patient_phone are ENCRYPTED by the app ("enc:v1:...").
  patient_name text,
  sex text,
  age_text text,
  patient_phone text,
  -- Where the patient is now. Copied from the issue row and editable at collection (the patient may have moved).
  patient_location text,
  -- Optional. Defaults to the bottle's container type, editable.
  specimen text,
  collected_by uuid not null references consumables.users (id),
  collected_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  -- The safety net behind the counter: no two collected bottles share a code on one day.
  constraint collection_register_entries_day_no_key unique (day, day_no)
);
create index collection_register_entries_collected_at_idx on consumables.collection_register_entries (collected_at desc);
create index collection_register_entries_unit_idx on consumables.collection_register_entries (unit_id);

-- Same as every other table: RLS on, no policies (server-only access through the service role).
alter table consumables.issue_register_entries enable row level security;
alter table consumables.collection_day_counters enable row level security;
alter table consumables.collection_register_entries enable row level security;

-- ---------------------------------------------------------------------------
-- Permission: view_registers
-- ---------------------------------------------------------------------------
-- Names are now on screen, so the registers are not open to every signed-in user. The built-in Supervisor gets it;
-- ADMIN is locked (its permissions come from the application code) and is updated only so the stored row matches.
-- Other roles, including custom ones and Distributor, do not have it until an admin ticks it on Admin > Roles.
-- Safe to run again.
update consumables.roles
set permissions = array_append(permissions, 'view_registers')
where code in ('SUPERVISOR', 'ADMIN')
  and not ('view_registers' = any (permissions));
;

-- ===== 20261124000100_collection_by_department.sql =====
-- Collection register: one book per department.
--
-- Each lab keeps its own paper collection book, so each department numbers its own day codes: Chem Path and
-- Haematology can both have TH14 on the same Thursday. The department is the location the bottle was returned at (a
-- bottle can only be returned where it was issued, so this is the working location of the person collecting).
--
--   collection_register_entries  gains location_id; the safety-net unique key becomes (day, location_id, day_no).
--   collection_day_counters      is now one row per Lagos day AND location: primary key (day, location_id).
--
-- Existing rows: location_id is filled from the location of each row's RETURNED event (events.location_id, never
-- null). The counters are rebuilt from the entries as the highest number each location has used on each day, so the
-- next code of a location carries on after its own last one. Numbers already handed out are never changed.
-- Safe to run again.

alter table consumables.collection_register_entries
  add column if not exists location_id uuid references consumables.locations (id);

update consumables.collection_register_entries e
set location_id = ev.location_id
from consumables.events ev
where ev.id = e.return_event_id
  and e.location_id is null;

alter table consumables.collection_register_entries
  alter column location_id set not null;

alter table consumables.collection_register_entries
  drop constraint if exists collection_register_entries_day_no_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'collection_register_entries_day_location_no_key'
      and conrelid = 'consumables.collection_register_entries'::regclass
  ) then
    alter table consumables.collection_register_entries
      add constraint collection_register_entries_day_location_no_key unique (day, location_id, day_no);
  end if;
end $$;

create index if not exists collection_register_entries_location_idx
  on consumables.collection_register_entries (location_id, day);

-- Counters: rebuilt per day and location from what has actually been handed out.
alter table consumables.collection_day_counters
  add column if not exists location_id uuid references consumables.locations (id);

do $$
begin
  if exists (
    select 1 from consumables.collection_day_counters where location_id is null
  ) then
    delete from consumables.collection_day_counters;
    insert into consumables.collection_day_counters (day, location_id, last_no)
    select day, location_id, max(day_no)
    from consumables.collection_register_entries
    group by day, location_id;
  end if;
end $$;

alter table consumables.collection_day_counters
  alter column location_id set not null;

alter table consumables.collection_day_counters
  drop constraint if exists collection_day_counters_pkey;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'consumables.collection_day_counters'::regclass and contype = 'p'
  ) then
    alter table consumables.collection_day_counters add primary key (day, location_id);
  end if;
end $$;
;

-- ===== 20261124000200_register_test_refs.sql =====
-- Registers: show each test as its catalog code with the investigation (IX) number beside it, not the full test name.
--
--   issue_register_entries       gains test_refs: one entry per investigation on the bottle, "GXM IXS797".
--   collection_register_entries  gains test_refs, copied from the issue row at collection.
--
-- `tests` (the full names) is kept: it is still searched, and it is what rows written before this column show. Rows
-- written before this migration have no test_refs, and the registers fall back to the names for them.
-- Safe to run again.

alter table consumables.issue_register_entries
  add column if not exists test_refs text[] not null default '{}';

alter table consumables.collection_register_entries
  add column if not exists test_refs text[] not null default '{}';
;

-- ===== 20261124000300_register_hospital_no.sql =====
-- Registers: the patient's hospital number (MRN), so the details pop-up can use it as its heading.
--
-- Copied at the moment of issue, like the rest of the row, and copied again to the collection row. ENCRYPTED by the
-- app ("enc:v1:...", contexts in ENC_CONTEXT in server/db/schema.ts), the same as the MRN in links and
-- investigation_imports. There is deliberately no blind index: the registers are read by day and searched in the app.
--
-- Nullable, with no backfill: a row written before this column has none. The app reads the number for such a row from
-- the bottle's links, so older rows still show it for as long as those links exist.

alter table consumables.issue_register_entries add column patient_hospital_no text;
alter table consumables.collection_register_entries add column patient_hospital_no text;
;

-- ===== 20261124000400_worksheet_results.sql =====
-- Lab worksheets: the paper result books, one per test (docs/lab-worksheets.md). Chemical Pathology first.
--
-- Which books exist, and which analytes each has, is configuration in lib/worksheets.ts, so a new book or department
-- is a config entry and needs no migration. This table only stores what staff entered.
--
-- Privacy: NO patient data is copied here. A result is tied to the IN (invoice number) and, when the bottle is in the
-- collection register, to that row. The patient's initials are worked out when the day is read, from the decrypted
-- name on the linked collection row. The events ledger never receives any of this (it is append-only).
--
-- Repeats and corrections never overwrite: a repeat is a new row whose supersedes_id points at the row it replaces, and
-- the screen shows the latest row that nothing supersedes. A wrong-patient entry is voided (the conversion pattern:
-- voided_at, voided_by and void_reason are set together).
--
-- Nothing changes for existing data.

create table consumables.worksheet_results (
  id uuid primary key default gen_random_uuid(),
  -- Worksheet code from lib/worksheets.ts (GLUCOSE, LIPID ...). Not constrained here: the list lives in code.
  worksheet_code text not null,
  location_id uuid not null references consumables.locations (id),
  -- The Africa/Lagos calendar day the result was entered, the same convention as the registers.
  day date not null,
  -- The IN, what the staff record. Null only for a control row (build step 3), which has no IN.
  invoice_number text,
  -- The collected bottle this IN was picked from. Null = "not in the collection register" (the registers have no
  -- backfill, so many INs on the bench are not in them yet).
  collection_entry_id uuid references consumables.collection_register_entries (id),
  -- { "na": 140, "k": 4.1 }: numbers as entered, blanks left out. Not "values": that is a reserved word.
  result_values jsonb not null check (jsonb_typeof(result_values) = 'object'),
  -- Glucose only: FBS, RBS or 2hPP.
  test_type text,
  -- HbA1c only: the reagent serial number written on the row.
  reagent_serial text,
  -- ROUTINE, or CALL for the out-of-routine blocks ("Tuesday call") in the books.
  session text not null default 'ROUTINE' check (session in ('ROUTINE', 'CALL')),
  entry_kind text not null default 'PATIENT' check (entry_kind in ('PATIENT', 'CONTROL')),
  -- The row this one repeats or corrects. Keeps history; the latest row that nothing supersedes is the one shown.
  supersedes_id uuid references consumables.worksheet_results (id),
  voided_at timestamptz,
  voided_by uuid references consumables.users (id),
  void_reason text,
  entered_by uuid not null references consumables.users (id),
  entered_at timestamptz not null default now(),
  constraint worksheet_results_invoice_for_patient check (entry_kind = 'CONTROL' or invoice_number is not null),
  constraint worksheet_results_void_together check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (voided_at is not null and voided_by is not null and void_reason is not null)
  )
);

-- The day view: one worksheet, one location, one day.
create index worksheet_results_day_idx on consumables.worksheet_results (worksheet_code, location_id, day);
-- Finding a result by IN (repeats, and the "collected, no result yet" list in build step 2).
create index worksheet_results_invoice_idx on consumables.worksheet_results (invoice_number);
-- A row can be repeated once: two people repeating the same result at once cannot both win. (NULLs are distinct, so any
-- number of first-entry rows with no supersedes_id are fine.)
create unique index worksheet_results_supersedes_key on consumables.worksheet_results (supersedes_id);

-- Same as every other table: RLS on, no policies (server-only access through the service role).
alter table consumables.worksheet_results enable row level security;

-- ---------------------------------------------------------------------------
-- Permission: record_results
-- ---------------------------------------------------------------------------
-- Enter results on the lab worksheets (Lab > Worksheets) at the person's working location. The built-in Distributor and
-- Supervisor get it, because bench staff are Distributors today. ADMIN is locked (its permissions come from the
-- application code) and is updated only so the stored row matches. Custom roles do not have it until an admin ticks it on
-- Admin > Roles. Voiding a result uses the existing `void` permission. Safe to run again.
update consumables.roles
set permissions = array_append(permissions, 'record_results')
where code in ('DISTRIBUTOR', 'SUPERVISOR', 'ADMIN')
  and not ('record_results' = any (permissions));
;

-- ===== 20261124000500_worksheet_controls.sql =====
-- Lab worksheets: the Q Control I and II rows at the top of a day (docs/lab-worksheets.md, build step 3).
--
-- A control row has no IN and no patient. entry_kind = 'CONTROL' and the session (ROUTINE or CALL) already exist on
-- worksheet_results; this adds which control it is, 1 (Q Control I) or 2 (Q Control II). A repeat or correction works
-- like any other row: a new row that supersedes the old one.
--
-- Nothing changes for existing rows: all of them are patient rows, which keep control_no null.

alter table consumables.worksheet_results
  add column control_no integer check (control_no in (1, 2));

-- A control row says which control it is; a patient row does not.
alter table consumables.worksheet_results
  add constraint worksheet_results_control_no_for_control
  check ((entry_kind = 'CONTROL') = (control_no is not null));
;

-- ===== 20261124000600_specimen_handoffs.sql =====
-- Sending a collected bottle on to another location (docs/handoffs.md).
--
-- A bottle is issued at one place (GOPD) and collected wherever it turns up (Return > Used). From there it often goes
-- on to the lab bench. Sending it on is a two-step hand-off: the sender names the destination, and the destination
-- confirms receipt. Until then the bottle belongs to nobody at the destination, so it cannot be lost in transit without
-- showing as waiting on both screens.
--
-- Confirming writes a NEW collection register row at the destination, with that location's own day code (T14), so the
-- lab's worksheets, its "Awaiting results" list and its register all work from its own book. The row it came from stays
-- in the sender's book, untouched; received_from_entry_id links the two.
--
-- The unit itself (state RETURNED) and the events ledger are NOT touched. A hand-off is a movement of the collected
-- sample, not of stock, and the ledger is append-only. This table is the custody history.
--
-- Nothing changes for existing data. Safe to run again.

-- A row made by a hand-off has no Return event of its own: it did not come from a return.
alter table consumables.collection_register_entries
  alter column return_event_id drop not null;

-- The row this one was received from, when it was made by confirming a hand-off.
alter table consumables.collection_register_entries
  add column if not exists received_from_entry_id uuid references consumables.collection_register_entries (id);

create table if not exists consumables.specimen_handoffs (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references consumables.units (id),
  -- The collection row being sent: the sender's own row.
  from_entry_id uuid not null references consumables.collection_register_entries (id),
  from_location_id uuid not null references consumables.locations (id),
  to_location_id uuid not null references consumables.locations (id),
  -- SENT = waiting for the destination to confirm. CONFIRMED = received. CANCELLED = taken back by the sender.
  status text not null default 'SENT' check (status in ('SENT', 'CONFIRMED', 'CANCELLED')),
  note text,
  sent_by uuid not null references consumables.users (id),
  sent_at timestamptz not null default now(),
  confirmed_by uuid references consumables.users (id),
  confirmed_at timestamptz,
  -- The destination's own collection row, made on confirmation.
  to_entry_id uuid references consumables.collection_register_entries (id),
  cancelled_by uuid references consumables.users (id),
  cancelled_at timestamptz,
  constraint specimen_handoffs_different_places check (from_location_id <> to_location_id),
  constraint specimen_handoffs_confirmed_together check (
    (status = 'CONFIRMED' and confirmed_by is not null and confirmed_at is not null and to_entry_id is not null)
    or (status <> 'CONFIRMED' and confirmed_by is null and confirmed_at is null and to_entry_id is null)
  ),
  constraint specimen_handoffs_cancelled_together check (
    (status = 'CANCELLED' and cancelled_by is not null and cancelled_at is not null)
    or (status <> 'CANCELLED' and cancelled_by is null and cancelled_at is null)
  )
);

-- A row can be sent on once: while a hand-off is waiting or done, the same row cannot be sent again. A cancelled one
-- frees it. Two people pressing Send at the same moment cannot both win.
create unique index if not exists specimen_handoffs_open_key
  on consumables.specimen_handoffs (from_entry_id)
  where status in ('SENT', 'CONFIRMED');

create index if not exists specimen_handoffs_to_idx on consumables.specimen_handoffs (to_location_id, status);
create index if not exists specimen_handoffs_from_idx on consumables.specimen_handoffs (from_location_id, status);
create index if not exists specimen_handoffs_unit_idx on consumables.specimen_handoffs (unit_id, sent_at);
create index if not exists collection_register_entries_received_from_idx
  on consumables.collection_register_entries (received_from_entry_id);

-- Same as every other table: RLS on, no policies (server-only access through the service role).
alter table consumables.specimen_handoffs enable row level security;
;

-- ===== 20261124000700_worksheet_entry_no.sql =====
-- Lab worksheets: the worksheet's own day code.
--
-- The day view used to show the collection register's day code (T1) read from the linked bottle. A worksheet now numbers
-- its own results as they are entered: the first result entered on a book that day is 1, the next 2, and so on, and the
-- count starts again each Lagos day. The page shows the number with the weekday letter of the row's day (T1, TH14),
-- like the collection register, but the two are unrelated.
--
-- entry_no is stored on the first row of a result; a repeat or correction (a row that supersedes another) keeps the
-- same number, and a voided row keeps its number, so a number is never handed out twice on one book and day.
-- A control row has no number.
--
-- Written to be safe to run again: every step checks before it changes anything.

alter table consumables.worksheet_results
  add column if not exists entry_no integer check (entry_no >= 1);

-- Existing patient results: number the first row of each result in the order entered, per book, location and day.
with roots as (
  select id,
         row_number() over (partition by worksheet_code, location_id, day order by entered_at, id) as n
  from consumables.worksheet_results
  where entry_kind = 'PATIENT' and supersedes_id is null
)
update consumables.worksheet_results r
set entry_no = roots.n
from roots
where r.id = roots.id and r.entry_no is null;

-- Existing repeats take the number of the row they replaced, all the way down the chain.
with recursive chain as (
  select id, entry_no
  from consumables.worksheet_results
  where entry_kind = 'PATIENT' and supersedes_id is null
  union all
  select w.id, c.entry_no
  from consumables.worksheet_results w
  join chain c on w.supersedes_id = c.id
)
update consumables.worksheet_results r
set entry_no = chain.entry_no
from chain
where r.id = chain.id and r.entry_no is null;

-- One first row per number, per book, location and day. Repeats share their original's number, so they are left out.
create unique index if not exists worksheet_results_entry_no_key
  on consumables.worksheet_results (worksheet_code, location_id, day, entry_no)
  where entry_no is not null and supersedes_id is null;
;

-- ===== 20261126000100_login_pictures.sql =====
-- Login pictures: the photos shown in the green hero panel of the sign-in page.
--
--   * The image files live in an S3-compatible bucket (MinIO), "login-pictures". The bucket is public-read, so
--     the sign-in page (where nobody is signed in yet) can show them. The application or the compose file
--     creates the bucket; it is not created here. Limits the app must enforce: 5 MB, image/jpeg, image/png,
--     image/webp. Only the server writes to it.
--   * consumables.login_pictures lists the pictures, with an on/off switch for each. The sign-in page
--     picks one of the active pictures at random on every visit. With none active it shows the green gradient.
--   * A new permission, manage_login_pictures, opens Admin > Login pictures. Only ADMIN holds it by default;
--     tick it for other roles on Admin > Roles. ADMIN is locked, so its permissions come from the
--     application code; it is updated here only so the stored row matches.
-- The statement parts are safe to run again.

create table if not exists consumables.login_pictures (
  id uuid primary key default gen_random_uuid(),
  -- The object's name inside the bucket, for example "6f1c...e2.jpg".
  storage_path text not null unique,
  -- The name the file had when it was uploaded, to recognise it on the admin screen.
  file_name text not null check (length(btrim(file_name)) between 1 and 200),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists login_pictures_active_idx on consumables.login_pictures (active);

drop trigger if exists login_pictures_updated_at on consumables.login_pictures;
create trigger login_pictures_updated_at before update on consumables.login_pictures
  for each row execute function consumables.set_updated_at();

-- No policies: the app reads and writes this table through its own database connection, never through
-- the public API.
alter table consumables.login_pictures enable row level security;

update consumables.roles
set permissions = array_append(permissions, 'manage_login_pictures')
where code = 'ADMIN'
  and not ('manage_login_pictures' = any (permissions));
;

-- ===== 20261126000200_worksheet_definitions.sql =====
-- Worksheets created in the app (Lab > Worksheets > Create worksheet).
--
--   * The seven Chem Path books stay in code (lib/worksheets.ts). A worksheet created on the page is a row here, kept at
--     the location the person was working at, and shown beside the built-in ones.
--   * analytes is the ordered list of columns: [{"code": "hb", "label": "Hb"}, ...]. The code is the key a value is
--     stored under in worksheet_results.result_values, so it is never changed once results exist.
--   * Creating one is allowed by the existing manage_test_catalog permission. No new permission is needed.
-- The statement parts are safe to run again.

create table if not exists consumables.worksheet_definitions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (length(btrim(code)) between 1 and 40),
  name text not null check (length(btrim(name)) between 1 and 60),
  location_id uuid not null references consumables.locations (id),
  analytes jsonb not null check (jsonb_typeof(analytes) = 'array' and jsonb_array_length(analytes) between 1 and 12),
  has_controls boolean not null default false,
  active boolean not null default true,
  created_by uuid references consumables.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worksheet_definitions_location_name_key unique (location_id, name)
);

create index if not exists worksheet_definitions_location_idx on consumables.worksheet_definitions (location_id, active);

drop trigger if exists worksheet_definitions_updated_at on consumables.worksheet_definitions;
create trigger worksheet_definitions_updated_at before update on consumables.worksheet_definitions
  for each row execute function consumables.set_updated_at();

-- No policies: the app reads and writes this table through its own database connection, never through the public API.
alter table consumables.worksheet_definitions enable row level security;
;

-- ===== 20261128000100_conversions_free_form.sql =====
-- Conversions typed by the lab, with no recipes.
--
-- Until now an admin defined a recipe (input item, output item, fixed ratio, shelf life) and the lab only picked it. The
-- lab now does the whole thing at the bench: it picks an item it holds, says how much to take, then picks or types what it
-- makes and how much. So the recipes go, and the one thing a conversion kept from its recipe, the word shown beside the
-- amounts ("mL"), moves onto the conversion itself. The items and quantities were always in conversion_lines.
--
-- Run once. A separate file from 20261103000100_conversions.sql and 20261103000200_conversion_recipe_measure.sql so those
-- stay as they were when applied.

-- 1. The label moves to the conversion. Existing conversions keep the label of the recipe they used.
alter table consumables.conversions
  add column measure_label text not null default 'pieces'
    check (length(btrim(measure_label)) between 1 and 20);

update consumables.conversions c
set measure_label = r.measure_label
from consumables.conversion_recipes r
where r.id = c.recipe_id;

-- 2. No more recipes. Dropping the column also drops its foreign key and its index (conversions_recipe_idx).
alter table consumables.conversions drop column recipe_id;
drop table consumables.conversion_recipes;

-- 3. The admin permission goes with them. Lab > Conversion still needs record_conversion.
update consumables.roles
set permissions = array_remove(permissions, 'manage_conversions')
where 'manage_conversions' = any (permissions);
;

-- ===== 20261128000200_lab_scoped_catalog.sql =====
-- Item types and tests belong to a lab.
--
-- Different labs keep different items and run different tests, so each item type and each test now names the lab it
-- belongs to (a location of type LAB). The column is nullable: every row that exists today stays as it is, shown as
-- "No lab yet" in Admin until someone edits it and picks one. New item types and tests must be given a lab in the form.
--
-- Run once. Nothing is deleted and no stock or history changes.

alter table consumables.item_types
  add column lab_id uuid references consumables.locations (id);

alter table consumables.test_catalog
  add column lab_id uuid references consumables.locations (id);

create index item_types_lab_idx on consumables.item_types (lab_id);
create index test_catalog_lab_idx on consumables.test_catalog (lab_id);
;

-- ===== 20261128000300_multi_lab_catalog.sql =====
-- Item types and tests can belong to several labs.
--
-- The single lab_id column (20261128000200) becomes a list, lab_ids: the labs (locations of type LAB) that use the
-- item or run the test. An empty list means every lab, so something shared by all labs is entered once, and something
-- shared by two or three labs names just those. Rows that already name a lab keep it as a one-lab list; rows with no
-- lab stay an empty list (every lab), exactly as they behaved before.
--
-- Run once. Nothing is deleted except the old lab_id column, whose values are copied first. No stock or history changes.

alter table consumables.item_types
  add column lab_ids uuid[] not null default '{}';

alter table consumables.test_catalog
  add column lab_ids uuid[] not null default '{}';

update consumables.item_types set lab_ids = array[lab_id] where lab_id is not null;
update consumables.test_catalog set lab_ids = array[lab_id] where lab_id is not null;

drop index if exists consumables.item_types_lab_idx;
drop index if exists consumables.test_catalog_lab_idx;

alter table consumables.item_types drop column lab_id;
alter table consumables.test_catalog drop column lab_id;

create index item_types_lab_ids_idx on consumables.item_types using gin (lab_ids);
create index test_catalog_lab_ids_idx on consumables.test_catalog using gin (lab_ids);
;

-- ===== 20261128000400_conversion_line_unit.sql =====
-- A conversion can take several items and make several items, each counted in its own unit.
--
-- A line's quantity is a whole number of the item's unit at the time. The unit of an item can change later (litre to
-- mL, see the unit change on Item types), so each line now keeps the unit its quantity was counted in. That keeps the
-- Conversion list honest after a unit change, and lets a void refuse when the item has been rescaled since (putting
-- 1 back as "1 mL" when it was taken as 1 litre would be wrong).
--
-- Nullable: lines made before this have no unit stored and are shown as before (the item's own unit when it is a
-- measured one, otherwise the label of the conversion).

alter table consumables.conversion_lines
  add column unit text check (unit is null or length(btrim(unit)) between 1 and 20);
;

-- ===== 20261128000500_decimal_quantities.sql =====
-- Decimal quantities. An item counted in a measured unit (litre, mL, kg ...) can now hold a part of that unit, so
-- 0.1 litre comes off a litre item as 0.1 litre and the item stays counted in litres. Before this the ledger held
-- whole numbers only, and a part of a unit meant switching the item to a finer unit (litre to dL to cL).
--
-- What changes: every column that holds an amount of an item's own unit goes from integer to numeric(18,6). Every
-- existing value is kept exactly (3 becomes 3.000000). Six decimals is the same reach as the unit table in
-- lib/units.ts (a microlitre in a litre).
--
-- What does not change: loose pieces (events.pieces, counted_pieces, expected_pieces, pieces_remaining ...), pack and
-- carton counts, pack sizes and tests-per-unit stay whole numbers. A pack item is still counted in whole packs plus
-- whole loose pieces; only the quantity of an item counted in its own measured unit can have a fractional part.
--
-- Views and the reconciliation function read these columns, and Postgres will not retype a column a view uses, so
-- they are dropped first and recreated at the end with the same names and columns. The only difference is that the
-- quantities they return are `double precision` instead of `integer`, so the app (and raw SQL) still reads plain JS
-- numbers. The sums are done in numeric (exact) and cast once at the end. v_loose_pieces and v_orphan_issues do not
-- read a retyped column, so they are left alone.
--
-- The ledger stays append-only: retyping a column does not fire the events_reject_mutation trigger (no row is
-- updated) and no event is added or changed.

-- ---------------------------------------------------------------------------
-- 1. Drop what depends on the columns
-- ---------------------------------------------------------------------------
drop view if exists consumables.v_quantity_balance;
drop view if exists consumables.v_quantity_issued_outstanding;
drop view if exists consumables.v_unverified_issues;
drop view if exists consumables.v_issue_overrides;
drop view if exists consumables.v_open_discrepancies;
drop function if exists consumables.location_reconciliation(timestamptz, timestamptz);

-- ---------------------------------------------------------------------------
-- 2. Retype the columns (existing whole numbers are kept as they are)
-- ---------------------------------------------------------------------------
alter table consumables.item_types
  alter column reorder_level type numeric(18, 6);

alter table consumables.batches
  alter column quantity type numeric(18, 6);

alter table consumables.events
  alter column quantity type numeric(18, 6);

alter table consumables.transfer_items
  alter column quantity_dispatched type numeric(18, 6),
  alter column quantity_received type numeric(18, 6),
  alter column quantity_missing type numeric(18, 6),
  alter column quantity_found type numeric(18, 6),
  alter column quantity_written_off type numeric(18, 6);

alter table consumables.links
  alter column quantity type numeric(18, 6);

alter table consumables.test_standard_items
  alter column quantity type numeric(18, 6);

alter table consumables.stock_request_lines
  alter column quantity_requested type numeric(18, 6),
  alter column quantity_approved type numeric(18, 6),
  alter column quantity_dispatched type numeric(18, 6),
  alter column quantity_received type numeric(18, 6);

alter table consumables.par_levels
  alter column target_quantity type numeric(18, 6),
  alter column minimum_quantity type numeric(18, 6);

alter table consumables.stock_count_lines
  alter column counted_quantity type numeric(18, 6),
  alter column expected_quantity type numeric(18, 6);

alter table consumables.conversion_lines
  alter column quantity type numeric(18, 6);

-- ---------------------------------------------------------------------------
-- 3. Recreate the views and the function (definitions from the latest earlier migrations, casts changed)
-- ---------------------------------------------------------------------------

-- On-hand quantity per batch per location. From 20261103000300_conversion_void.sql.
create view consumables.v_quantity_balance with (security_invoker = true) as
select
  e.batch_id,
  b.code as batch_code,
  it.id as item_type_id,
  it.name as item_name,
  e.location_id,
  sum(
    case
      when e.type = 'STOCKED' then e.quantity
      when e.type = 'RECEIVED' then e.quantity
      when e.type = 'FOUND' then e.quantity
      when e.type = 'DISPATCHED' then -e.quantity
      when e.type = 'ADJUSTED' then e.quantity
      when e.type = 'ISSUED' then -e.quantity
      when e.type = 'USED' then -e.quantity
      when e.type = 'CONVERTED_OUT' then -e.quantity
      when e.type = 'CONVERTED_IN' then e.quantity
      when e.type = 'CONVERTED_OUT_VOIDED' then e.quantity
      when e.type = 'CONVERTED_IN_VOIDED' then -e.quantity
      when e.type = 'RETURNED_UNUSED' then e.quantity
      when e.type = 'OPENED' then -e.quantity
      when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
      else 0
    end
  )::double precision as on_hand
from consumables.events e
join consumables.batches b on b.id = e.batch_id
join consumables.item_types it on it.id = b.item_type_id
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, b.code, it.id, it.name, e.location_id;

-- Quantity issued from a location and not yet returned or written off. From 20261007000100_issue_return_void.sql.
create view consumables.v_quantity_issued_outstanding with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type = 'ISSUED' then e.quantity
      when e.type = 'RETURNED_UNUSED' then -e.quantity
      when e.type = 'WASTED' and e.payload ->> 'source' = 'RETURN' then -e.quantity
      else 0
    end
  )::double precision as outstanding
from consumables.events e
where e.unit_id is null and e.batch_id is not null
group by e.batch_id, e.location_id;

-- From 20261007000200_reports.sql. `quantity` is cast so the app reads a number, not numeric text.
create view consumables.v_unverified_issues with (security_invoker = true) as
select
  k.id as link_id,
  k.reference_type,
  k.reference_ref,
  k.test_code,
  k.patient_hospital_no,
  k.patient_type,
  k.quantity::double precision as quantity,
  coalesce(u.serial, b.code) as item_ref,
  it.name as item_name,
  k.location_id,
  l.name as location_name,
  k.issued_by,
  us.name as issued_by_name,
  k.created_at as issued_at,
  k.cleared_at
from consumables.links k
join consumables.batches b on b.id = k.batch_id
join consumables.item_types it on it.id = b.item_type_id
join consumables.locations l on l.id = k.location_id
join consumables.users us on us.id = k.issued_by
left join consumables.units u on u.id = k.unit_id
where k.payment_check = 'UNVERIFIED';

create view consumables.v_issue_overrides with (security_invoker = true) as
select
  k.id as link_id,
  k.reference_type,
  k.reference_ref,
  k.patient_hospital_no,
  k.quantity::double precision as quantity,
  coalesce(u.serial, b.code) as item_ref,
  it.name as item_name,
  l.name as location_name,
  us.name as issued_by_name,
  ov.name as override_by_name,
  k.override_reason,
  k.created_at as issued_at
from consumables.links k
join consumables.batches b on b.id = k.batch_id
join consumables.item_types it on it.id = b.item_type_id
join consumables.locations l on l.id = k.location_id
join consumables.users us on us.id = k.issued_by
join consumables.users ov on ov.id = k.override_by
left join consumables.units u on u.id = k.unit_id
where k.override_by is not null;

-- From 20261007000000_transfers.sql.
create view consumables.v_open_discrepancies with (security_invoker = true) as
select
  ti.id as transfer_item_id,
  t.id as transfer_id,
  t.code as transfer_code,
  t.status as transfer_status,
  t.from_location_id,
  lf.name as from_location_name,
  t.to_location_id,
  lt.name as to_location_name,
  t.receipt_closed_at,
  ti.unit_id,
  u.serial,
  u.state as unit_state,
  b.id as batch_id,
  b.code as batch_code,
  it.name as item_name,
  ti.quantity_dispatched::double precision as quantity_dispatched,
  coalesce(ti.quantity_received, 0)::double precision as quantity_received,
  ti.quantity_missing::double precision as quantity_missing,
  ti.quantity_found::double precision as quantity_found,
  ti.quantity_written_off::double precision as quantity_written_off,
  (ti.quantity_missing - ti.quantity_found - ti.quantity_written_off)::double precision as quantity_outstanding
from consumables.transfer_items ti
join consumables.transfers t on t.id = ti.transfer_id
join consumables.locations lf on lf.id = t.from_location_id
join consumables.locations lt on lt.id = t.to_location_id
left join consumables.units u on u.id = ti.unit_id
join consumables.batches b on b.id = coalesce(ti.batch_id, u.batch_id)
join consumables.item_types it on it.id = b.item_type_id
where ti.quantity_missing > ti.quantity_found + ti.quantity_written_off;

-- From 20261103000300_conversion_void.sql. Same columns; the quantities are double precision instead of integer.
create function consumables.location_reconciliation(p_from timestamptz, p_to timestamptz)
returns table (
  location_id uuid,
  location_name text,
  item_type_id uuid,
  item_name text,
  tracking_mode consumables.tracking_mode,
  opening double precision,
  stocked double precision,
  received double precision,
  found double precision,
  dispatched double precision,
  issued double precision,
  returned_used double precision,
  restocked double precision,
  voided_or_wasted double precision,
  missing double precision,
  closing double precision,
  on_hand_now double precision,
  actual_in_stock double precision,
  unaccounted double precision,
  opened double precision,
  used double precision,
  converted_out double precision,
  converted_in double precision
)
language sql
stable
as $$
  with deltas as (
    select
      e.location_id,
      it.id as item_type_id,
      e.type,
      e.quantity,
      e.recorded_at,
      case
        when e.type in ('STOCKED', 'RECEIVED', 'FOUND', 'RETURNED_UNUSED', 'ADJUSTED', 'CONVERTED_IN', 'CONVERTED_OUT_VOIDED') then e.quantity
        when e.type in ('DISPATCHED', 'ISSUED', 'USED', 'OPENED', 'CONVERTED_OUT', 'CONVERTED_IN_VOIDED') then -e.quantity
        when e.type = 'VOIDED' and e.from_state = 'IN_STOCK' then -e.quantity
        when e.type = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN' then -e.quantity
        else 0
      end as delta
    from consumables.events e
    join consumables.batches b on b.id = e.batch_id
    join consumables.item_types it on it.id = b.item_type_id
    where e.batch_id is not null
  ),
  agg as (
    select
      d.location_id,
      d.item_type_id,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_from), 0) as opening,
      coalesce(sum(d.quantity) filter (where d.type = 'STOCKED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as stocked,
      coalesce(sum(d.quantity) filter (where d.type = 'RECEIVED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as received,
      coalesce(sum(d.quantity) filter (where d.type = 'FOUND' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as found,
      coalesce(sum(d.quantity) filter (where d.type = 'DISPATCHED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as dispatched,
      coalesce(sum(d.quantity) filter (where d.type = 'ISSUED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as issued,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as returned_used,
      coalesce(sum(d.quantity) filter (where d.type = 'RETURNED_UNUSED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as restocked,
      coalesce(sum(d.quantity) filter (where d.type in ('VOIDED', 'WASTED') and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as voided_or_wasted,
      coalesce(sum(d.quantity) filter (where d.type = 'MISSING_IN_TRANSIT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as missing,
      coalesce(sum(d.quantity) filter (where d.type = 'OPENED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as opened,
      coalesce(sum(d.quantity) filter (where d.type = 'USED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as used,
      -- Net of reversals: a voided conversion reads as nothing taken and nothing made.
      coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_OUT' and d.recorded_at >= p_from and d.recorded_at < p_to), 0)
        - coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_OUT_VOIDED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as converted_out,
      coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_IN' and d.recorded_at >= p_from and d.recorded_at < p_to), 0)
        - coalesce(sum(d.quantity) filter (where d.type = 'CONVERTED_IN_VOIDED' and d.recorded_at >= p_from and d.recorded_at < p_to), 0) as converted_in,
      coalesce(sum(d.delta) filter (where d.recorded_at < p_to), 0) as closing,
      coalesce(sum(d.delta), 0) as on_hand_now
    from deltas d
    group by d.location_id, d.item_type_id
  ),
  actual as (
    select u.current_location_id as location_id, u.item_type_id, count(*)::integer as n
    from consumables.units u
    where u.state = 'IN_STOCK'
    group by u.current_location_id, u.item_type_id
  )
  select
    a.location_id,
    l.name,
    a.item_type_id,
    it.name,
    it.tracking_mode,
    a.opening::double precision,
    a.stocked::double precision,
    a.received::double precision,
    a.found::double precision,
    a.dispatched::double precision,
    a.issued::double precision,
    a.returned_used::double precision,
    a.restocked::double precision,
    a.voided_or_wasted::double precision,
    a.missing::double precision,
    a.closing::double precision,
    a.on_hand_now::double precision,
    case when it.tracking_mode = 'SERIAL' then coalesce(ac.n, 0)::double precision end,
    case when it.tracking_mode = 'SERIAL' then (coalesce(ac.n, 0) - a.on_hand_now)::double precision end,
    a.opened::double precision,
    a.used::double precision,
    a.converted_out::double precision,
    a.converted_in::double precision
  from agg a
  join consumables.locations l on l.id = a.location_id
  join consumables.item_types it on it.id = a.item_type_id
  left join actual ac on ac.location_id = a.location_id and ac.item_type_id = a.item_type_id
  order by l.name, it.name
$$;
;

-- ===== 20261128000600_conversion_line_quantity_positive.sql =====
-- A conversion line may hold a part of a unit (0.1 litre).
--
-- 20261128000500_decimal_quantities.sql retyped conversion_lines.quantity from integer to numeric(18, 6) but left the
-- check from 20261103000100_conversions.sql in place: `check (quantity >= 1)`. That check refuses 0.1, so every
-- conversion of a part of a unit failed at the insert (SQLSTATE 23514) and the whole transaction rolled back.
-- The rule that is still wanted is "more than zero".

alter table consumables.conversion_lines
  drop constraint if exists conversion_lines_quantity_check;

alter table consumables.conversion_lines
  add constraint conversion_lines_quantity_positive check (quantity > 0);
;

-- ===== 20261128000700_handoff_return_requests.sql =====
-- Asking for a bottle back after it was sent on by mistake (docs/handoffs.md).
--
-- A hand-off the other location has already confirmed cannot be taken back: the bottle is theirs now. The sender
-- raises a return request instead. The location holding the bottle sees it in its Hand-offs and answers it:
--   ACCEPTED   it sends the bottle back (a new SENT hand-off to the asker, made in the same step: return_handoff_id),
--              and the asker confirms it when it arrives, like any other hand-off.
--   DECLINED   the holder keeps it.
--   WITHDRAWN  the asker changed their mind before it was answered.
-- Nothing is ever deleted, so the bottle history shows who asked and who answered.
--
-- Nothing changes for existing data. Safe to run again.

create table if not exists consumables.handoff_return_requests (
  id uuid primary key default gen_random_uuid(),
  -- The CONFIRMED hand-off being asked back.
  handoff_id uuid not null references consumables.specimen_handoffs (id),
  unit_id uuid not null references consumables.units (id),
  -- The location asking (the one that sent the bottle) and the one holding it now.
  requester_location_id uuid not null references consumables.locations (id),
  holder_location_id uuid not null references consumables.locations (id),
  status text not null default 'REQUESTED' check (status in ('REQUESTED', 'ACCEPTED', 'DECLINED', 'WITHDRAWN')),
  note text,
  requested_by uuid not null references consumables.users (id),
  requested_at timestamptz not null default now(),
  resolved_by uuid references consumables.users (id),
  resolved_at timestamptz,
  -- The hand-off back to the asker that the holder's acceptance made.
  return_handoff_id uuid references consumables.specimen_handoffs (id),
  constraint handoff_return_requests_different_places check (requester_location_id <> holder_location_id),
  constraint handoff_return_requests_resolved_together check (
    (status = 'REQUESTED' and resolved_by is null and resolved_at is null)
    or (status <> 'REQUESTED' and resolved_by is not null and resolved_at is not null)
  ),
  constraint handoff_return_requests_accepted_together check (
    (status = 'ACCEPTED') = (return_handoff_id is not null)
  )
);

-- One open request per hand-off: asking twice at the same moment cannot make two.
create unique index if not exists handoff_return_requests_open_key
  on consumables.handoff_return_requests (handoff_id)
  where status = 'REQUESTED';

create index if not exists handoff_return_requests_holder_idx
  on consumables.handoff_return_requests (holder_location_id, status);
create index if not exists handoff_return_requests_requester_idx
  on consumables.handoff_return_requests (requester_location_id, status);
create index if not exists handoff_return_requests_unit_idx
  on consumables.handoff_return_requests (unit_id, requested_at);

-- Same as every other table: RLS on, no policies (server-only access through the service role).
alter table consumables.handoff_return_requests enable row level security;
;

-- ===== 20261128000800_handoff_returned.sql =====
-- A bottle that comes back to the location it was first sent from goes back into its ORIGINAL collection row (same
-- day code), instead of getting a second row. The hand-off that sent it away is marked returned, so the row stops
-- showing as "sent on" and can be sent again.
--
-- returned_at is set on the first hand-off (the one that sent the bottle away) when the bottle comes back and is
-- confirmed. The partial unique index now ignores a returned hand-off, so the row can be sent on again later.
--
-- Nothing changes for existing data. Safe to run again.

alter table consumables.specimen_handoffs
  add column if not exists returned_at timestamptz;

drop index if exists consumables.specimen_handoffs_open_key;
create unique index if not exists specimen_handoffs_open_key
  on consumables.specimen_handoffs (from_entry_id)
  where status in ('SENT', 'CONFIRMED') and returned_at is null;
;

-- ===== 20261128000900_worksheet_result_title.sql =====
-- Lab worksheets: a title on a result row, and duty periods instead of the Routine / Call toggle.
--
-- A book is now one book. Staff can type a title on the results they save (for example "Call", or "Tuesday call"), and the
-- day view groups the rows by the duty period they were entered in, worked out from entered_at in Lagos time:
-- morning duty 08:00-14:00, afternoon duty 14:00-20:00, night duty 20:00-08:00. Nothing is stored for the duty.
--
-- The old session column (ROUTINE or CALL) stays so earlier rows keep their meaning: the app shows a CALL row as titled
-- "Call". New rows leave it at its default.

alter table consumables.worksheet_results
  add column title text check (title is null or char_length(title) between 1 and 40);
;

-- ===== 20261128001000_worksheet_titles.sql =====
-- Lab worksheets: the titles a result can be saved under, set per location (Lab > Worksheets > Settings).
--
--   * A title with a time window is a duty period ("Morning duty" 08:00 to 14:00). A title with no time ("Call") is
--     just a name staff can pick. The Add panel shows them as a dropdown and the day view groups the rows by title.
--   * starts_at_minute and ends_at_minute are minutes after midnight, Lagos time. A window may run past midnight
--     (Night duty: 1200 to 480). Both are set, or both are null.
--   * worksheet_results.title keeps the name as text, so renaming or removing a title here never changes old rows.
--   * A location with no rows here uses the three default duty periods built into lib/worksheets.ts.
--   * Saving the list is allowed by the existing manage_test_catalog permission. No new permission is needed.
-- The statement parts are safe to run again.

create table if not exists consumables.worksheet_titles (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references consumables.locations (id),
  name text not null check (length(btrim(name)) between 1 and 40),
  starts_at_minute integer check (starts_at_minute between 0 and 1439),
  ends_at_minute integer check (ends_at_minute between 0 and 1439),
  sort_order integer not null default 0,
  created_by uuid references consumables.users (id),
  created_at timestamptz not null default now(),
  constraint worksheet_titles_window_check check ((starts_at_minute is null) = (ends_at_minute is null))
);

create unique index if not exists worksheet_titles_location_name_key on consumables.worksheet_titles (location_id, lower(name));
create index if not exists worksheet_titles_location_idx on consumables.worksheet_titles (location_id, sort_order);

-- No policies: the app reads and writes this table through its own database connection, never through the public API.
alter table consumables.worksheet_titles enable row level security;
;

-- ===== 20261128001100_dashboard_all_locations.sql =====
-- Dashboard: the dashboard shows the location the person is working at, unless their role may see every location.
--
--   * New permission `dashboard_all_locations` ("See the dashboard for every location", Admin > Roles > General).
--     Without it, the dashboard's counts and charts are for the person's working location only. With it, they cover
--     every location, as the dashboard did before, and the page offers a choice between "All locations" and the
--     working location.
--   * The built-in Store keeper, Supervisor and Auditor get it, so what they see does not change. The Distributor does
--     not: it was already limited to its own location for transfers and is now limited everywhere. ADMIN is locked
--     (its permissions come from the application code) and is updated only so the stored row matches. Custom roles do
--     not have it until an admin ticks it on Admin > Roles.
-- No table changes. Safe to run again.

update consumables.roles
set permissions = array_append(permissions, 'dashboard_all_locations')
where code in ('STORE_KEEPER', 'SUPERVISOR', 'AUDITOR', 'ADMIN')
  and not ('dashboard_all_locations' = any (permissions));
;

-- ===== 20261204000100_item_categories.sql =====
-- Item type categories: only three kinds now.
--
-- The category decides which fields the item type form shows (a sample container has a container type, a reagent is
-- counted in containers and tests, a lab supply is everything else). Nothing in reports, transfer rules or stock
-- reads it. Where an item may go is allowed_service_roles, and BLOOD_BANK stays as a location service role.
--
-- Remap of existing rows:
--   * SAMPLE_CONTAINER and REAGENT stay as they are.
--   * Any other row that has a container type (for example a formalin bottle filed under an old category) becomes
--     SAMPLE_CONTAINER, because the container type is what tests are matched against and it must not be lost.
--   * Everything else (GENERAL, PHLEBOTOMY, BLOOD_BANK, SURGICAL, PPE and anything typed in by hand) becomes LAB_SUPPLY.
-- Bench supply, tracking mode and every other column are left as they are.
--
-- Old migrations are not edited. They still insert the old category names, which this migration remaps.

update consumables.item_types
  set category = upper(btrim(category))
  where category <> upper(btrim(category));

update consumables.item_types
  set category = 'SAMPLE_CONTAINER'
  where category not in ('SAMPLE_CONTAINER', 'REAGENT')
    and container_type is not null
    and btrim(container_type) <> '';

update consumables.item_types
  set category = 'LAB_SUPPLY'
  where category not in ('SAMPLE_CONTAINER', 'REAGENT');

alter table consumables.item_types
  add constraint item_types_category_check
  check (category in ('SAMPLE_CONTAINER', 'REAGENT', 'LAB_SUPPLY'));
;

-- ===== 20261205000100_staff_email_password_reset.sql =====
-- Staff email and "Forgot password".
--
--   * consumables.users.email is the person's real, deliverable address. It is only used to send them mail
--     (their first password, a password reset link). Login still goes by staff ID: the address Supabase Auth
--     holds stays the synthetic <staff-id>@tracker.local (lib/staff-id.ts), which never receives mail.
--     The column is nullable because accounts made before this had no email; an admin adds it on Admin > Users.
--     One address belongs to one account, ignoring letter case, so a reset link can never reach the wrong person.
--   * consumables.password_reset_tokens holds the links sent by "Forgot password". Only a hash of each token is
--     stored, so a copy of this table cannot be used to reset anyone's password. A token works once, until its
--     expiry. The app reads and writes it through its own database connection, never through the public API.
-- The statement parts are safe to run again.

alter table consumables.users
  add column if not exists email text;

alter table consumables.users
  drop constraint if exists users_email_format;
alter table consumables.users
  add constraint users_email_format
  check (email is null or email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');

create unique index if not exists users_email_unique
  on consumables.users (lower(email))
  where email is not null;

create table if not exists consumables.password_reset_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references consumables.users (id) on delete cascade,
  -- SHA-256 of the token in the emailed link, as hex.
  token_hash text not null unique,
  expires_at timestamptz not null,
  -- Set when the link has been used. A used link is dead even before it expires.
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists password_reset_tokens_user_idx
  on consumables.password_reset_tokens (user_id, created_at desc);

alter table consumables.password_reset_tokens enable row level security;
;

-- ===== 20261206000100_menu_permissions.sql =====
-- Menu permissions: an admin can switch each sidebar section, and each page inside it, on or off per role
-- (Admin > Roles > "Menu: ..." groups).
--
--   * section_store, section_outlet, section_lab, section_reports, section_admin turn a whole sidebar section on or off.
--   * page_* turns one entry inside a section on or off (page_dashboard, page_transfers, page_registers, ...).
--   * An entry shows, and its page opens, only when the role has the section, the page, and the permission for what
--     the page does. The menu permissions only ever hide things; they never grant an action.
--   * Every existing role gets all of them here, so nobody loses a menu entry when this runs. Untick them on
--     Admin > Roles to hide things. ADMIN is locked and takes its permissions from the application code; it is
--     updated here only so the stored row matches.
-- Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(
    r.permissions || array[
      'section_store', 'section_outlet', 'section_lab', 'section_reports', 'section_admin',
      'page_dashboard', 'page_stock_in', 'page_transfers', 'page_requests', 'page_receive', 'page_stock', 'page_label_check',
      'page_lab_dashboard', 'page_issue', 'page_used_for_test', 'page_return', 'page_void', 'page_conversion',
      'page_worksheets', 'page_registers', 'page_item_types', 'page_test_catalog',
      'page_discrepancies', 'page_outstanding', 'page_expiring_stock', 'page_count_variances', 'page_reconciliation',
      'page_exceptions', 'page_orphan_issues', 'page_bottle_history',
      'page_overview', 'page_users', 'page_roles', 'page_locations', 'page_target_stock', 'page_void_reasons',
      'page_issue_policies', 'page_imports', 'page_login_pictures'
    ]
  ) as p
);
;

-- ===== 20261206000200_store_permissions.sql =====
-- Store permissions: the Roles screen now has one card per Store page, each with its own "see" and "do" permissions.
-- Two new "see" permissions split what used to be implied by an action or by another permission:
--
--   * view_stock_in  read-only look at deliveries, cartons, packs and batches. Until now stock_in was the only
--                    permission on those pages, so everyone who holds stock_in keeps access by getting this too.
--   * view_requests  read-only look at stock requests. Until now the request pages opened for anyone with
--                    create_request, review_requests or view_reports, so those roles get this too.
--
-- Nobody loses access. A role created from now on ticks them on the Roles screen like any other permission.
-- Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(
    r.permissions
      || case when 'stock_in' = any(r.permissions) then array['view_stock_in'] else array[]::text[] end
      || case
           when r.permissions && array['create_request', 'review_requests', 'view_reports'] then array['view_requests']
           else array[]::text[]
         end
  ) as p
);
;

-- ===== 20261206000300_outlet_lab_permissions.sql =====
-- Outlet and Lab permissions: the Roles screen now has one card per Outlet and Lab page.
--
--   * view_lab_dashboard  opens Lab > Lab dashboard. Until now that page needed record_results, so every role that
--                         holds record_results keeps the dashboard by getting this too.
--
-- Nobody loses access. Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(
    r.permissions
      || case when 'record_results' = any(r.permissions) then array['view_lab_dashboard'] else array[]::text[] end
  ) as p
);
;

-- ===== 20261206000400_transfer_handoff_splits.sql =====
-- Two more splits on the Roles screen. Nobody loses access: each new permission goes to every role that already held the
-- one it was split from.
--
--   * cancel_transfer   cancel a draft transfer. Was part of dispatch.
--   * manage_handoffs   send bottles on to another location, confirm receipt and answer return requests (the hand-offs).
--                       Was part of return.
--
-- Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(
    r.permissions
      || case when 'dispatch' = any(r.permissions) then array['cancel_transfer'] else array[]::text[] end
      || case when 'return' = any(r.permissions) then array['manage_handoffs'] else array[]::text[] end
  ) as p
);
;

-- ===== 20261206000500_view_only_splits.sql =====
-- The second batch of view-only splits on the Roles screen. Nobody loses access: each new permission goes to every role
-- that already held the one it was split from.
--
--   * view_transfers     see the outgoing transfers and open one, read-only. Was part of dispatch.
--   * view_returns       see the Return page, read-only. Was part of return.
--   * view_worksheets    see the worksheets and each day's results, read-only. Was part of record_results.
--   * view_item_types    see the item types, read-only. Was part of manage_item_types.
--   * view_test_catalog  see the test catalog, read-only. Was part of manage_test_catalog.
--   * view_users, view_roles, view_locations, view_par_levels, view_void_reasons, view_policies
--                        see the Admin page read-only. Each was part of the manage_ permission of the same name
--                        (view_par_levels from manage_par_levels, view_policies from manage_policies, and so on).
--
-- Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(
    r.permissions
      || case when 'dispatch' = any(r.permissions) then array['view_transfers'] else array[]::text[] end
      || case when 'return' = any(r.permissions) then array['view_returns'] else array[]::text[] end
      || case when 'record_results' = any(r.permissions) then array['view_worksheets'] else array[]::text[] end
      || case when 'manage_item_types' = any(r.permissions) then array['view_item_types'] else array[]::text[] end
      || case when 'manage_test_catalog' = any(r.permissions) then array['view_test_catalog'] else array[]::text[] end
      || case when 'manage_users' = any(r.permissions) then array['view_users'] else array[]::text[] end
      || case when 'manage_roles' = any(r.permissions) then array['view_roles'] else array[]::text[] end
      || case when 'manage_locations' = any(r.permissions) then array['view_locations'] else array[]::text[] end
      || case when 'manage_par_levels' = any(r.permissions) then array['view_par_levels'] else array[]::text[] end
      || case when 'manage_void_reasons' = any(r.permissions) then array['view_void_reasons'] else array[]::text[] end
      || case when 'manage_policies' = any(r.permissions) then array['view_policies'] else array[]::text[] end
  ) as p
);
;

-- ===== 20261209000100_lab_transfers_page.sql =====
-- Lab > Transfers: the Transfers page opened from the Lab section (receive and request, no Start transfer button).
--
--   * page_lab_transfers turns that sidebar entry on or off per role (Admin > Roles > Lab > Transfers). Like every menu
--     permission it only ever hides the entry: the page still needs the permissions for what it does (view_transfers,
--     dispatch, view_requests, receive), and it needs the Lab section (section_lab) ticked as well.
--   * Every existing role gets it here, so nobody is left without the new entry until an admin unticks it. ADMIN is
--     locked and takes its permissions from the application code; it is updated here only so the stored row matches.
-- Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(r.permissions || array['page_lab_transfers']) as p
);
;

-- ===== 20261209000200_user_extra_locations.sql =====
-- More than one location for a person who cannot work at any location.
--
-- Everyone has one home location (users.home_location_id). A role with the work_any_location permission (Supervisor,
-- Admin) can already work anywhere and picks the place in the app bar (users.work_location_id, see
-- 20261023000100_work_location.sql). Every other role used to be fixed to the home location.
--
-- extra_location_ids lists the OTHER locations such a person may work at, besides home. With any, the app bar shows a
-- switcher limited to home plus these, and the choice is kept in work_location_id. For a role that can work anywhere
-- the list is ignored (it is kept, so it comes back if the role changes). Home never needs to be in the list.
--
-- An array rather than a join table, like item_types.lab_ids: it is read with the person's row on every request, so
-- it costs no extra trip to the database. Ids are checked against active locations when an admin saves the list.

alter table consumables.users
  add column extra_location_ids uuid[] not null default '{}'::uuid[];
;

-- ===== 20261210000100_lab_label_check_page.sql =====
-- Lab > Label check: the Label check page opened from the Lab section (the same page as Store and Outlet).
--
--   * page_lab_label_check turns that sidebar entry on or off per role (Admin > Roles > Lab > Label check). Like every menu
--     permission it only ever hides the entry: the page still needs check_labels, and it needs the Lab section
--     (section_lab) ticked as well.
--   * Every existing role gets it here, so nobody is left without the new entry until an admin unticks it. ADMIN is
--     locked and takes its permissions from the application code; it is updated here only so the stored row matches.
-- Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(r.permissions || array['page_lab_label_check']) as p
);
;

-- ===== 20261210000200_lab_stock_page.sql =====
-- Lab > Stock: the Stock page (stock and stock counts) opened from the Lab section, the same page as Store and Outlet.
--
--   * page_lab_stock turns that sidebar entry on or off per role (Admin > Roles > Lab > Stock). Like every menu permission it
--     only ever hides the entry: the page still needs view_location_stock and/or count_stock for what it shows, and it needs
--     the Lab section (section_lab) ticked as well.
--   * Every existing role gets it here, so nobody is left without the new entry until an admin unticks it. ADMIN is
--     locked and takes its permissions from the application code; it is updated here only so the stored row matches.
-- Safe to run again: a permission already on a role is not added twice.

update consumables.roles r
set permissions = (
  select coalesce(array_agg(distinct p order by p), '{}')
  from unnest(r.permissions || array['page_lab_stock']) as p
);
;

-- ===== 20261212000100_own_auth.sql =====
-- Our own login, replacing Supabase Auth.
--
--   * users.password_hash holds a scrypt hash (server/auth/password.ts). Null means the person cannot sign in until
--     their password is reset. No passwords are copied from the old system.
--   * sessions holds every signed-in browser and extension. Only a SHA-256 hash of each token is stored.
--   * Two staff IDs that differ only in punctuation or letter case ("UATH/STF/001", "uath.stf.001") are one login,
--     as before (lib/staff-id.ts), so they may not both exist.

alter table consumables.users
  add column if not exists password_hash text;

create unique index if not exists users_staff_key_unique
  on consumables.users ((btrim(regexp_replace(lower(staff_id), '[^a-z0-9]+', '.', 'g'), '.')));

create table if not exists consumables.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references consumables.users (id) on delete cascade,
  token_hash text not null unique,
  kind text not null check (kind in ('WEB', 'WEB_REMEMBER', 'EXT_ACCESS', 'EXT_REFRESH')),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists sessions_user_idx on consumables.sessions (user_id);
;

-- ===== 20261215000100_location_types_outlet.sql =====
-- A location is one of four kinds: a store, a lab, an outlet or a collection point.
-- Existing locations move over like this:
--   STORE stays STORE, LAB stays LAB
--   FAST-TRACK becomes LAB
--   GOPD becomes COLLECTION_POINT
--   every other location (wards, theatres, Amenity, EPU, LNG and so on) becomes OUTLET
-- service_role and external_system / external_id are left as they are; the transfer and issue rules still read them.

alter type consumables.location_type rename to location_type_old;

create type consumables.location_type as enum ('STORE', 'LAB', 'OUTLET', 'COLLECTION_POINT');

alter table consumables.locations
  alter column type type consumables.location_type
  using (
    case
      when code = 'FAST-TRACK' then 'LAB'
      when code = 'GOPD' then 'COLLECTION_POINT'
      when type::text = 'STORE' then 'STORE'
      when type::text = 'LAB' then 'LAB'
      else 'OUTLET'
    end
  )::consumables.location_type;

drop type consumables.location_type_old;
;

-- ===== 20261215000200_user_photo.sql =====
-- A profile picture for each staff account.
--
-- photo_path is the object's name in storage (server/storage/s3.ts), for example "staff-<uuid>.jpg". The file is
-- served to signed-in staff by app/api/staff-photo. Null means the person has no picture, and the app shows their
-- initials instead.

alter table consumables.users
  add column photo_path text;
;

-- ===== 20261215000300_must_change_pin.sql =====
-- Make a person choose their own PIN the first time they sign in.
--
-- must_change_password is true while the PIN is one an admin's action made for them: the generated first PIN of a new
-- account, or the generated PIN of an admin "Reset password". Until they pick their own on /change-pin, the app lets
-- them nowhere else (server/auth/session.ts, requireSession). Choosing a PIN themselves (the change page, or the
-- emailed "Forgot PIN" link) sets it back to false.
--
-- Accounts that already exist stay false, so nobody is stopped on their next sign-in by this change.

alter table consumables.users
  add column if not exists must_change_password boolean not null default false;
;

-- ===== 20261216000100_notifications_seen.sql =====
-- When each person last opened the notification bell.
--
-- The bell's list is worked out from records that already exist (the events ledger, stock requests and transfers), so
-- there is no notifications table. The only thing stored is this time: whatever happened after it shows as new. Existing
-- accounts start at the moment this runs, so nobody opens the bell to a count of old activity.

alter table consumables.users
  add column notifications_seen_at timestamptz not null default now();
;

-- ===== 20261216000200_worksheet_test_codes.sql =====
-- Which catalog tests feed a worksheet created in the app (Lab > Worksheets). A collected bottle carrying one of these
-- test codes shows in the worksheet's incoming register and Awaiting results. Worksheets already created start with none;
-- set them with the Tests button on the worksheet. Safe to run again.

alter table consumables.worksheet_definitions
  add column if not exists test_codes text[] not null default '{}'::text[];
;

-- ===== 20261216000300_test_reagents.sql =====
-- Reagents one run of a test uses (mL, litre, kg...). Saving a worksheet result takes them off the shelf; nothing moves
-- at issue (that is test_standard_items).
create table if not exists consumables.test_reagents (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references consumables.test_catalog (id) on delete cascade,
  item_type_id uuid not null references consumables.item_types (id) on delete cascade,
  quantity numeric(18, 6) not null check (quantity > 0 and quantity <= 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint test_reagents_test_item_uq unique (test_id, item_type_id)
);

create index if not exists test_reagents_item_idx on consumables.test_reagents (item_type_id);

drop trigger if exists test_reagents_updated_at on consumables.test_reagents;
create trigger test_reagents_updated_at before update on consumables.test_reagents
  for each row execute function consumables.set_updated_at();

alter table consumables.test_reagents enable row level security;
;

-- ===== 20261223000100_section_permissions.sql =====
-- Store, Outlet and Lab no longer share any tick (Admin > Roles). The plain code is the Store tick; Outlet and Lab store
-- their own copies as outlet:<code> and lab:<code>. This copies what each role holds today into those copies.
--
--   * Every role gets outlet: copies of its Store and Usage ticks. They only show a page when the Outlet section (or, for
--     Usage at an outlet, the Lab section) is ticked, as before.
--   * lab: copies go only to roles with the Lab section ticked. A role without it gets nothing at a lab until an admin
--     ticks Lab.
--   * ADMIN is locked and takes its permissions from the application code, so it is left alone.
--   * Safe to run again: a role that already has any outlet: or lab: tick is skipped, so later unticks are kept.

with codes as (
  select
    array[
      -- Store pages
      'page_dashboard', 'view_dashboard', 'page_transfers', 'view_transfers',
      'dispatch', 'cancel_transfer', 'page_requests', 'view_requests', 'create_request', 'review_requests', 'page_receive',
      'receive', 'page_stock', 'view_location_stock', 'count_stock', 'page_label_check', 'check_labels',
      -- Usage and Registers
      'page_issue', 'issue', 'approve_override', 'page_used_for_test', 'record_usage', 'page_return', 'view_returns',
      'return', 'manage_handoffs', 'page_void', 'void', 'page_registers', 'view_registers'
    ]::text[] as outlet,
    array[
      -- Lab > Transfers, Stock and Label check
      'view_transfers', 'dispatch', 'cancel_transfer', 'view_requests', 'create_request', 'review_requests', 'receive',
      'view_location_stock', 'count_stock', 'check_labels',
      -- Usage and Registers
      'page_issue', 'issue', 'approve_override', 'page_used_for_test', 'record_usage', 'page_return', 'view_returns',
      'return', 'manage_handoffs', 'page_void', 'void', 'page_registers', 'view_registers'
    ]::text[] as lab
)
update consumables.roles r
set permissions = r.permissions
  || array(select 'outlet:' || p from unnest(r.permissions) as p where p = any (codes.outlet))
  || array(select 'lab:' || p from unnest(r.permissions) as p where p = any (codes.lab) and 'section_lab' = any (r.permissions))
from codes
where not r.locked
  and not exists (select 1 from unnest(r.permissions) as p where p like 'outlet:%' or p like 'lab:%');
;

-- ===== 20261224000100_user_extra_roles.sql =====
-- A person can hold more than one role.
--
-- users.role stays as the first (main) role, so existing rows need no change. extra_role_codes holds any others.
-- What a person may do is everything any of their roles allows. Admin already holds everything, so the application
-- stores an admin as role = 'ADMIN' with no extra roles.
--
-- An array cannot have a foreign key: deleteRole() in roles.service.ts refuses to delete a role someone holds.

alter table consumables.users
  add column if not exists extra_role_codes text[] not null default '{}';
;

-- ===== 20261224000200_reagent_shortfalls.sql =====
-- Reagents a saved result used but the shelf did not hold. Listed on Used for test until someone deducts or dismisses
-- them; voiding the result cancels what is still open.
create table if not exists consumables.reagent_shortfalls (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references consumables.worksheet_results (id) on delete cascade,
  location_id uuid not null,
  item_type_id uuid not null references consumables.item_types (id) on delete cascade,
  quantity numeric(18, 6) not null check (quantity > 0),
  used_on date not null,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  settled_by uuid,
  settled_how text check (settled_how in ('DEDUCTED', 'DISMISSED', 'VOIDED'))
);

create index if not exists reagent_shortfalls_open_idx on consumables.reagent_shortfalls (location_id, item_type_id)
  where settled_at is null;

alter table consumables.reagent_shortfalls enable row level security;
;

-- ===== 20261230000100_live_events.sql =====
-- Tells the app when something the notification bell lists has changed, so open tabs need not keep asking.
--
-- The message is empty on purpose: each tab then fetches /api/notifications, which applies the person's own access.
-- Postgres sends it only when the transaction commits, and folds repeats within one transaction into one.

create function consumables.notify_bell_changed() returns trigger
language plpgsql as $$
begin
  perform pg_notify('bell_changed', '');
  return null;
end;
$$;

create trigger events_notify_bell
  after insert on consumables.events
  for each statement execute function consumables.notify_bell_changed();

create trigger transfers_notify_bell
  after insert or update on consumables.transfers
  for each statement execute function consumables.notify_bell_changed();

create trigger stock_requests_notify_bell
  after insert or update on consumables.stock_requests
  for each statement execute function consumables.notify_bell_changed();
;

-- ===== 20261230000200_chat.sql =====
-- Staff chat and complaints. A thread is between two people, from a person to a location, or a complaint about the system.
-- Who may read a thread is worked out from current records by chat_visible, so moving someone or changing the complaint
-- handlers takes effect at once.

create table consumables.chat_threads (
  id integer generated always as identity primary key,
  kind text not null check (kind in ('direct', 'location', 'complaint')),
  status text not null default 'open' check (status in ('open', 'closed')),
  created_by uuid not null references consumables.users (id),
  peer_id uuid references consumables.users (id),
  location_id uuid references consumables.locations (id),
  updated_at timestamptz not null default now(),
  check ((kind = 'direct') = (peer_id is not null)),
  check ((kind = 'location') = (location_id is not null))
);
-- One conversation per pair of people.
create unique index chat_one_direct on consumables.chat_threads (least(created_by, peer_id), greatest(created_by, peer_id))
  where kind = 'direct';
create index chat_threads_recent on consumables.chat_threads (updated_at desc);

create table consumables.chat_messages (
  id integer generated always as identity primary key,
  thread_id integer not null references consumables.chat_threads (id) on delete cascade,
  sender_id uuid not null references consumables.users (id),
  body text not null default '' check (char_length(body) <= 2000),
  file_key text,
  file_name text,
  file_type text,
  created_at timestamptz not null default now(),
  check (body <> '' or file_key is not null)
);
create index chat_messages_thread on consumables.chat_messages (thread_id, id);

create table consumables.chat_reads (
  thread_id integer not null references consumables.chat_threads (id) on delete cascade,
  user_id uuid not null references consumables.users (id) on delete cascade,
  last_message_id integer not null,
  primary key (thread_id, user_id)
);

-- Who sees complaints, besides admins: each row is a role or one person.
create table consumables.chat_complaint_handlers (
  role_code text unique,
  user_id uuid unique references consumables.users (id) on delete cascade,
  check ((role_code is null) <> (user_id is null))
);

create function consumables.chat_visible(t consumables.chat_threads, u consumables.users) returns boolean
language sql stable as $$
  select u.active and (
    u.id = t.created_by
    or coalesce(u.id = t.peer_id, false)
    or (t.kind = 'location' and (coalesce(u.home_location_id = t.location_id, false) or t.location_id = any(u.extra_location_ids)))
    or (t.kind = 'complaint' and (
      u.role::text = 'ADMIN' or 'ADMIN' = any(u.extra_role_codes)
      or exists (select 1 from consumables.chat_complaint_handlers h
                 where h.user_id = u.id or h.role_code = u.role::text or h.role_code = any(u.extra_role_codes))
    ))
  )
$$;

create function consumables.chat_audience(thread integer) returns setof uuid
language sql stable as $$
  select u.id from consumables.users u, consumables.chat_threads t
  where t.id = thread and consumables.chat_visible(t, u)
$$;

create function consumables.notify_chat_changed() returns trigger
language plpgsql as $$
begin
  perform pg_notify('chat_changed', new.id::text);
  return null;
end;
$$;

create trigger chat_threads_notify
  after insert or update on consumables.chat_threads
  for each row execute function consumables.notify_chat_changed();
;

-- ===== 20261230000300_chat_files.sql =====
-- A chat message can carry several files, so they move to their own table. The service still refuses a message with
-- neither text nor a file.

create table consumables.chat_files (
  id integer generated always as identity primary key,
  message_id integer not null references consumables.chat_messages (id) on delete cascade,
  file_key text not null,
  file_name text not null,
  file_type text not null
);
create index chat_files_message on consumables.chat_files (message_id);

insert into consumables.chat_files (message_id, file_key, file_name, file_type)
select id, file_key, file_name, file_type from consumables.chat_messages where file_key is not null;

-- Dropping file_key also drops the "text or file" check.
alter table consumables.chat_messages drop column file_key, drop column file_name, drop column file_type;
;

-- ===== 20261230000400_link_corrections.sql =====
-- Orphan issues: a wrong investigation number on an issue can be corrected to one of the same patient's
-- recorded investigations. The events ledger is left as it was; this table keeps what was changed, by whom.
create table consumables.link_corrections (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references consumables.links (id),
  old_ref text not null,
  new_ref text not null,
  corrected_by uuid not null references consumables.users (id),
  corrected_at timestamptz not null default now()
);
create index link_corrections_link_idx on consumables.link_corrections (link_id);

alter table consumables.link_corrections enable row level security;
;

-- ===== 20261230000500_import_patient_details.sql =====
-- The patient's name, sex, age and phone for an investigation opened on the portal, so Orphan issues can fill the
-- Issue register without anyone typing them. patient_name and patient_phone are ENCRYPTED by the app.
alter table consumables.investigation_imports
  add column patient_name text,
  add column patient_sex text,
  add column patient_age_text text,
  add column patient_phone text;
;

-- ===== 20261230000600_clear_registered_patient_details.sql =====
-- Patient details held on investigation_imports are only needed until the patient is on the Issue register. The app
-- clears them from now on; this clears the ones already saved for patients who are registered.
update consumables.investigation_imports i
set patient_name = null, patient_sex = null, patient_age_text = null, patient_phone = null
where i.patient_name is not null
  and exists (
    select 1
    from consumables.links l
    join consumables.issue_register_entries r on r.issue_event_id = l.issue_event_id
    where l.patient_hospital_no_idx = i.patient_hospital_no_idx
       or (l.reference_type = 'INVESTIGATION' and l.reference_ref = i.investigation_ref)
  );
;

-- ===== 20261230000700_bottle_label_printed.sql =====
-- Which bottle labels have been printed, the same checklist packs already have (20261027000200). A label counts as
-- printed when its PDF or printer job is produced; the preview does not count.
--
-- Kept in its own table, not on consumables.units: updating a unit moves its updated_at, which the Stock lists are
-- ordered by. Bottles that exist today start as not printed. Safe to run again.

create table if not exists consumables.unit_label_prints (
  unit_id uuid primary key references consumables.units (id) on delete cascade,
  printed_at timestamptz not null default now(),
  print_count integer not null default 1 check (print_count > 0)
);

-- Same as every other table: RLS on, no policies (server-only access through the service role).
alter table consumables.unit_label_prints enable row level security;
;

-- ===== 20261231000000_batch_expiry_changes.sql =====
-- Who changed a batch's expiry date, from what, to what, and why.
create table consumables.batch_expiry_changes (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references consumables.batches (id),
  location_id uuid not null references consumables.locations (id),
  user_id uuid not null references consumables.users (id),
  old_expiry date,
  new_expiry date not null,
  reason text not null,
  changed_at timestamptz not null default now()
);
create index on consumables.batch_expiry_changes (batch_id, changed_at desc);
alter table consumables.batch_expiry_changes enable row level security;
;

-- ===== 20261231000100_store_item_types.sql =====
-- Item types can now be opened from the Store section (Store > Item types) as well as from Lab.
--
--   * view_item_types and manage_item_types become ticks that each section holds separately: the plain code is the Store
--     tick and lab:<code> is the Lab one. Roles with the Lab section get lab: copies of what they hold, so nothing changes
--     at a lab.
--   * The Store keeper and Supervisor roles get the Store page, with adding, editing and switching off.
--   * ADMIN is locked and takes its permissions from the application code, so it is left alone.

update consumables.roles r
set permissions = r.permissions
  || array(
    select 'lab:' || p from unnest(r.permissions) as p
    where p in ('view_item_types', 'manage_item_types') and not ('lab:' || p = any (r.permissions))
  )
where not r.locked and 'section_lab' = any (r.permissions);

update consumables.roles r
set permissions = r.permissions
  || array(
    select p from unnest(array['page_store_item_types', 'view_item_types', 'manage_item_types']) as p
    where not (p = any (r.permissions))
  )
where not r.locked and r.code in ('STORE_KEEPER', 'SUPERVISOR');
;

-- ===== 20261231000200_clear_cold_storage_and_destinations.sql =====
-- "Needs cold storage" and "Can be sent to" were removed from the item type form, so clear
-- them on existing items too: no "Keep cold" tags, and every item may be sent anywhere.
update consumables.item_types
set cold_storage = false,
    allowed_service_roles = null
where cold_storage
   or allowed_service_roles is not null;
;

-- ===== 20261231000300_merge_count_units.sql =====
-- The unit list was shortened: each, Tube and Bottle are now "Pieces", and Box is now "Pack".
-- Stock figures do not change, only the word they are counted in.

-- A "Pack" item with a pack size above 1 lists its per-test quantity in pieces (a Box item listed it in
-- boxes), so convert those first, while the old unit still says which rows they are.
update consumables.test_standard_items t
set quantity = least(t.quantity * i.pack_size, 100000)
from consumables.item_types i
where i.id = t.item_type_id
  and lower(trim(i.unit_of_measure)) in ('box', 'boxes')
  and i.pack_size > 1;

update consumables.item_types
set unit_of_measure = 'Pack'
where lower(trim(unit_of_measure)) in ('box', 'boxes');

update consumables.item_types
set unit_of_measure = 'Pieces'
where lower(trim(unit_of_measure)) in ('each', 'tube', 'tubes', 'bottle', 'bottles');

alter table consumables.item_types alter column unit_of_measure set default 'Pieces';
;

-- ===== 20261231000400_merge_vial_and_kit_units.sql =====
-- Vial is now "Pieces" and Kit is now "Pack". Stock figures do not change.

-- As for Box in 20261231000300: a Pack with a pack size above 1 lists its per-test quantity in pieces.
update consumables.test_standard_items t
set quantity = least(t.quantity * i.pack_size, 100000)
from consumables.item_types i
where i.id = t.item_type_id
  and lower(trim(i.unit_of_measure)) in ('kit', 'kits')
  and i.pack_size > 1;

update consumables.item_types
set unit_of_measure = 'Pack'
where lower(trim(unit_of_measure)) in ('kit', 'kits');

update consumables.item_types
set unit_of_measure = 'Pieces'
where lower(trim(unit_of_measure)) in ('vial', 'vials');
;

-- ===== 20261231000500_location_reorder_levels.sql =====
-- A place's own reorder level for an item. A place with no row uses the item type's reorder level.
create table consumables.location_reorder_levels (
  location_id uuid not null references consumables.locations (id) on delete cascade,
  item_type_id uuid not null references consumables.item_types (id) on delete cascade,
  reorder_level numeric(18, 6) not null check (reorder_level >= 0),
  updated_by uuid references consumables.users (id),
  updated_at timestamptz not null default now(),
  primary key (location_id, item_type_id)
);
create index on consumables.location_reorder_levels (item_type_id);
alter table consumables.location_reorder_levels enable row level security;
;

-- ===== 20261231000600_container_amount.sql =====
-- How much one bottle holds (in the item's unit), for a reagent counted in tests. Such an item's pack size is its tests
-- per bottle, so the size needs a place of its own. Other measured reagents keep the size in pack_size.
alter table consumables.item_types
  add column container_amount numeric(18, 6) check (container_amount > 0);
;

-- ===== 20261231000700_container_unit.sql =====
-- A reagent counted in tests is stocked in bottles, so its unit of measure is "Bottle". What is inside (mL, litre, g)
-- moves to its own column beside container_amount.
alter table consumables.item_types add column container_unit text;

update consumables.item_types
set container_unit = unit_of_measure, unit_of_measure = 'Bottle'
where tests_per_unit is not null;
;

-- ===== 20261231000800_pack_amounts.sql =====
-- A bottle label for a reagent measured in mL, litres and so on. The stock ledger stays in that unit; the label
-- remembers how much its bottle held and how much is left, so decimals (0.5 mL) work.
-- Both are null for every other pack label, which still counts as one.
alter table consumables.packs
  add column amount_per_label numeric(18, 6),
  add column amount_remaining numeric(18, 6),
  add constraint packs_amount_pair check ((amount_per_label is null) = (amount_remaining is null)),
  add constraint packs_amount_range check (
    amount_per_label is null
    or (amount_per_label > 0 and amount_remaining >= 0 and amount_remaining <= amount_per_label)
  );
;

-- ===== 20261231000900_fractional_pieces.sql =====
-- Parts of a test. A reagent counted in tests can be used by a catalog test in less than one test's worth (100 tests
-- in a 100 mL bottle, a test that uses 0.5 mL), so loose pieces have to hold fractions: 99.5 tests left.
--
-- Every existing value is kept exactly. The app still asks for whole numbers wherever a piece is a physical thing.
-- v_loose_pieces reads events.pieces, so it is dropped first and recreated, returning double precision like the other
-- quantity views. No event row is updated, so the ledger stays append-only.

drop view if exists consumables.v_loose_pieces;

alter table consumables.events
  alter column pieces type numeric(18, 6);

alter table consumables.packs
  alter column pieces_remaining type numeric(18, 6);

alter table consumables.stock_count_lines
  alter column counted_pieces type numeric(18, 6),
  alter column expected_pieces type numeric(18, 6);

-- From 20261103000300_conversion_void.sql. Only the cast changed.
create view consumables.v_loose_pieces with (security_invoker = true) as
select
  e.batch_id,
  e.location_id,
  sum(
    case
      when e.type in ('OPENED', 'RECEIVED', 'FOUND', 'CONVERTED_IN', 'CONVERTED_OUT_VOIDED') then e.pieces
      when e.type in ('DISPATCHED', 'ISSUED', 'USED', 'CONVERTED_OUT', 'CONVERTED_IN_VOIDED') then -e.pieces
      when e.type = 'ADJUSTED' and coalesce(e.payload ->> 'piecesDirection', '') = 'REMOVE' then -e.pieces
      when e.type = 'ADJUSTED' then e.pieces
      else 0
    end
  )::double precision as loose
from consumables.events e
where e.unit_id is null and e.batch_id is not null and e.pieces > 0
group by e.batch_id, e.location_id;
;

-- ===== 20261231001000_pack_opened_at.sql =====
-- A bottle can be opened at the start of the day, before anything is taken from it. Until now "opened" meant "holds
-- less than when full", which a bottle opened and not yet used does not. Null: not opened, or opened before this.
alter table consumables.packs
  add column opened_at timestamptz;
;

-- ===== 20270101000100_conversion_category.sql =====
-- A fourth item type category: CONVERSION. Only items in it can be taken by a lab conversion.
-- They are quantity items and are never counted in tests. Existing rows are left as they are: move an item into the
-- category on its item type form.

alter table consumables.item_types
  drop constraint item_types_category_check;

alter table consumables.item_types
  add constraint item_types_category_check
  check (category in ('SAMPLE_CONTAINER', 'REAGENT', 'LAB_SUPPLY', 'CONVERSION'));
;

-- ===== 20270101000200_notification_reads.sql =====
-- Notifications are read one at a time. notifications_seen_at is now when the person last chose "Mark all as read";
-- the ids of lines opened one by one since then are kept here.

alter table consumables.users
  add column notifications_read_ids text[] not null default '{}';
;
