-- Ceviz'in bulut kurulumu. Supabase > SQL Editor içine yapıştırıp bir kez çalıştır.
-- Yeniden çalıştırmak zarar vermez, verileri silmez.

-- Kitap bilgileri, kaldığın yer, ayraçlar, notlar ve okuma süreleri
create table if not exists public.ceviz (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind    text not null,
  id      text not null,
  data    jsonb not null default '{}',
  updated bigint not null,                      -- değişikliğin cihazda yapıldığı an
  deleted boolean not null default false,
  changed timestamptz not null default now(),   -- buluta ulaştığı an
  primary key (user_id, kind, id)
);
create index if not exists ceviz_changed on public.ceviz (user_id, changed);

-- İnternetsiz kalmış bir cihaz, daha yeni bir kaydın üstüne eskisini yazamaz.
create or replace function public.ceviz_yeni_kazanir() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.updated < old.updated then return null; end if;
  new.changed := clock_timestamp();
  return new;
end $$;
drop trigger if exists ceviz_yeni_kazanir on public.ceviz;
create trigger ceviz_yeni_kazanir before insert or update on public.ceviz
  for each row execute function public.ceviz_yeni_kazanir();

-- Herkes yalnızca kendi kayıtlarını görebilir ve değiştirebilir.
alter table public.ceviz enable row level security;
revoke all on public.ceviz from anon;
grant select, insert, update, delete on public.ceviz to authenticated;
drop policy if exists "kendi kayitlari" on public.ceviz;
create policy "kendi kayitlari" on public.ceviz for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- PDF'ler ve kapaklar: herkese kapalı dosya alanı
insert into storage.buckets (id, name, public) values ('kitaplar', 'kitaplar', false)
  on conflict (id) do update set public = false;
drop policy if exists "ceviz kendi dosyalari" on storage.objects;
create policy "ceviz kendi dosyalari" on storage.objects for all to authenticated
  using (bucket_id = 'kitaplar' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'kitaplar' and (storage.foldername(name))[1] = (select auth.uid())::text);
