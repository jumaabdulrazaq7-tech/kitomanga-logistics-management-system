-- Customer reviews for the company website (www.kitomangalogistics.com).
--
-- Customers write a review on the website (often after scanning the QR code
-- poster in the office). As in the TWIGA app (2026-12-14), a review is shown
-- on the website only after an Admin or Manager approves it in this app.
--
-- The website uses the publishable (anon) key and can only:
--   * submit_customer_review(...)  -> inserts a 'pending' review
--   * get_public_reviews(limit)    -> approved reviews + rating summary
-- The table itself is never readable or writable by anon.

create table if not exists public.customer_reviews (
  id uuid primary key default gen_random_uuid(),
  customer_name text not null check (char_length(customer_name) between 2 and 60),
  location text check (location is null or char_length(location) <= 60),
  rating smallint not null check (rating between 1 and 5),
  comment text not null check (char_length(comment) between 5 and 1000),
  language text not null default 'en' check (language in ('en', 'sw')),
  source text not null default 'web' check (source in ('web', 'qr')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'hidden')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.staff_profiles(id) on delete set null,
  reviewed_by_name text
);

create index if not exists customer_reviews_status_created_idx
  on public.customer_reviews (status, created_at desc);

alter table public.customer_reviews enable row level security;
revoke all on public.customer_reviews from anon;
revoke all on public.customer_reviews from authenticated;
grant select, delete on public.customer_reviews to authenticated;

drop policy if exists "staff read customer reviews" on public.customer_reviews;
create policy "staff read customer reviews" on public.customer_reviews
  for select to authenticated using ((select public.is_active_staff()));

drop policy if exists "managers delete customer reviews" on public.customer_reviews;
create policy "managers delete customer reviews" on public.customer_reviews
  for delete to authenticated using ((select public.staff_role()) in ('Admin', 'Manager'));

-- Public: submit a review. Always lands as 'pending'.
create or replace function public.submit_customer_review(
  p_name text,
  p_rating integer,
  p_comment text,
  p_location text default null,
  p_language text default 'en',
  p_source text default 'web'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_comment text := btrim(coalesce(p_comment, ''));
  v_location text := nullif(btrim(regexp_replace(coalesce(p_location, ''), '\s+', ' ', 'g')), '');
  v_id uuid;
begin
  if char_length(v_name) < 2 or char_length(v_name) > 60 then
    raise exception 'Please enter your name (2-60 characters).';
  end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'Please choose a rating from 1 to 5 stars.';
  end if;
  if char_length(v_comment) < 5 or char_length(v_comment) > 1000 then
    raise exception 'Please write a review of 5-1000 characters.';
  end if;
  if v_location is not null and char_length(v_location) > 60 then
    raise exception 'Location is too long.';
  end if;
  if v_comment ~* '(https?://|www\.)' then
    raise exception 'Links are not allowed in reviews.';
  end if;

  -- Spam limits: the same text twice in a day, or a flood of pending reviews.
  if exists (
    select 1 from public.customer_reviews
    where lower(comment) = lower(v_comment) and created_at > now() - interval '1 day'
  ) then
    raise exception 'This review has already been received. Thank you!';
  end if;
  if (select count(*) from public.customer_reviews
      where status = 'pending' and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'We are receiving many reviews right now. Please try again later.';
  end if;

  insert into public.customer_reviews (customer_name, location, rating, comment, language, source)
  values (
    v_name, v_location, p_rating, v_comment,
    case when p_language = 'sw' then 'sw' else 'en' end,
    case when p_source = 'qr' then 'qr' else 'web' end
  )
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'status', 'pending');
end;
$$;

-- Public: approved reviews (no ids, no staff data) and the rating summary.
create or replace function public.get_public_reviews(p_limit integer default 30)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'count', (select count(*) from public.customer_reviews where status = 'approved'),
    'average', (select round(avg(rating)::numeric, 1) from public.customer_reviews where status = 'approved'),
    'reviews', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', r.customer_name,
        'location', r.location,
        'rating', r.rating,
        'comment', r.comment,
        'date', r.created_at
      ) order by r.created_at desc)
      from (
        select * from public.customer_reviews
        where status = 'approved'
        order by created_at desc
        limit least(greatest(coalesce(p_limit, 30), 1), 100)
      ) as r
    ), '[]'::jsonb)
  );
$$;

-- Staff: approve, hide or put back to pending. Admin or Manager only.
create or replace function public.moderate_customer_review(p_review_id uuid, p_status text)
returns public.customer_reviews
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_name text;
  v_role text;
  v_row public.customer_reviews%rowtype;
begin
  select name, role into v_name, v_role
  from public.staff_profiles
  where id = v_actor and active and not must_change_password;

  if v_role is null or v_role not in ('Admin', 'Manager') then
    raise exception 'Only an Admin or Manager can approve or hide reviews.';
  end if;
  if p_status not in ('pending', 'approved', 'hidden') then
    raise exception 'Unsupported review status: %', p_status;
  end if;

  update public.customer_reviews
  set status = p_status,
      reviewed_at = case when p_status = 'pending' then null else now() end,
      reviewed_by = case when p_status = 'pending' then null else v_actor end,
      reviewed_by_name = case when p_status = 'pending' then null else v_name end
  where id = p_review_id
  returning * into v_row;

  if v_row.id is null then
    raise exception 'Review not found.';
  end if;
  return v_row;
end;
$$;

revoke all on function public.submit_customer_review(text, integer, text, text, text, text) from public;
revoke all on function public.get_public_reviews(integer) from public;
revoke all on function public.moderate_customer_review(uuid, text) from public, anon;
grant execute on function public.submit_customer_review(text, integer, text, text, text, text) to anon, authenticated;
grant execute on function public.get_public_reviews(integer) to anon, authenticated;
grant execute on function public.moderate_customer_review(uuid, text) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216182000', 'customer_reviews') on conflict (version) do nothing;
