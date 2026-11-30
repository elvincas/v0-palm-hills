// Memoria de "Order from a note": guarda en Supabase lo que el usuario corrige
// (nota_memoria: texto -> producto, nota_alias: "hp" -> "hair plus") para que
// la proxima nota ya lo entienda.

import { createClient } from "@/lib/supabase/client"
import { type Aprendizaje, claveConsulta, inferirAlias } from "./nota-orden"

export const aprendizajeVacio = (): Aprendizaje => ({ alias: new Map(), memoria: new Map() })

export async function cargarAprendizaje(): Promise<Aprendizaje> {
  const supabase = createClient()
  const [alias, memoria] = await Promise.all([
    supabase.from("nota_alias").select("alias, expansion"),
    supabase.from("nota_memoria").select("consulta, producto_id, veces"),
  ])
  const ap = aprendizajeVacio()
  for (const r of alias.data || []) ap.alias.set(String(r.alias), String(r.expansion))
  for (const r of memoria.data || []) {
    const k = String(r.consulta)
    const m = ap.memoria.get(k) || new Map<string, number>()
    m.set(String(r.producto_id), Number(r.veces) || 1)
    ap.memoria.set(k, m)
  }
  return ap
}

/**
 * Registra que para `consulta` el producto correcto es `prodId`. Devuelve una
 * copia actualizada para usarla en la misma sesion sin recargar.
 */
export function aprender(ap: Aprendizaje, consulta: string, prodId: string, nombreProducto: string): Aprendizaje {
  const clave = claveConsulta(consulta)
  if (!clave) return ap
  const alias = inferirAlias(consulta, nombreProducto)

  const memoria = new Map(ap.memoria)
  const previo = new Map(memoria.get(clave) || [])
  previo.set(prodId, (previo.get(prodId) || 0) + 1)
  memoria.set(clave, previo)
  const aliasMap = new Map(ap.alias)
  if (alias) aliasMap.set(alias.alias, alias.expansion)

  createClient()
    .rpc("nota_aprender", {
      p_consulta: clave,
      p_producto: prodId,
      p_alias: alias?.alias ?? null,
      p_expansion: alias?.expansion ?? null,
    })
    .then(({ error }) => {
      if (error) console.error("[v0] No se pudo guardar el aprendizaje de la nota:", error.message)
    })

  return { alias: aliasMap, memoria }
}
