-- Vendors (2026-12-22)
-- Proveedores/laboratorios a quienes se les compra. Un producto puede tener
-- varios vendors (lo mismo se compra en hasta 3 sitios); uno es el principal y
-- decide en que orden sugerida cae el producto en el reporte Reorder.
--
-- compras.proveedor (texto libre) se conserva: compras viejas lo siguen
-- mostrando, y las nuevas guardan ademas vendor_id.

create table if not exists public.vendors (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  contacto text,
  telefono text,
  email text,
  notas text,
  created_at timestamptz not null default now()
);

create table if not exists public.producto_vendors (
  producto_id uuid not null references public.productos(id) on delete cascade,
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  principal boolean not null default false,
  ultimo_costo numeric,
  ultima_compra date,
  created_at timestamptz not null default now(),
  primary key (producto_id, vendor_id)
);
create index if not exists producto_vendors_vendor_idx on public.producto_vendors (vendor_id);

alter table public.compras add column if not exists vendor_id uuid references public.vendors(id) on delete set null;

-- RLS: mismo patron que compras (todas PERMISSIVE; escritura bloqueada a
-- visitante). Ver CLAUDE.md, incidente 2026-07-24: nunca dejar un comando
-- sin al menos una policy PERMISSIVE.
alter table public.vendors enable row level security;
alter table public.producto_vendors enable row level security;

do $$
declare t text;
begin
  foreach t in array array['vendors', 'producto_vendors'] loop
    execute format('drop policy if exists %1$s_select on public.%1$s', t);
    execute format('drop policy if exists %1$s_insert on public.%1$s', t);
    execute format('drop policy if exists %1$s_update on public.%1$s', t);
    execute format('drop policy if exists %1$s_delete on public.%1$s', t);
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (true)', t);
    execute format($p$create policy %1$s_insert on public.%1$s for insert to authenticated with check (((auth.jwt() -> 'app_metadata') ->> 'role') is distinct from 'visitante')$p$, t);
    execute format($p$create policy %1$s_update on public.%1$s for update to authenticated using (((auth.jwt() -> 'app_metadata') ->> 'role') is distinct from 'visitante') with check (((auth.jwt() -> 'app_metadata') ->> 'role') is distinct from 'visitante')$p$, t);
    execute format($p$create policy %1$s_delete on public.%1$s for delete to authenticated using (((auth.jwt() -> 'app_metadata') ->> 'role') is distinct from 'visitante')$p$, t);
  end loop;
end $$;
