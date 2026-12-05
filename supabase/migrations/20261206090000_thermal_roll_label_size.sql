-- Thermal label roll size, so shipping labels and item stickers can be
-- printed one per label on the office's label roll (receipt-style thermal
-- printers cannot detect label gaps, so the gap is part of each page).

alter table public.company_settings
  add column if not exists label_width_mm numeric(5,1) not null default 80,
  add column if not exists label_height_mm numeric(5,1) not null default 50,
  add column if not exists label_gap_mm numeric(4,1) not null default 3,
  add column if not exists shipping_label_size text not null default '152x101';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'company_settings_label_roll_check'
      and conrelid = 'public.company_settings'::regclass
  ) then
    alter table public.company_settings
      add constraint company_settings_label_roll_check
      check (label_width_mm between 30 and 120
        and label_height_mm between 20 and 160
        and label_gap_mm between 0 and 10);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'company_settings_shipping_label_size_check'
      and conrelid = 'public.company_settings'::regclass
  ) then
    alter table public.company_settings
      add constraint company_settings_shipping_label_size_check
      check (shipping_label_size in ('152x101','roll'));
  end if;
end $$;

alter table public.company_settings
  drop constraint if exists company_settings_item_sticker_size_check;
alter table public.company_settings
  add constraint company_settings_item_sticker_size_check
  check (default_item_sticker_size in ('50x30','60x40','100x50','roll'));

insert into supabase_migrations.schema_migrations (version, name)
values ('20261206090000', 'thermal_roll_label_size')
on conflict (version) do nothing;
