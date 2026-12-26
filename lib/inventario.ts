// Inventario (2026-12-26): unico lugar que toca stock/reservado desde la app.
//
// - `reservado` NO se escribe nunca desde aca: lo deriva un trigger de la base
//   a partir de las ordenes activas (migrations/2026-12-26_reservado_derivado.sql).
// - `stock` se mueve por diferencia con la funcion `ajustar_stock`, atomica en
//   la base, para no pisar cambios de otro telefono.
import type { SupabaseClient } from "@supabase/supabase-js";

export interface StockRow {
  id: string;
  stock: number;
  reservado: number;
}

/** Suma (o resta, si es negativo) stock. Omite almacenes que no llevan stock. */
export async function ajustarStock(
  supabase: SupabaseClient,
  cambios: { prodId: string; deltaStock: number }[],
): Promise<StockRow[]> {
  const efectivos = cambios.filter((c) => c.prodId && c.deltaStock);
  if (!efectivos.length) return [];
  const { data, error } = await supabase.rpc("ajustar_stock", {
    p_cambios: efectivos.map((c) => ({ prodId: c.prodId, delta: c.deltaStock })),
  });
  if (error) throw new Error(`Inventory was not updated: ${error.message}`);
  return (data || []) as StockRow[];
}

/** Stock y reservado actuales: de `ids`, o de todos los productos si se omite. */
export async function leerStock(supabase: SupabaseClient, ids?: string[]): Promise<StockRow[]> {
  const filas: StockRow[] = [];
  if (ids) {
    const unicos = Array.from(new Set(ids.filter(Boolean)));
    for (let i = 0; i < unicos.length; i += 100) {
      const { data, error } = await supabase
        .from("productos")
        .select("id, stock, reservado")
        .in("id", unicos.slice(i, i + 100));
      if (error) throw new Error(error.message);
      filas.push(...((data || []) as StockRow[]));
    }
    return filas;
  }
  const PAGE = 1000;
  for (let desde = 0; ; desde += PAGE) {
    const { data, error } = await supabase
      .from("productos")
      .select("id, stock, reservado")
      .order("id")
      .range(desde, desde + PAGE - 1);
    if (error) throw new Error(error.message);
    filas.push(...((data || []) as StockRow[]));
    if (!data || data.length < PAGE) return filas;
  }
}

/** Aplica filas frescas; devuelve la misma lista si nada cambio (sin re-render). */
export function aplicarStock<T extends { id: string; stock: number; reservado?: number }>(
  productos: T[],
  filas: StockRow[],
): T[] {
  const porId = new Map(filas.map((f) => [f.id, f]));
  let cambio = false;
  const nuevos = productos.map((p) => {
    const f = porId.get(p.id);
    if (!f || (f.stock === p.stock && f.reservado === p.reservado)) return p;
    cambio = true;
    return { ...p, stock: f.stock, reservado: f.reservado };
  });
  return cambio ? nuevos : productos;
}

/**
 * Ejecuta `refrescar` cuando la app vuelve al frente (en el iPhone la PWA queda
 * congelada con el inventario de hace horas). Devuelve la funcion de limpieza.
 */
export function alVolverALaApp(refrescar: () => void, minimoMs = 15000): () => void {
  let ultimo = Date.now();
  const revisar = () => {
    if (document.visibilityState !== "visible" || Date.now() - ultimo < minimoMs) return;
    ultimo = Date.now();
    refrescar();
  };
  document.addEventListener("visibilitychange", revisar);
  window.addEventListener("pageshow", revisar);
  return () => {
    document.removeEventListener("visibilitychange", revisar);
    window.removeEventListener("pageshow", revisar);
  };
}
