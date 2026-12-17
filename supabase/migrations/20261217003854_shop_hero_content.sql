-- Shop panel text and colours are independent of the cover photos.
-- Reapplying this migration preserves every published edit and revision.
begin;

-- WCAG relative luminance. Decode each sRGB channel before weighting it.
create or replace function private.shop_hero_luminance(p_colour text) returns double precision
language sql immutable strict security invoker set search_path='' as $$
  select sum(weight*case when channel<=0.04045 then channel/12.92
    else power((channel+0.055)/1.055,2.4) end)
  from (
    select get_byte(decode(substr(p_colour,2),'hex'),i)/255::double precision as channel,weight
    from (values (0,0.2126),(1,0.7152),(2,0.0722)) as rgb(i,weight)
  ) as channels;
$$;

create or replace function private.shop_hero_content_valid(p_content jsonb) returns boolean
language plpgsql immutable strict security invoker set search_path='' as $$
declare
  fields constant text[]:=array['eyebrow','title','emphasis','description','button_label','footnote','background','foreground'];
  visible constant text:=U&'[^ \00a0\1680\2000-\200b\202f\205f\3000\feff]';
  bg double precision; fg double precision;
begin
  if jsonb_typeof(p_content)<>'object' then return false; end if;
  if not (p_content ?& fields) or p_content-fields<>'{}'::jsonb
    or exists(select 1 from jsonb_each(p_content) where jsonb_typeof(value)<>'string')
    or exists(select 1 from jsonb_each_text(p_content)
      where value collate "C" ~ U&'[<>\0001-\001f\007f-\009f\2028\2029]') then return false; end if;
  if length(p_content->>'eyebrow')>45 or length(p_content->>'title')>32
    or length(p_content->>'emphasis')>32 or length(p_content->>'description')>220
    or length(p_content->>'button_label')>28 or length(p_content->>'footnote')>60
    or (p_content->>'title') collate "C" !~ visible or (p_content->>'button_label') collate "C" !~ visible
    or (p_content->>'background') collate "C" !~ '^#[0-9a-fA-F]{6}$'
    or (p_content->>'foreground') collate "C" !~ '^#[0-9a-fA-F]{6}$' then return false; end if;
  bg:=private.shop_hero_luminance(p_content->>'background');
  fg:=private.shop_hero_luminance(p_content->>'foreground');
  return (greatest(bg,fg)+0.05)/(least(bg,fg)+0.05)>=4.5;
end $$;
revoke all on function private.shop_hero_content_valid(jsonb),private.shop_hero_luminance(text)
  from public,anon,authenticated,service_role;

create table if not exists private.shop_hero_content (
  category text collate "C" primary key check(category in ('objects','books','tools')),
  revision integer not null default 0 check(revision>=0),
  content jsonb not null check(private.shop_hero_content_valid(content))
);
alter table private.shop_hero_content enable row level security;
revoke all on private.shop_hero_content from public,anon,authenticated,service_role;
grant select(category,revision,content) on private.shop_hero_content to anon,authenticated;
drop policy if exists shop_hero_content_read on private.shop_hero_content;
create policy shop_hero_content_read on private.shop_hero_content for select to anon,authenticated using (true);

insert into private.shop_hero_content(category,content) values
  ('objects',jsonb_build_object(
    'eyebrow','The Heirloom collection','title','Objects','emphasis','with a past.',
    'description','A concrete bird beside the pond. A cast-iron urn spilling over with ferns. Old garden pieces, gathered one at a time.',
    'button_label','Shop objects','footnote','Selected by Tyson & Natasha','background','#fff0dc','foreground','#3d4535')),
  ('books',jsonb_build_object(
    'eyebrow','The garden library','title','Books to','emphasis','get lost in.',
    'description','A year in the life of a garden, a whole volume on violets. Our shelves at Auburn are full of other gardeners’ discoveries.',
    'button_label','Shop books','footnote','Selected by Tyson & Natasha','background','#d2dfc4','foreground','#3d4535')),
  ('tools',jsonb_build_object(
    'eyebrow','From the potting bench','title','Tools to','emphasis','put to work.',
    'description','Japanese secateurs for a clean cut, shears for the hedge and a steel toolbox to carry it all down the garden path.',
    'button_label','Shop tools','footnote','Selected by Tyson & Natasha','background','#e7b79e','foreground','#3d4535'))
on conflict(category) do nothing;

create or replace function public.shop_hero_content() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(content||jsonb_build_object('category',category,'revision',revision)
    order by array_position(array['objects','books','tools'],category)),'[]'::jsonb)
  from private.shop_hero_content;
$$;
revoke all on function public.shop_hero_content() from public,anon,authenticated,service_role;
grant execute on function public.shop_hero_content() to anon,authenticated;

create or replace function private.store_publish_hero_content(p_category text,p_expected_revision integer,p_content jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare panel private.shop_hero_content; next_content jsonb;
begin
  perform private.store_photo_authorize();
  if p_category is null or p_category collate "C" not in ('objects','books','tools')
    or p_expected_revision is null or p_expected_revision<0
    or private.shop_hero_content_valid(p_content) is not true then
    raise exception 'HERO_CONTENT_INVALID' using errcode='22023';
  end if;
  next_content:=p_content||jsonb_build_object(
    'background',lower(p_content->>'background'),'foreground',lower(p_content->>'foreground'));
  select * into strict panel from private.shop_hero_content where category=p_category for update;
  -- An identical retry after a lost response must not bump the revision again.
  if panel.revision<>p_expected_revision and not
      (panel.revision-1=p_expected_revision and panel.content=next_content) then
    raise exception 'HERO_CONTENT_CONFLICT' using errcode='40001';
  end if;
  if panel.content<>next_content then
    update private.shop_hero_content set content=next_content,revision=revision+1
      where category=p_category returning * into panel;
  end if;
  return jsonb_build_array(panel.content||jsonb_build_object('category',panel.category,'revision',panel.revision));
end $$;

create or replace function public.store_publish_hero_content(p_category text,p_expected_revision integer,p_content jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select private.store_publish_hero_content(p_category,p_expected_revision,p_content);
$$;
revoke all on function public.store_publish_hero_content(text,integer,jsonb),private.store_publish_hero_content(text,integer,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.store_publish_hero_content(text,integer,jsonb),private.store_publish_hero_content(text,integer,jsonb)
  to authenticated;

commit;
