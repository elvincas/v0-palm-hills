// Back orders (2026-11-23): una orden retenida porque falta mercancia.
//
// `ordenes.back_order` es null en una orden normal; en una retenida guarda la
// lista de productos que se estan esperando. El producto esperado puede ser una
// linea de la misma orden o uno que ni siquiera entro en ella (no habia stock
// para agregarlo): por eso se guarda aparte de `lineas`.
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Almacen, almacenInfo, almacenPrincipal } from "./almacenes";

export interface BackOrderItem {
  prodId: string;
  prodNom: string;
  sku?: string;
  /** Cuantas unidades quiere el cliente (informativo). */
  qty: number;
}

export const esBackOrder = (o: { estado?: string; back_order?: BackOrderItem[] | null }) =>
  !!o.back_order?.length && o.estado !== "Completed";

export interface ProductoStock {
  id: string;
  stock?: number;
  reservado?: number;
  almacen?: string;
}

export interface EstadoEspera {
  listo: boolean;
  label: string;
}

/**
 * Ya llego lo que se esperaba?
 *
 * `qtyEnOrden` es lo que la propia orden ya tiene reservado de ese producto (0
 * si no es una linea suya): esas unidades cuentan dentro de `reservado`, asi
 * que si la orden lo incluye basta con que el stock cubra las reservas.
 *
 * Devuelve null si el almacen no lleva stock (no hay nada contra que medir) o
 * si el producto ya no existe.
 */
export function estadoEspera(
  item: BackOrderItem,
  prod: ProductoStock | undefined,
  almacenes: Almacen[],
  qtyEnOrden: number,
): EstadoEspera | null {
  if (!prod) return null;
  if (!almacenInfo(almacenes, prod.almacen || almacenPrincipal(almacenes)).lleva_stock) return null;
  const libre = Number(prod.stock || 0) - Number(prod.reservado || 0);
  const paraEstaOrden = libre + qtyEnOrden;
  const necesita = qtyEnOrden > 0 ? qtyEnOrden : item.qty;
  if (paraEstaOrden >= necesita) return { listo: true, label: "✓ In stock" };
  return { listo: false, label: paraEstaOrden > 0 ? `Only ${paraEstaOrden} in stock` : "Out of stock" };
}

/** Lo minimo de una linea de orden para poder unirla con otra. */
interface LineaUnible {
  prodId: string;
  qty: number;
  precio: number;
  precioFinal?: number;
}

interface OrdenUnible<L extends LineaUnible> {
  id: string;
  num: number;
  lineas: L[] | null;
  back_order: BackOrderItem[] | null;
}

/**
 * Une varios back orders en uno (del mas viejo al mas nuevo). Un producto
 * repetido NO se suma: queda la cantidad mayor. Casi siempre es el mismo
 * faltante registrado dos veces (factura devuelta a orden y vuelta a completar).
 */
export function unirBackOrders<L extends LineaUnible>(
  partes: { lineas: L[] | null; back_order: BackOrderItem[] | null }[],
): { lineas: L[]; back_order: BackOrderItem[]; total: number } {
  const lineas = new Map<string, L>();
  const espera = new Map<string, BackOrderItem>();
  for (const parte of partes) {
    for (const l of parte.lineas || []) {
      const qty = Math.max(lineas.get(l.prodId)?.qty || 0, l.qty);
      // Precio y datos de la mas reciente; aun no se ha pickeado nada.
      lineas.set(l.prodId, { ...l, qty, qtyEnviada: qty, picked: false });
    }
    for (const b of parte.back_order || []) {
      espera.set(b.prodId, { ...b, qty: Math.max(espera.get(b.prodId)?.qty || 0, b.qty) });
    }
  }
  const ls = Array.from(lineas.values());
  const total = +ls.reduce((a, l) => a + l.qty * (l.precioFinal ?? l.precio), 0).toFixed(2);
  return { lineas: ls, back_order: Array.from(espera.values()), total };
}

/**
 * Un solo back order por cliente (2026-12-26): si el cliente ya tiene uno
 * abierto, mete lo nuevo ahi y borra los demas. Devuelve null si no tenia
 * ninguno (entonces hay que crearlo). `clis` son los valores con que puede
 * estar guardado el cliente en `ordenes.cli` (id y, en ordenes viejas, nombre).
 */
export async function sumarABackOrderAbierto<L extends LineaUnible>(
  supabase: SupabaseClient,
  clis: string[],
  nuevo: { lineas: L[]; back_order: BackOrderItem[] },
): Promise<{ orden: OrdenUnible<L>; borradas: string[] } | null> {
  const { data, error } = await supabase
    .from("ordenes")
    .select("id, num, lineas, back_order")
    .in("cli", clis)
    .eq("estado", "Pending")
    .not("back_order", "is", null)
    .order("num");
  if (error) throw new Error(error.message);
  const abiertas = ((data || []) as OrdenUnible<L>[]).filter((o) => o.back_order?.length);
  if (!abiertas.length) return null;
  const [base, ...otras] = abiertas;
  const { data: act, error: updError } = await supabase
    .from("ordenes")
    .update(unirBackOrders([...abiertas, nuevo]))
    .eq("id", base.id)
    .select()
    .single();
  if (updError) throw new Error(updError.message);
  const borradas = otras.map((o) => o.id);
  if (borradas.length) {
    // Lo suyo ya quedo en la base: solo entonces se borran.
    const { error: delError } = await supabase.from("ordenes").delete().in("id", borradas);
    if (delError) throw new Error(delError.message);
  }
  return { orden: act as OrdenUnible<L>, borradas };
}
