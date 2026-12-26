-- Inventario reservado derivado de las ordenes (2026-12-26)
-- Antes cada pantalla sumaba/restaba `productos.reservado` por su cuenta y a
-- veces escribia el valor que tenia en memoria: quedaban reservas fantasma
-- (110+ productos) y New Order mostraba menos disponible del real.
-- Ahora reservado = suma de qty de las ordenes activas, y lo mantiene un
-- trigger sobre `ordenes`. La app NO debe escribir esa columna.

create or replace function public.recalcular_reservado(p_ids text[])
returns void language plpgsql set search_path = public as $$
begin
  if p_ids is null or cardinality(p_ids) = 0 then return; end if;
  -- Bloquear primero (en orden fijo, sin deadlocks) y sumar en OTRA sentencia:
  -- asi la suma ve las ordenes que otra sesion acaba de confirmar.
  perform 1 from productos where id::text = any(p_ids) order by id for update;
  perform set_config('ph.recalc_reservado', '1', true);
  update productos p
     set reservado = s.debe
    from (
      select p2.id,
             case when coalesce(a.lleva_stock, true) then coalesce(sum(o.qty), 0) else 0 end::int as debe
        from productos p2
        left join almacenes a on a.id = coalesce(p2.almacen, 'palmhills')
        left join (
          select l->>'prodId' as prod_id, coalesce((l->>'qty')::numeric, 0) as qty
            from ordenes, jsonb_array_elements(coalesce(lineas, '[]'::jsonb)) l
           where coalesce(estado, 'Pending') not in ('Completed', 'Cancelled')
        ) o on o.prod_id = p2.id::text
       where p2.id::text = any(p_ids)
       group by p2.id, a.lleva_stock
    ) s
   where p.id = s.id and p.reservado is distinct from s.debe;
  perform set_config('ph.recalc_reservado', '', true);
end $$;

create or replace function public.trg_ordenes_reservado()
returns trigger language plpgsql set search_path = public as $$
declare ids text[] := '{}';
begin
  if tg_op <> 'INSERT' then
    ids := ids || array(select l->>'prodId' from jsonb_array_elements(coalesce(old.lineas, '[]'::jsonb)) l);
  end if;
  if tg_op <> 'DELETE' then
    ids := ids || array(select l->>'prodId' from jsonb_array_elements(coalesce(new.lineas, '[]'::jsonb)) l);
  end if;
  perform recalcular_reservado(ids);
  return null;
end $$;

drop trigger if exists ordenes_reservado on public.ordenes;
create trigger ordenes_reservado
  after insert or delete or update of estado, lineas on public.ordenes
  for each row execute function public.trg_ordenes_reservado();

-- Candado: cualquier otra escritura de `reservado` (ej. un telefono con la
-- version vieja de la app abierta) se ignora.
create or replace function public.trg_productos_reservado_candado()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.reservado is distinct from old.reservado
     and coalesce(current_setting('ph.recalc_reservado', true), '') <> '1' then
    new.reservado := old.reservado;
  end if;
  return new;
end $$;

drop trigger if exists productos_reservado_candado on public.productos;
create trigger productos_reservado_candado
  before update of reservado on public.productos
  for each row execute function public.trg_productos_reservado_candado();

-- Suma/resta stock de forma atomica (stock = stock + delta en la base), sin
-- leer y reescribir desde el telefono. Omite almacenes que no llevan stock y
-- nunca deja negativos. p_cambios: [{"prodId": "...", "delta": 5}, ...]
create or replace function public.ajustar_stock(p_cambios jsonb)
returns table (id uuid, stock int, reservado int)
language sql set search_path = public as $$
  update productos p
     set stock = greatest(0, coalesce(p.stock, 0) + c.delta)
    from (
      select x->>'prodId' as prod_id, sum((x->>'delta')::numeric)::int as delta
        from jsonb_array_elements(p_cambios) x
       group by 1
    ) c
   where p.id::text = c.prod_id
     and coalesce((select a.lleva_stock from almacenes a where a.id = coalesce(p.almacen, 'palmhills')), true)
  returning p.id, p.stock, p.reservado;
$$;

revoke execute on function public.recalcular_reservado(text[]) from public, anon;
revoke execute on function public.ajustar_stock(jsonb) from public, anon;
grant execute on function public.recalcular_reservado(text[]) to authenticated, service_role;
grant execute on function public.ajustar_stock(jsonb) to authenticated, service_role;

-- Correccion unica de lo ya descuadrado
select public.recalcular_reservado(array(select id::text from public.productos));
