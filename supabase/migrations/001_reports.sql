-- 001_reports.sql
-- Idempotent schema, legacy-table upgrade, indexes, RLS policies, API grants,
-- vote trigger, and realtime setup for public.reports and public.report_votes.
-- Does not drop tables, delete data, or touch public.profiles.

-- 1. Table: public.reports (create if missing)
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz default now(),
  reporter_id uuid references auth.users(id),
  lat double precision not null,
  lng double precision not null,
  category text not null check (
    category in (
      'waterlogging',
      'fallen_tree',
      'dug_up_road',
      'blocked_lane',
      'other'
    )
  ),
  photo_url text,
  status text not null default 'pending' check (
    status in ('pending', 'active', 'unverified', 'resolved')
  ),
  ai_is_obstruction boolean,
  ai_type text,
  ai_severity text check (ai_severity in ('passable', 'partial', 'blocked')),
  ai_confidence real,
  ai_notes text,
  resolved_at timestamptz,
  last_confirmed_at timestamptz default now()
);

-- 1b. Safely upgrade an existing public.reports table from an older schema
-- (e.g. latitude, longitude, obstruction_type, severity) without dropping
-- tables, removing legacy columns, or deleting existing rows.
do $$
declare
  v_id_type text;
  v_has_pk_or_unique boolean;
  v_has_latitude boolean;
  v_has_longitude boolean;
  v_has_obstruction_type boolean;
  v_is_nullable text;
  v_has_invalid_rows boolean;
  v_legacy_col record;
begin
  select format_type(a.atttypid, a.atttypmod)
  into v_id_type
  from pg_attribute a
  where a.attrelid = 'public.reports'::regclass
    and a.attname = 'id'
    and not a.attisdropped;

  if v_id_type is null then
    alter table public.reports
      add column id uuid default gen_random_uuid();
  elsif v_id_type <> 'uuid' then
    raise exception
      'Existing public.reports.id has type %, expected uuid for report_votes.report_id foreign key.',
      v_id_type;
  end if;

  update public.reports
    set id = gen_random_uuid()
    where id is null;

  select is_nullable into v_is_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = 'reports' and column_name = 'id';
  if v_is_nullable = 'YES' then
    alter table public.reports alter column id set not null;
  end if;

  -- Ensure public.reports(id) can be referenced by public.report_votes(report_id).
  select exists (
    select 1
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any (c.conkey)
    where c.conrelid = 'public.reports'::regclass
      and c.contype in ('p', 'u')
      and array_length(c.conkey, 1) = 1
      and a.attname = 'id'
      and not a.attisdropped
  )
  into v_has_pk_or_unique;

  if not v_has_pk_or_unique then
    if exists (
      select 1
      from public.reports
      group by id
      having count(*) > 1
    ) then
      raise exception
        'Existing public.reports contains duplicate id values; cannot add primary key or unique constraint safely.';
    end if;

    if exists (
      select 1
      from pg_constraint
      where conrelid = 'public.reports'::regclass
        and contype = 'p'
    ) then
      alter table public.reports
        add constraint reports_id_unique unique (id);
    else
      alter table public.reports
        add constraint reports_pkey primary key (id);
    end if;
  end if;

  -- Add any missing target columns safely (nullable first where backfill is needed).
  alter table public.reports add column if not exists created_at timestamptz default now();
  alter table public.reports add column if not exists reporter_id uuid;
  alter table public.reports add column if not exists lat double precision;
  alter table public.reports add column if not exists lng double precision;
  alter table public.reports add column if not exists category text;
  alter table public.reports add column if not exists photo_url text;
  alter table public.reports add column if not exists status text default 'pending';
  alter table public.reports add column if not exists ai_is_obstruction boolean;
  alter table public.reports add column if not exists ai_type text;
  alter table public.reports add column if not exists ai_severity text;
  alter table public.reports add column if not exists ai_confidence real;
  alter table public.reports add column if not exists ai_notes text;
  alter table public.reports add column if not exists resolved_at timestamptz;
  alter table public.reports add column if not exists last_confirmed_at timestamptz default now();

  -- Ensure expected defaults on existing columns.
  alter table public.reports alter column id set default gen_random_uuid();
  alter table public.reports alter column created_at set default now();
  alter table public.reports alter column status set default 'pending';
  alter table public.reports alter column last_confirmed_at set default now();

  -- Detect older schema columns dynamically.
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'reports' and column_name = 'latitude'
  ) into v_has_latitude;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'reports' and column_name = 'longitude'
  ) into v_has_longitude;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'reports' and column_name = 'obstruction_type'
  ) into v_has_obstruction_type;

  -- Backfill lat/lng from older latitude/longitude columns when present.
  if v_has_latitude then
    execute $sql$
      update public.reports
      set lat = nullif(trim(latitude::text), '')::double precision
      where lat is null
        and latitude is not null
        and trim(latitude::text) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$'
    $sql$;
  end if;

  if v_has_longitude then
    execute $sql$
      update public.reports
      set lng = nullif(trim(longitude::text), '')::double precision
      where lng is null
        and longitude is not null
        and trim(longitude::text) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$'
    $sql$;
  end if;

  -- If older schema columns exist with NOT NULL constraints, relax them so
  -- inserts using the new schema (lat, lng, category) do not fail while still
  -- preserving those legacy columns and their existing data.
  for v_legacy_col in
    select column_name
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'reports'
      and column_name in ('latitude', 'longitude', 'obstruction_type', 'severity')
      and is_nullable = 'NO'
  loop
    execute format(
      'alter table public.reports alter column %I drop not null',
      v_legacy_col.column_name
    );
  end loop;

  -- Backfill category (mapping recognizable obstruction_type values if present).
  if v_has_obstruction_type then
    execute $sql$
      update public.reports
      set category = case
        when lower(regexp_replace(trim(coalesce(obstruction_type::text, '')), '[[:space:]-]+', '_', 'g')) in (
          'waterlogging',
          'fallen_tree',
          'dug_up_road',
          'blocked_lane',
          'other'
        ) then lower(regexp_replace(trim(obstruction_type::text), '[[:space:]-]+', '_', 'g'))
        else 'other'
      end
      where category is null
    $sql$;
  else
    update public.reports
    set category = 'other'
    where category is null;
  end if;

  -- Backfill status and last_confirmed_at for existing rows where null.
  update public.reports
  set status = 'pending'
  where status is null;

  update public.reports
  set last_confirmed_at = coalesce(created_at, now())
  where last_confirmed_at is null;

  -- Enforce NOT NULL on lat/lng when all existing rows are populated;
  -- otherwise add a NOT VALID check constraint so new writes require coordinates
  -- without failing on legacy null rows.
  select is_nullable into v_is_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = 'reports' and column_name = 'lat';

  if v_is_nullable = 'YES' then
    if not exists (select 1 from public.reports where lat is null) then
      alter table public.reports alter column lat set not null;
    elsif not exists (
      select 1 from pg_constraint
      where conrelid = 'public.reports'::regclass
        and conname = 'reports_lat_not_null_check'
    ) then
      alter table public.reports
        add constraint reports_lat_not_null_check check (lat is not null) not valid;
    end if;
  end if;

  select is_nullable into v_is_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = 'reports' and column_name = 'lng';

  if v_is_nullable = 'YES' then
    if not exists (select 1 from public.reports where lng is null) then
      alter table public.reports alter column lng set not null;
    elsif not exists (
      select 1 from pg_constraint
      where conrelid = 'public.reports'::regclass
        and conname = 'reports_lng_not_null_check'
    ) then
      alter table public.reports
        add constraint reports_lng_not_null_check check (lng is not null) not valid;
    end if;
  end if;

  -- category and status were backfilled above, so NOT NULL is always safe.
  select is_nullable into v_is_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = 'reports' and column_name = 'category';
  if v_is_nullable = 'YES' then
    alter table public.reports alter column category set not null;
  end if;

  select is_nullable into v_is_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = 'reports' and column_name = 'status';
  if v_is_nullable = 'YES' then
    alter table public.reports alter column status set not null;
  end if;

  -- Ensure foreign key on reporter_id -> auth.users(id) exists.
  if not exists (
    select 1
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any (c.conkey)
    where c.conrelid = 'public.reports'::regclass
      and c.contype = 'f'
      and c.confrelid = 'auth.users'::regclass
      and a.attname = 'reporter_id'
      and not a.attisdropped
  ) then
    select exists (
      select 1
      from public.reports r
      where r.reporter_id is not null
        and not exists (select 1 from auth.users u where u.id = r.reporter_id)
    ) into v_has_invalid_rows;

    if v_has_invalid_rows then
      alter table public.reports
        add constraint reports_reporter_id_fkey
        foreign key (reporter_id) references auth.users(id) not valid;
    else
      alter table public.reports
        add constraint reports_reporter_id_fkey
        foreign key (reporter_id) references auth.users(id);
    end if;
  end if;

  -- Ensure CHECK constraints exist for category, status, and ai_severity.
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.reports'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%category%'
      and pg_get_constraintdef(oid) ilike '%waterlogging%'
  ) then
    select exists (
      select 1 from public.reports
      where category not in (
        'waterlogging', 'fallen_tree', 'dug_up_road', 'blocked_lane', 'other'
      )
    ) into v_has_invalid_rows;

    if v_has_invalid_rows then
      alter table public.reports
        add constraint reports_category_check
        check (category in ('waterlogging', 'fallen_tree', 'dug_up_road', 'blocked_lane', 'other'))
        not valid;
    else
      alter table public.reports
        add constraint reports_category_check
        check (category in ('waterlogging', 'fallen_tree', 'dug_up_road', 'blocked_lane', 'other'));
    end if;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.reports'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
      and pg_get_constraintdef(oid) ilike '%unverified%'
  ) then
    select exists (
      select 1 from public.reports
      where status not in ('pending', 'active', 'unverified', 'resolved')
    ) into v_has_invalid_rows;

    if v_has_invalid_rows then
      alter table public.reports
        add constraint reports_status_check
        check (status in ('pending', 'active', 'unverified', 'resolved'))
        not valid;
    else
      alter table public.reports
        add constraint reports_status_check
        check (status in ('pending', 'active', 'unverified', 'resolved'));
    end if;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.reports'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%ai_severity%'
      and pg_get_constraintdef(oid) ilike '%passable%'
  ) then
    select exists (
      select 1 from public.reports
      where ai_severity is not null
        and ai_severity not in ('passable', 'partial', 'blocked')
    ) into v_has_invalid_rows;

    if v_has_invalid_rows then
      alter table public.reports
        add constraint reports_ai_severity_check
        check (ai_severity in ('passable', 'partial', 'blocked'))
        not valid;
    else
      alter table public.reports
        add constraint reports_ai_severity_check
        check (ai_severity in ('passable', 'partial', 'blocked'));
    end if;
  end if;
end
$$;

-- 2. Table: public.report_votes (create if missing)
create table if not exists public.report_votes (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports(id) on delete cascade,
  voter_id uuid not null references auth.users(id),
  still_blocked boolean not null,
  created_at timestamptz default now(),
  unique (report_id, voter_id)
);

-- 2b. Safely verify and upgrade an existing public.report_votes table
-- without dropping tables or deleting data; fail clearly if an unsafe
-- conversion would be required.
do $$
declare
  v_col_type text;
  v_is_nullable text;
  v_has_rows boolean;
  v_has_pk_or_unique boolean;
  v_has_unique_vote boolean;
  v_fk record;
  v_has_report_fk boolean := false;
  v_has_voter_fk boolean := false;
begin
  select exists (select 1 from public.report_votes) into v_has_rows;

  -- Verify/add id (uuid, NOT NULL, default gen_random_uuid(), PK or unique).
  select format_type(a.atttypid, a.atttypmod)
  into v_col_type
  from pg_attribute a
  where a.attrelid = 'public.report_votes'::regclass
    and a.attname = 'id'
    and not a.attisdropped;

  if v_col_type is null then
    alter table public.report_votes
      add column id uuid default gen_random_uuid();
  elsif v_col_type <> 'uuid' then
    raise exception
      'Existing public.report_votes.id has type %, expected uuid. Manual migration is required to avoid data loss.',
      v_col_type;
  end if;

  alter table public.report_votes alter column id set default gen_random_uuid();
  update public.report_votes set id = gen_random_uuid() where id is null;

  select is_nullable into v_is_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = 'report_votes' and column_name = 'id';
  if v_is_nullable = 'YES' then
    alter table public.report_votes alter column id set not null;
  end if;

  select exists (
    select 1
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any (c.conkey)
    where c.conrelid = 'public.report_votes'::regclass
      and c.contype in ('p', 'u')
      and array_length(c.conkey, 1) = 1
      and a.attname = 'id'
      and not a.attisdropped
  )
  into v_has_pk_or_unique;

  if not v_has_pk_or_unique then
    if exists (
      select 1
      from public.report_votes
      group by id
      having count(*) > 1
    ) then
      raise exception
        'Existing public.report_votes contains duplicate id values; cannot add primary key safely.';
    end if;

    if exists (
      select 1
      from pg_constraint
      where conrelid = 'public.report_votes'::regclass
        and contype = 'p'
    ) then
      alter table public.report_votes
        add constraint report_votes_id_unique unique (id);
    else
      alter table public.report_votes
        add constraint report_votes_pkey primary key (id);
    end if;
  end if;

  -- Verify/add report_id (uuid, NOT NULL).
  select format_type(a.atttypid, a.atttypmod)
  into v_col_type
  from pg_attribute a
  where a.attrelid = 'public.report_votes'::regclass
    and a.attname = 'report_id'
    and not a.attisdropped;

  if v_col_type is null then
    if v_has_rows then
      raise exception
        'Existing public.report_votes is missing required column report_id and already contains rows that cannot be safely backfilled.';
    end if;
    alter table public.report_votes add column report_id uuid not null;
  elsif v_col_type <> 'uuid' then
    raise exception
      'Existing public.report_votes.report_id has type %, expected uuid. Manual migration is required to avoid data loss.',
      v_col_type;
  else
    select is_nullable into v_is_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = 'report_votes' and column_name = 'report_id';
    if v_is_nullable = 'YES' then
      if exists (select 1 from public.report_votes where report_id is null) then
        raise exception
          'Existing public.report_votes contains NULL report_id values; cannot enforce NOT NULL without losing or fixing rows.';
      end if;
      alter table public.report_votes alter column report_id set not null;
    end if;
  end if;

  -- Verify/add voter_id (uuid, NOT NULL).
  select format_type(a.atttypid, a.atttypmod)
  into v_col_type
  from pg_attribute a
  where a.attrelid = 'public.report_votes'::regclass
    and a.attname = 'voter_id'
    and not a.attisdropped;

  if v_col_type is null then
    if v_has_rows then
      raise exception
        'Existing public.report_votes is missing required column voter_id and already contains rows that cannot be safely backfilled.';
    end if;
    alter table public.report_votes add column voter_id uuid not null;
  elsif v_col_type <> 'uuid' then
    raise exception
      'Existing public.report_votes.voter_id has type %, expected uuid. Manual migration is required to avoid data loss.',
      v_col_type;
  else
    select is_nullable into v_is_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = 'report_votes' and column_name = 'voter_id';
    if v_is_nullable = 'YES' then
      if exists (select 1 from public.report_votes where voter_id is null) then
        raise exception
          'Existing public.report_votes contains NULL voter_id values; cannot enforce NOT NULL without losing or fixing rows.';
      end if;
      alter table public.report_votes alter column voter_id set not null;
    end if;
  end if;

  -- Verify/add still_blocked (boolean, NOT NULL).
  select format_type(a.atttypid, a.atttypmod)
  into v_col_type
  from pg_attribute a
  where a.attrelid = 'public.report_votes'::regclass
    and a.attname = 'still_blocked'
    and not a.attisdropped;

  if v_col_type is null then
    if v_has_rows then
      raise exception
        'Existing public.report_votes is missing required column still_blocked and already contains rows that cannot be safely backfilled.';
    end if;
    alter table public.report_votes add column still_blocked boolean not null;
  elsif v_col_type <> 'boolean' then
    raise exception
      'Existing public.report_votes.still_blocked has type %, expected boolean. Manual migration is required to avoid data loss.',
      v_col_type;
  else
    select is_nullable into v_is_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = 'report_votes' and column_name = 'still_blocked';
    if v_is_nullable = 'YES' then
      if exists (select 1 from public.report_votes where still_blocked is null) then
        raise exception
          'Existing public.report_votes contains NULL still_blocked values; cannot enforce NOT NULL without losing or fixing rows.';
      end if;
      alter table public.report_votes alter column still_blocked set not null;
    end if;
  end if;

  -- Verify/add created_at (timestamptz, default now()).
  select format_type(a.atttypid, a.atttypmod)
  into v_col_type
  from pg_attribute a
  where a.attrelid = 'public.report_votes'::regclass
    and a.attname = 'created_at'
    and not a.attisdropped;

  if v_col_type is null then
    alter table public.report_votes add column created_at timestamptz default now();
  elsif v_col_type <> 'timestamp with time zone' then
    raise exception
      'Existing public.report_votes.created_at has type %, expected timestamp with time zone. Manual migration is required to avoid data loss.',
      v_col_type;
  end if;

  alter table public.report_votes alter column created_at set default now();

  -- Verify/add foreign key report_id -> public.reports(id) ON DELETE CASCADE.
  for v_fk in
    select
      c.conname,
      c.confrelid,
      c.confdeltype,
      fa.attname as ref_col
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any (c.conkey)
    join pg_attribute fa
      on fa.attrelid = c.confrelid
     and fa.attnum = any (c.confkey)
    where c.conrelid = 'public.report_votes'::regclass
      and c.contype = 'f'
      and array_length(c.conkey, 1) = 1
      and array_length(c.confkey, 1) = 1
      and a.attname = 'report_id'
      and not a.attisdropped
      and not fa.attisdropped
  loop
    if v_fk.confrelid <> 'public.reports'::regclass or v_fk.ref_col <> 'id' then
      raise exception
        'Existing foreign key % on public.report_votes(report_id) references %(%), expected public.reports(id).',
        v_fk.conname,
        v_fk.confrelid::regclass,
        v_fk.ref_col;
    end if;

    if v_fk.confdeltype = 'c' then
      v_has_report_fk := true;
    else
      execute format(
        'alter table public.report_votes drop constraint %I',
        v_fk.conname
      );
    end if;
  end loop;

  if not v_has_report_fk then
    if exists (
      select 1
      from public.report_votes rv
      where not exists (select 1 from public.reports r where r.id = rv.report_id)
    ) then
      raise exception
        'Existing public.report_votes contains orphaned report_id values not present in public.reports; cannot add foreign key without deleting data.';
    end if;

    alter table public.report_votes
      add constraint report_votes_report_id_fkey
      foreign key (report_id) references public.reports(id) on delete cascade;
  end if;

  -- Verify/add foreign key voter_id -> auth.users(id).
  for v_fk in
    select
      c.conname,
      c.confrelid,
      fa.attname as ref_col
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = any (c.conkey)
    join pg_attribute fa
      on fa.attrelid = c.confrelid
     and fa.attnum = any (c.confkey)
    where c.conrelid = 'public.report_votes'::regclass
      and c.contype = 'f'
      and array_length(c.conkey, 1) = 1
      and array_length(c.confkey, 1) = 1
      and a.attname = 'voter_id'
      and not a.attisdropped
      and not fa.attisdropped
  loop
    if v_fk.confrelid <> 'auth.users'::regclass or v_fk.ref_col <> 'id' then
      raise exception
        'Existing foreign key % on public.report_votes(voter_id) references %(%), expected auth.users(id).',
        v_fk.conname,
        v_fk.confrelid::regclass,
        v_fk.ref_col;
    end if;

    v_has_voter_fk := true;
  end loop;

  if not v_has_voter_fk then
    if exists (
      select 1
      from public.report_votes rv
      where not exists (select 1 from auth.users u where u.id = rv.voter_id)
    ) then
      raise exception
        'Existing public.report_votes contains orphaned voter_id values not present in auth.users; cannot add foreign key without deleting data.';
    end if;

    alter table public.report_votes
      add constraint report_votes_voter_id_fkey
      foreign key (voter_id) references auth.users(id);
  end if;

  -- Verify/add unique (report_id, voter_id) constraint.
  select exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.report_votes'::regclass
      and c.contype in ('p', 'u')
      and array_length(c.conkey, 1) = 2
      and (
        select array_agg(a.attname::text order by a.attname)
        from pg_attribute a
        where a.attrelid = c.conrelid
          and a.attnum = any (c.conkey)
          and not a.attisdropped
      ) = array['report_id', 'voter_id']
  )
  into v_has_unique_vote;

  if not v_has_unique_vote then
    if exists (
      select 1
      from public.report_votes
      group by report_id, voter_id
      having count(*) > 1
    ) then
      raise exception
        'Existing public.report_votes contains duplicate (report_id, voter_id) rows; cannot add unique constraint without deleting data.';
    end if;

    alter table public.report_votes
      add constraint report_votes_report_id_voter_id_key
      unique (report_id, voter_id);
  end if;
end
$$;

-- 3. Indexes
create index if not exists idx_reports_status
  on public.reports (status);

create index if not exists idx_reports_created_at
  on public.reports (created_at);

create index if not exists idx_report_votes_report_id
  on public.report_votes (report_id);

-- 4. Row Level Security (RLS) & API Table Grants
alter table public.reports enable row level security;
alter table public.report_votes enable row level security;

-- Remove ALL existing policies on public.reports and public.report_votes
-- (including any conflicting legacy policies with arbitrary names) so ONLY
-- the requested policies remain. Does NOT touch public.profiles or other tables.
do $$
declare
  v_policy record;
begin
  for v_policy in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('reports', 'report_votes')
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      v_policy.policyname,
      v_policy.schemaname,
      v_policy.tablename
    );
  end loop;
end
$$;

-- public.reports policies ONLY:
-- - anyone can SELECT
-- - authenticated users can INSERT only with reporter_id = auth.uid() and status = 'pending'
-- - NO client UPDATE or DELETE policy (server uses service_role to update AI fields)
create policy "reports_select_all"
  on public.reports
  for select
  to public
  using (true);

create policy "reports_insert_authenticated_own_pending"
  on public.reports
  for insert
  to authenticated
  with check (
    reporter_id = auth.uid()
    and status = 'pending'
  );

-- public.report_votes policies ONLY:
-- - anyone can SELECT
-- - authenticated users can INSERT only with voter_id = auth.uid()
-- - NO client UPDATE or DELETE policy
create policy "report_votes_select_all"
  on public.report_votes
  for select
  to public
  using (true);

create policy "report_votes_insert_authenticated_own"
  on public.report_votes
  for insert
  to authenticated
  with check (
    voter_id = auth.uid()
  );

-- API table grants matching the requested SELECT and INSERT access:
-- - anon: SELECT only on both tables
-- - authenticated: SELECT and INSERT only on both tables (no UPDATE/DELETE)
-- - service_role: full access for server-side updates (e.g. AI fields)
revoke all on table public.reports from public, anon, authenticated;
revoke all on table public.report_votes from public, anon, authenticated;

grant select on table public.reports to anon;
grant select, insert on table public.reports to authenticated;
grant select, insert, update, delete on table public.reports to service_role;

grant select on table public.report_votes to anon;
grant select, insert on table public.report_votes to authenticated;
grant select, insert, update, delete on table public.report_votes to service_role;

-- 5. Trigger function on report_votes AFTER INSERT
create or replace function public.handle_report_vote_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_not_blocked_count integer;
  v_blocked_count integer;
begin
  -- Lock the parent report row first for every vote so concurrent true/false
  -- votes on the same report serialize and observe committed vote counts.
  perform 1
  from public.reports
  where id = new.report_id
  for update;

  if new.still_blocked then
    update public.reports
    set last_confirmed_at = now()
    where id = new.report_id;
  else
    select
      count(distinct voter_id) filter (where still_blocked = false),
      count(distinct voter_id) filter (where still_blocked = true)
    into v_not_blocked_count, v_blocked_count
    from public.report_votes
    where report_id = new.report_id;

    if v_not_blocked_count >= 3 and v_not_blocked_count > v_blocked_count then
      update public.reports
      set
        status = 'resolved',
        resolved_at = now()
      where id = new.report_id
        and (status <> 'resolved' or resolved_at is null);
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_report_votes_after_insert on public.report_votes;
create trigger trg_report_votes_after_insert
  after insert on public.report_votes
  for each row
  execute function public.handle_report_vote_after_insert();

-- 6. Add public.reports to the supabase_realtime publication (idempotently)
do $$
begin
  if exists (
    select 1
    from pg_publication
    where pubname = 'supabase_realtime'
  ) and not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'reports'
  ) then
    alter publication supabase_realtime add table public.reports;
  end if;
end
$$;

notify pgrst, 'reload schema';

-- ============================================================================
-- VERIFICATION NOTES (run in Supabase SQL Editor or psql as needed)
-- ============================================================================
--
-- 0. Verify idempotency:
--    Re-run this entire migration script a second time and confirm it completes
--    with zero errors and preserves all existing rows.
--
-- 1. Verify tables, columns, defaults, and CHECK constraints:
--    select table_name, column_name, data_type, is_nullable, column_default
--    from information_schema.columns
--    where table_schema = 'public'
--      and table_name in ('reports', 'report_votes')
--    order by table_name, ordinal_position;
--
--    select conrelid::regclass as table_name, conname, convalidated, pg_get_constraintdef(oid)
--    from pg_constraint
--    where conrelid in ('public.reports'::regclass, 'public.report_votes'::regclass)
--    order by conrelid, conname;
--
--    (On an upgraded legacy table, verify lat/lng/category/status were
--    backfilled from latitude/longitude/obstruction_type without losing rows.)
--
-- 2. Verify indexes:
--    select tablename, indexname, indexdef
--    from pg_indexes
--    where schemaname = 'public'
--      and tablename in ('reports', 'report_votes')
--    order by tablename, indexname;
--    Confirm idx_reports_status, idx_reports_created_at, and
--    idx_report_votes_report_id exist.
--
-- 3. Verify RLS, exact policies ONLY, and API table grants:
--    select relname as table_name, relrowsecurity as rls_enabled
--    from pg_class
--    where oid in ('public.reports'::regclass, 'public.report_votes'::regclass);
--
--    select tablename, policyname, permissive, roles, cmd, qual, with_check
--    from pg_policies
--    where schemaname = 'public'
--      and tablename in ('reports', 'report_votes')
--    order by tablename, policyname;
--    Expect ONLY 2 policies on reports (SELECT, INSERT) and ONLY 2 on
--    report_votes (SELECT, INSERT), with zero old/conflicting policies and
--    zero UPDATE or DELETE policies.
--
--    select table_name, grantee, privilege_type
--    from information_schema.role_table_grants
--    where table_schema = 'public'
--      and table_name in ('reports', 'report_votes')
--      and grantee in ('anon', 'authenticated', 'service_role')
--    order by table_name, grantee, privilege_type;
--    Expect:
--      - anon: SELECT only on reports and report_votes
--      - authenticated: SELECT, INSERT only on reports and report_votes
--      - service_role: SELECT, INSERT, UPDATE, DELETE on reports and report_votes
--
--    To simulate client RLS behavior in a rolled-back transaction:
--    begin;
--      set local role anon;
--      select count(*) from public.reports;
--      -- insert into public.reports (lat, lng, category) values (12.97, 77.59, 'waterlogging'); -- expect permission/RLS error
--    rollback;
--
--    begin;
--      set local role authenticated;
--      select set_config('request.jwt.claim.sub', '<user-uuid>', true);
--      -- INSERT with reporter_id = '<user-uuid>' and status = 'pending' succeeds.
--      -- INSERT with a different reporter_id or status = 'active' fails.
--      -- UPDATE / DELETE on reports or report_votes fails.
--    rollback;
--
-- 4. Verify the trigger function (SECURITY DEFINER + fixed search_path) & behavior:
--    select proname, prosecdef as is_security_definer, proconfig
--    from pg_proc
--    where pronamespace = 'public'::regnamespace
--      and proname = 'handle_report_vote_after_insert';
--    Expect is_security_definer = true and proconfig containing search_path=.
--
--    select tgname, tgenabled, pg_get_triggerdef(oid)
--    from pg_trigger
--    where tgrelid = 'public.report_votes'::regclass
--      and not tgisinternal;
--
--    Functional test (in a transaction you roll back, using real auth.users IDs):
--    - Insert a report and note its id and initial last_confirmed_at.
--    - Insert a vote with still_blocked = true -> confirm last_confirmed_at
--      advances on public.reports while status remains unchanged.
--    - With 1 true vote present, insert 3 votes from 3 distinct voters with
--      still_blocked = false -> after the 2nd false vote, status is still not
--      'resolved' (only 2 false votes); after the 3rd false vote (3 >= 3 and
--      3 > 1), confirm status = 'resolved' and resolved_at is populated.
--    - Verify the tie rule: if there are 3 true votes and 3 false votes,
--      3 > 3 is false, so status is NOT set to 'resolved' until a 4th distinct
--      false vote arrives (4 > 3).
--
-- 5. Verify supabase_realtime publication membership:
--    select pubname, schemaname, tablename
--    from pg_publication_tables
--    where pubname = 'supabase_realtime'
--      and schemaname = 'public'
--      and tablename = 'reports';
--    Expect 1 row returned.
