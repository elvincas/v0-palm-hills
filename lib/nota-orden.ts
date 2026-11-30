// Lector de "nota de pedido": el usuario pega su lista de pedido tal cual la
// tiene en el telefono y esto la convierte en lineas producto + cantidad.
//
// Formato esperado (libre, a proposito):
//
//   PALM HILLS
//   12 hair plus ampolla banana
//   hapl18 x6
//   CASTILLO
//   bt-56 3
//   silicon mix ampollas coco - 2
//
// - Una linea que es solo el nombre de un almacen es un HEADER: lo que sigue
//   se busca primero en ese almacen.
// - La cantidad se detecta al principio, al final o con marcas ("x6", "6 pcs",
//   "qty 6", "2 dz"). Numeros pegados a una unidad ("8 oz", "500ml") o en
//   formato de empaque ("24/1") son parte de la descripcion, no la cantidad.
// - El producto se reconoce por codigo (SKU / barcode, tolerando guiones,
//   espacios y ceros a la izquierda: "bt56" = "BT-056") o por texto parcial
//   y con errores de escritura (mismo motor fonetico que el buscador).
//
// Nada de esto se guarda: produce una propuesta que el usuario revisa linea
// por linea antes de que entre a la orden.

import { normTag, tokenWordScore } from "./search"

export interface ProductoNota {
  id: string
  nom: string
  sku?: string
  barcode?: string
  fabricante?: string
  almacen?: string
}

export interface AlmacenNota {
  id: string
  nombre: string
}

export type Confianza = "codigo" | "alta" | "media" | "baja" | "ninguna"

export interface Candidato {
  id: string
  score: number
}

export interface LineaNota {
  /**
   * Identidad unica de la fila. NO es el numero de linea: una linea "3 c/u"
   * se abre en varias filas que comparten `num`.
   */
  id: number
  /** Numero de linea en la nota (1-based), para cotejar con el papel. */
  num: number
  texto: string
  /**
   * header = nombre de almacen. grupo = encabezado de familia ("Nutrisse
   * Tintes:"): las lineas cortas que siguen ("10 - 6") se leen como
   * "Nutrisse Tintes 10", cantidad 6.
   */
  tipo: "producto" | "header" | "grupo"
  /** Fila salida de una linea "(3 c/u)": uno de cada producto que coincide. */
  cadaUno?: boolean
  /** Familia bajo la que se leyo la linea ("Nutrisse Tintes"). */
  grupo?: string | null
  /** Almacen del header vigente (null = antes de cualquier header). */
  almacen: string | null
  /** Texto que se uso para buscar (la linea sin la cantidad). */
  consulta: string
  qty: number
  qtyDetectada: boolean
  candidatos: Candidato[]
  elegido: string | null
  confianza: Confianza
}

// ── Normalizacion ──────────────────────────────────────────────────────────

const STOP = new Set(
  ["de", "del", "la", "el", "los", "las", "y", "con", "para", "en", "por", "the", "of", "and", "with", "for", "a", "e"].map(
    (w) => normTag(w),
  ),
)
const UNIDADES = new Set(
  ["oz", "ml", "gr", "g", "mg", "lb", "lbs", "l", "lt", "cc", "kg", "fl", "pk", "ct"].map((w) => normTag(w)),
)

interface Tok {
  /** Forma fonetica (normTag): "cabeyo" = "cabello". */
  v: string
  /** Forma simple sin acentos ni letras dobles: "colagen" = "collagen", que la fonetica separa (ll -> i). */
  p: string
  num: boolean
}

const plano = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "").replace(/(.)\1+/g, "$1")

// Separa numeros de letras ("500ml" -> "500 ml") y signos de empaque ("24/1"
// -> "24 1") ANTES de normTag, que si no pegaria todo en un solo numero.
const prep = (s: string) =>
  String(s || "")
    .toLowerCase()
    // "16.8" queda como un solo numero decimal (marcador ·, que no se separa)
    // para poder compararlo por valor con "16" en vez de leerlo como "168".
    .replace(/(\d)[.,](\d)/g, "$1·$2")
    .replace(/[\/\-+(),.;:&*#'"_]/g, " ")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")

function tokens(s: string): Tok[] {
  const out: Tok[] = []
  for (const raw of prep(s).split(/\s+/)) {
    if (!raw) continue
    if (/^\d+(·\d+)?$/.test(raw)) {
      const n = String(parseFloat(raw.replace("·", ".")))
      out.push({ v: n, p: n, num: true })
    } else {
      const v = normTag(raw)
      if (v) out.push({ v, p: plano(raw) || v, num: false })
    }
  }
  return out
}

// "BT-056" / "bt 56" / "Bt056" -> "bt56". "HAPL0018" -> "hapl18".
export const claveCodigo = (s: string) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/(^|[a-z])0+(?=\d)/g, "$1")

const esCodigo = (k: string) => /[a-z]/.test(k) && /\d/.test(k) && k.length >= 3

// ── Catalogo preparado (una vez por pantalla) ────────────────────────────

interface ProdIdx {
  p: ProductoNota
  almacen: string
  palabras: Tok[]
  /** Palabras del NOMBRE sin stopwords/unidades: para medir cuanto del nombre se cubrio. */
  nombreUtil: Tok[]
}

/**
 * Lo que la app aprendio de las correcciones del usuario (tablas nota_alias y
 * nota_memoria en Supabase).
 */
export interface Aprendizaje {
  /** Abreviaturas / traducciones: "hp" -> "hair plus", "blue" -> "azul". */
  alias: Map<string, string>
  /** Texto de la linea (claveConsulta) -> producto elegido -> veces. */
  memoria: Map<string, Map<string, number>>
}

export interface CatalogoNota {
  items: ProdIdx[]
  porId: Map<string, ProdIdx>
  porCodigo: Map<string, ProdIdx[]>
  porBarcode: Map<string, ProdIdx>
  almacenDefault: string
  aprendizaje?: Aprendizaje
  /** En cuantos productos aparece cada palabra: las raras ("rinse") pesan mas que las comunes ("crece"). */
  frecuencia: Map<string, number>
}

export function prepararCatalogo(productos: ProductoNota[], almacenDefault: string): CatalogoNota {
  const items: ProdIdx[] = []
  const porCodigo = new Map<string, ProdIdx[]>()
  const porBarcode = new Map<string, ProdIdx>()
  for (const p of productos) {
    const nombreToks = tokens(p.nom)
    const marcaToks = p.fabricante ? tokens(p.fabricante) : []
    const it: ProdIdx = {
      p,
      almacen: p.almacen || almacenDefault,
      palabras: [...nombreToks, ...marcaToks],
      nombreUtil: nombreToks.filter((t) => !STOP.has(t.v) && !UNIDADES.has(t.v)),
    }
    items.push(it)
    if (p.sku) {
      const k = claveCodigo(p.sku)
      if (k) {
        const arr = porCodigo.get(k) || []
        arr.push(it)
        porCodigo.set(k, arr)
      }
    }
    const bc = String(p.barcode || "").replace(/\D/g, "")
    if (bc.length >= 6) porBarcode.set(bc, it)
  }
  const frecuencia = new Map<string, number>()
  for (const it of items) {
    for (const v of new Set(it.palabras.filter((t) => !t.num).map((t) => t.v))) {
      frecuencia.set(v, (frecuencia.get(v) || 0) + 1)
    }
  }
  return { items, porId: new Map(items.map((it) => [it.p.id, it])), porCodigo, porBarcode, almacenDefault, frecuencia }
}

// ── Puntaje texto -> producto ──────────────────────────────────────────────

function matchTok(q: Tok, palabras: Tok[]): number {
  let best = 0
  for (const w of palabras) {
    let s = 0
    if (q.num || w.num) {
      // Los numeros (tamaños, tonos) solo cuentan si son exactamente iguales:
      // "8" no puede matchear "800 ml".
      if (q.num && w.num) {
        if (q.v === w.v) s = 1
        else if (q.v.includes(".") || w.v.includes(".")) {
          // Tamaños con decimal: "16 oz" en la nota = "16.8 oz" en el catalogo.
          const a = Number(q.v)
          const b = Number(w.v)
          if (a >= 1 && b >= 1 && Math.abs(a - b) / Math.max(a, b) <= 0.06) s = 0.85
        } else {
          // Tamaño parecido pero no igual ("16 oz" vs "17 oz"): cuenta a medias,
          // para que no pese mas que una palabra que si distingue el producto.
          // Solo numeros grandes: tonos como "4" vs "5" siguen siendo distintos.
          const a = Number(q.v)
          const b = Number(w.v)
          if (a >= 8 && b >= 8 && Math.abs(a - b) / Math.max(a, b) <= 0.07) s = 0.5
        }
      }
    } else {
      const a = tokenWordScore(q.v, w.v)
      const b = tokenWordScore(q.p, w.p)
      const r = a === null ? b : b === null ? a : Math.min(a, b)
      if (r === 0) s = q.v === w.v || q.v.length >= 3 ? 1 : 0.6
      else if (r === 2) s = 0.7
      else if (r === 3) s = 0.5
    }
    if (s > best) best = s
    if (best === 1) break
  }
  return best
}

const pesoBase = (t: Tok) => (t.num ? 1.2 : UNIDADES.has(t.v) ? 0.3 : t.v.length < 3 ? 0.5 : 1)

// Rareza de la palabra en el catalogo: en 1 producto pesa x1.4, en todos x0.6.
// Palabras que no estan en el catalogo (errores, abreviaturas) quedan neutras.
function pesoTok(t: Tok, cat: CatalogoNota): number {
  const base = pesoBase(t)
  if (t.num || UNIDADES.has(t.v)) return base
  const df = cat.frecuencia.get(t.v)
  const n = cat.items.length
  if (!df || n < 2) return base
  return base * (0.6 + 0.8 * (1 - Math.log(df) / Math.log(n)))
}

function puntaje(q: Tok[], it: ProdIdx, cat: CatalogoNota): number {
  let num = 0
  let den = 0
  for (const t of q) {
    const w = pesoTok(t, cat)
    den += w
    num += w * matchTok(t, it.palabras)
  }
  if (!den) return 0
  const cobertura = num / den
  if (cobertura < 0.3) return 0
  // Precision: que parte del nombre del producto quedo explicada por la
  // linea. Desempata "shampoo" entre 40 shampoos a favor del mas parecido.
  let cubiertas = 0
  for (const w of it.nombreUtil) if (matchTok(w, q) >= 0.7) cubiertas++
  const precision = it.nombreUtil.length ? cubiertas / it.nombreUtil.length : 0
  return cobertura * 0.85 + precision * 0.15
}

export interface OpcionesBusqueda {
  /** Almacen donde buscar primero (header de la nota). */
  almacen?: string | null
  /** Productos que este cliente ya compra: desempatan a su favor. */
  favoritos?: Map<string, number>
  limite?: number
  /**
   * Nunca devolver vacio: si nada pasa el umbral, se devuelve lo mas parecido
   * por letras (pedido explicito: ninguna linea de la nota queda sin producto,
   * todas quedan como propuesta editable).
   */
  siempre?: boolean
}

// Parecido por trigramas (Dice) entre dos textos planos. Ultimo recurso
// cuando ninguna palabra matchea: siempre da un "lo mas parecido".
function trigramas(s: string): Set<string> {
  const t = `  ${s} `
  const out = new Set<string>()
  for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3))
  return out
}
function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let comun = 0
  for (const x of a) if (b.has(x)) comun++
  return (2 * comun) / (a.size + b.size)
}
const textoPlano = (s: string) =>
  String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()

// ── Aprendizaje ──────────────────────────────────────────────────────────

/** Clave con la que se recuerda una linea: "Gotas de Brillo HP" = "gotas de brillo hp". */
export const claveConsulta = (s: string) => textoPlano(s)

/** Reemplaza abreviaturas aprendidas palabra por palabra. null = nada que cambiar. */
export function expandirAlias(texto: string, alias: Map<string, string>): string | null {
  if (!alias.size) return null
  let cambio = false
  const out = textoPlano(texto)
    .split(" ")
    .map((w) => {
      const e = alias.get(w)
      if (e && e !== w) {
        cambio = true
        return e
      }
      return w
    })
  return cambio ? out.join(" ") : null
}

/**
 * Deduce una abreviatura a partir de una correccion: la palabra de la nota que
 * el producto elegido no explica, contra las palabras del producto que la nota
 * no menciona. "gotas de brillo hp" + "Hair Plus Gotas de Brillo" -> hp = hair
 * plus (iniciales). "shampoo blue" + "Shampoo Azul" -> blue = azul.
 */
export function inferirAlias(consulta: string, nombre: string): { alias: string; expansion: string } | null {
  const palabrasQ = textoPlano(consulta).split(" ").filter((w) => w && !/^\d+$/.test(w) && !STOP.has(normTag(w)))
  const palabrasN = textoPlano(nombre).split(" ").filter((w) => w && !/^\d+$/.test(w))
  const toksN = tokens(palabrasN.join(" "))
  const toksQ = tokens(palabrasQ.join(" "))
  const tok = (w: string) => tokens(w)[0]
  const sueltas = palabrasQ.filter((w) => {
    const t = tok(w)
    return t && matchTok(t, toksN) < 0.7
  })
  if (sueltas.length !== 1) return null
  const alias = sueltas[0]
  const libres = palabrasN.map((w) => {
    const t = tok(w)
    return !!t && !STOP.has(t.v) && !UNIDADES.has(t.v) && matchTok(t, toksQ) < 0.7
  })
  // Sigla: palabras seguidas del producto cuyas iniciales forman la abreviatura.
  if (alias.length >= 2 && alias.length <= 4) {
    for (let i = 0; i + alias.length <= palabrasN.length; i++) {
      const tramo = palabrasN.slice(i, i + alias.length)
      if (tramo.every((_, j) => libres[i + j]) && tramo.map((w) => w[0]).join("") === alias) {
        return { alias, expansion: tramo.join(" ") }
      }
    }
  }
  // Traduccion palabra por palabra: una sola palabra suelta de cada lado.
  const sinExplicar = palabrasN.filter((_, i) => libres[i])
  if (alias.length >= 3 && sinExplicar.length === 1 && sinExplicar[0].length >= 3 && sinExplicar[0] !== alias) {
    return { alias, expansion: sinExplicar[0] }
  }
  return null
}

// Mismas palabras sin importar orden ni stopwords: "Crece Mas Rinse 16oz" =
// "Rinse de Crece Mas 16 oz".
const firmaConsulta = (s: string) =>
  [...new Set(tokens(s).filter((t) => !STOP.has(t.v)).map((t) => t.v))].sort().join(" ")

/** Lo que se eligio antes para este texto; si no hay exacto, para las mismas palabras en otro orden. */
function recuerdoPara(memoria: Map<string, Map<string, number>>, texto: string) {
  const exacto = memoria.get(claveConsulta(texto))
  if (exacto?.size) return exacto
  const firma = firmaConsulta(texto)
  if (!firma) return undefined
  for (const [clave, elegidos] of memoria) if (firmaConsulta(clave) === firma) return elegidos
  return undefined
}

// Une dos listas de candidatos: por producto gana el mejor puntaje; en empate,
// el orden de la primera lista.
function mezclar(a: Candidato[], b: Candidato[]): Candidato[] {
  const mejor = new Map<string, Candidato>()
  for (const c of [...a, ...b]) {
    const ya = mejor.get(c.id)
    if (!ya || c.score > ya.score) mejor.set(c.id, c)
  }
  return [...mejor.values()].sort((x, y) => y.score - x.score)
}

/**
 * Busca productos para un texto libre (sin cantidad). Tambien la usa el editor.
 * Aplica lo aprendido: busca tambien con las abreviaturas expandidas, y lo que
 * el usuario ya eligio para este mismo texto va primero.
 */
export function buscarEnCatalogo(cat: CatalogoNota, texto: string, op: OpcionesBusqueda = {}): Candidato[] {
  const limite = op.limite ?? 6
  const ap = cat.aprendizaje
  let res = buscarBase(cat, texto, op)
  if (!ap) return res
  const expandido = expandirAlias(texto, ap.alias)
  if (expandido) res = mezclar(res, buscarBase(cat, expandido, op))
  const recordados = recuerdoPara(ap.memoria, texto)
  if (recordados?.size) {
    const aprendidos = [...recordados.entries()]
      .filter(([id]) => cat.porId.has(id))
      .sort((a, b) => b[1] - a[1])
      .map(([id], i) => ({ id, score: i === 0 ? 1 : Math.max(0.5, 0.93 - i * 0.05) }))
    res = mezclar(aprendidos, res)
  }
  return res.slice(0, limite)
}

function buscarBase(cat: CatalogoNota, texto: string, op: OpcionesBusqueda = {}): Candidato[] {
  const limite = op.limite ?? 6
  const crudos = texto.split(/\s+/).filter(Boolean)

  // 1) Codigo: SKU (token suelto o letras+numero separados: "bt 56") o barcode.
  const porCodigo: Candidato[] = []
  const vistos = new Set<string>()
  const probar = (k: string) => {
    if (!esCodigo(k)) return
    for (const it of cat.porCodigo.get(k) || []) {
      if (vistos.has(it.p.id)) continue
      vistos.add(it.p.id)
      porCodigo.push({ id: it.p.id, score: 1 })
    }
  }
  for (let i = 0; i < crudos.length; i++) {
    probar(claveCodigo(crudos[i]))
    if (i + 1 < crudos.length && /^[a-z]+[-.]?$/i.test(crudos[i]) && /^\d+$/.test(crudos[i + 1])) {
      probar(claveCodigo(crudos[i] + crudos[i + 1]))
    }
    const bc = crudos[i].replace(/\D/g, "")
    if (bc.length >= 6 && bc.length === crudos[i].length) {
      const it = cat.porBarcode.get(bc)
      if (it && !vistos.has(it.p.id)) {
        vistos.add(it.p.id)
        porCodigo.push({ id: it.p.id, score: 1 })
      }
    }
  }
  if (porCodigo.length) {
    // Si el codigo existe en el almacen del header, ese va primero.
    if (op.almacen) {
      porCodigo.sort((a, b) => {
        const ia = cat.items.find((x) => x.p.id === a.id)!
        const ib = cat.items.find((x) => x.p.id === b.id)!
        return Number(ib.almacen === op.almacen) - Number(ia.almacen === op.almacen)
      })
    }
    return porCodigo.slice(0, limite)
  }

  // 2) Texto
  const q = tokens(texto).filter((t) => !STOP.has(t.v))
  const respaldo = (): Candidato[] => {
    if (!op.siempre || !cat.items.length) return []
    // Por debajo de 0.4 a proposito: un respaldo nunca le gana a un match real.
    const qt = trigramas(textoPlano(texto))
    const pool = op.almacen ? cat.items.filter((it) => it.almacen === op.almacen) : cat.items
    return (pool.length ? pool : cat.items)
      .map((it) => ({ id: it.p.id, score: 0.39 * dice(qt, trigramas(textoPlano(`${it.p.nom} ${it.p.sku || ""}`))) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limite)
  }
  if (!q.length) return respaldo()
  const calificar = (soloAlmacen: string | null) => {
    const res: Candidato[] = []
    for (const it of cat.items) {
      if (soloAlmacen && it.almacen !== soloAlmacen) continue
      let s = puntaje(q, it, cat)
      if (s <= 0) continue
      const veces = op.favoritos?.get(it.p.id)
      if (veces) s += 0.03 * Math.min(veces, 5) / 5
      res.push({ id: it.p.id, score: Math.min(1, s) })
    }
    return res.sort((a, b) => b.score - a.score)
  }

  let res = op.almacen ? calificar(op.almacen) : calificar(null)
  // Nada convincente en el almacen del header: se busca en todos (puede ser
  // un producto anotado bajo el header equivocado).
  if (op.almacen && (!res.length || res[0].score < 0.6)) {
    const todos = calificar(null)
    if (todos.length && (!res.length || todos[0].score > res[0].score + 0.1)) res = todos
  }
  const buenos = res.filter((c) => c.score >= 0.4).slice(0, limite)
  if (buenos.length || !op.siempre) return buenos
  // Nada paso el umbral: lo mejor que haya por palabras, y si no, por letras.
  return res.length ? res.slice(0, limite).map((c) => ({ ...c, score: Math.min(c.score, 0.39) })) : respaldo()
}

export function confianzaDe(c: Candidato[], porCodigo: boolean): Confianza {
  if (!c.length) return "ninguna"
  if (porCodigo) return "codigo"
  const [a, b] = c
  if (a.score >= 0.88 && (!b || b.score < a.score - 0.06)) return "alta"
  if (a.score >= 0.72) return "media"
  // Incluye el respaldo "lo mas parecido" (< 0.4): propuesta a revisar, no vacio.
  return "baja"
}

// ── Cantidad ──────────────────────────────────────────────────────────────

const RE_UNIDAD_TRAS = /^\s*(oz|ml|gr|g|mg|lb|lbs|l|lt|cc|kg|fl|%|\/|in|cm|mm|pk|ct)\b/i

interface Interpretacion {
  qty: number
  detectada: boolean
  resto: string
  /** "(3 c/u)": esa cantidad de CADA producto que coincida, no de uno. */
  cadaUno?: boolean
}

// "(3 c/u)", "3 c/u", "3c/u", "3 c.u.", "3 de cada uno", "3 cada una", "3 each".
const RE_CADA_UNO =
  /\(?\s*(\d{1,4})\s*(?:de\s+)?(?:c\s*\/\s*u|c\.\s*u\.?|cada\s+un[oa]|cada|each)\.?\s*\)?(?=\s|$|[.,;])/i

function interpretaciones(linea: string): Interpretacion[] {
  const out: Interpretacion[] = []
  const limpiar = (s: string) => s.replace(/\s+/g, " ").trim()

  const cada = linea.match(RE_CADA_UNO)
  if (cada && cada.index !== undefined) {
    const resto = linea.slice(0, cada.index) + " " + linea.slice(cada.index + cada[0].length)
    out.push({ qty: parseInt(cada[1], 10), detectada: true, resto: limpiar(resto), cadaUno: true })
    return out
  }

  // Marcas explicitas: la cantidad no admite duda. Las de FINAL de linea van
  // primero: en "51U - 4" la cantidad es el 4, el "51U" es un tono (si no, el
  // "u" de unidades se llevaba el 51).
  const explicitas: [RegExp, number][] = [
    [/[:=]\s*(\d{1,4})\s*$/, 1],
    [/\(\s*(\d{1,4})\s*\)\s*$/, 1],
    [/\s[-–—]\s*(\d{1,4})\s*$/, 1],
    [/(?:^|\s)(?:x|qty|cant(?:idad)?|cnt)\s*[:=]?\s*(\d{1,4})(?=\s|$|[.,;])/i, 1],
    [/(?:^|\s)(\d{1,4})\s*(?:dz|dzn|doc|docena|docenas)(?=\s|$|[.,;])/i, 12],
    [/(?:^|\s)(\d{1,4})\s*(?:x|pcs?|pzs?|pz|piezas?|unid(?:ades)?|unds?|uds?|u|units?|ea|cajas?|cjs?|cj|bx|box(?:es)?)(?=\s|$|[.,;])/i, 1],
  ]
  for (const [re, mult] of explicitas) {
    const m = linea.match(re)
    if (m && m.index !== undefined) {
      const resto = linea.slice(0, m.index) + " " + linea.slice(m.index + m[0].length)
      out.push({ qty: parseInt(m[1], 10) * mult, detectada: true, resto: limpiar(resto) })
      return out
    }
  }

  // Implicitas: numero suelto al principio o al final. Se prueban ambas (y
  // "sin cantidad") y gana la que mejor explica el producto: asi el "280" de
  // "Nutrisse 280" queda como tono y no como cantidad.
  const ini = linea.match(/^(\d{1,4})\s+(.*)$/)
  if (ini && !RE_UNIDAD_TRAS.test(ini[2])) {
    out.push({ qty: parseInt(ini[1], 10), detectada: true, resto: limpiar(ini[2]) })
  }
  const fin = linea.match(/^(.*\S)\s+(\d{1,4})$/)
  if (fin && !/[\/.,]$/.test(fin[1])) {
    out.push({ qty: parseInt(fin[2], 10), detectada: true, resto: limpiar(fin[1]) })
  }
  out.push({ qty: 1, detectada: false, resto: limpiar(linea) })
  return out
}

// ── Headers ──────────────────────────────────────────────────────────────

function headerDe(linea: string, almacenes: AlmacenNota[]): string | null {
  if (/\d/.test(linea)) return null
  const n = normTag(linea)
  if (!n) return null
  const palabras = n.split(" ").length
  for (const a of almacenes) {
    for (const nombre of [a.nombre, a.id]) {
      const k = normTag(nombre)
      if (!k) continue
      const sinEspacio = n.replace(/ /g, "")
      if (n === k || sinEspacio === k.replace(/ /g, "")) return a.id
      if ((` ${n} `).includes(` ${k} `) && palabras <= k.split(" ").length + 2) return a.id
    }
  }
  return null
}

// ── Familias y "c/u" ─────────────────────────────────────────────────────

// Linea "corta": un tono o numero con su cantidad ("10 - 6", "51U - 4"), sin
// ninguna palabra de verdad. Bajo una familia se lee como parte de ella.
const esCorta = (linea: string) => /\d/.test(linea) && !/[a-zñáéíóú]{3,}/i.test(linea)

// Todos los productos que contienen TODAS las palabras de la linea ("Rompe
// Pecho" -> los 7 Rompe Pecho). Exige coincidencia completa por palabra (con
// tolerancia a acentos/plurales), no aproximada: "pecho" no trae "Pechito".
function todosLosQueCoinciden(cat: CatalogoNota, texto: string, almacen: string | null): ProdIdx[] {
  const q = tokens(texto).filter((t) => !STOP.has(t.v) && !UNIDADES.has(t.v))
  if (!q.length) return []
  const cumple = (it: ProdIdx) => q.every((t) => matchTok(t, it.palabras) >= 0.99)
  const enAlmacen = almacen ? cat.items.filter((it) => it.almacen === almacen && cumple(it)) : []
  const res = enAlmacen.length ? enAlmacen : cat.items.filter(cumple)
  return res.sort((a, b) => a.p.nom.localeCompare(b.p.nom))
}

// ── Parser principal ─────────────────────────────────────────────────────

interface Resuelta {
  int: Interpretacion
  cand: Candidato[]
  valor: number
  codigo: boolean
  consulta: string
}

function resolverLinea(
  linea: string,
  cat: CatalogoNota,
  almacen: string | null,
  favoritos: Map<string, number> | undefined,
  prefijo: string | null,
): Resuelta {
  // La familia es contexto, no requisito: "Nutrisse Tintes" + "51U" tiene que
  // encontrar "Nutrisse Ultra Cobertura 51u", que no dice "tinte". Se prueba la
  // familia completa y recortada por el final ("Nutrisse") y gana la mejor.
  const palabrasFam = (prefijo || "").split(/\s+/).filter(Boolean)
  const prefijos = palabrasFam.length ? palabrasFam.map((_, i) => palabrasFam.slice(0, palabrasFam.length - i).join(" ")) : [""]
  const consultaDe = (pre: string, resto: string) => `${pre} ${resto}`.trim()
  let mejor: Resuelta | null = null
  for (const int of interpretaciones(linea)) {
    for (const pre of prefijos) {
      const consulta = consultaDe(pre, int.resto)
      const cand = buscarEnCatalogo(cat, consulta, { almacen, favoritos, siempre: true })
      const codigo = cand.length > 0 && cand[0].score === 1 && esCodigoEn(consulta, cat)
      let valor = cand[0]?.score ?? 0
      if (int.qty > 200) valor -= 0.1 // un pedido de 280 unidades es mas probable un tono/tamaño
      if (int.detectada) valor += 0.01 // casi toda linea trae cantidad
      if (!mejor || valor > mejor.valor) mejor = { int, cand, valor, codigo, consulta }
    }
  }
  let m = mejor!
  // Si el producto es solo una suposicion (nada coincidio bien), el numero
  // de la nota casi seguro es la cantidad: no se lo regala a un "4 oz".
  if ((m.cand[0]?.score ?? 0) < 0.4 && !m.int.detectada) {
    const conQty = interpretaciones(linea).find((x) => x.detectada)
    if (conQty) {
      const consulta = consultaDe(prefijos[0], conQty.resto)
      const cand = buscarEnCatalogo(cat, consulta, { almacen, favoritos, siempre: true })
      m = { int: conQty, cand, valor: cand[0]?.score ?? 0, codigo: false, consulta }
    }
  }
  return m
}

export function parsearNota(
  texto: string,
  cat: CatalogoNota,
  almacenes: AlmacenNota[],
  favoritos?: Map<string, number>,
): LineaNota[] {
  const out: LineaNota[] = []
  let actual: string | null = null
  // Familia vigente ("Nutrisse Tintes"): se apaga con un almacen, otra
  // familia, o una linea que se entiende mejor sola.
  let familia: string | null = null
  let id = 0

  // Viñetas y enumeracion de listas ("- ", "• ", "3) ", "3. ")
  const limpias = String(texto || "")
    .split(/\r?\n/)
    .map((original, i) => ({ original, num: i + 1, linea: original.replace(/^[\s\-*•·>◦▪–—]+/, "").replace(/\s+$/, "") }))
    .filter((l) => /[a-z0-9]/i.test(l.linea))

  limpias.forEach(({ original, num, linea }, idx) => {
    const fila = (resto: Omit<LineaNota, "id" | "num" | "texto">): LineaNota => ({ id: ++id, num, texto: original.trim(), ...resto })

    const h = headerDe(linea, almacenes)
    if (h) {
      actual = h
      familia = null
      out.push(fila({
        tipo: "header", almacen: h, consulta: "",
        qty: 0, qtyDetectada: false, candidatos: [], elegido: null, confianza: "ninguna",
      }))
      return
    }

    // Encabezado de familia: "Nutrisse Tintes:" (con dos puntos), o una linea
    // sin numeros seguida de al menos dos lineas cortas ("10 - 6").
    const sinPuntos = linea.replace(/:\s*$/, "").trim()
    const conDosPuntos = /:\s*$/.test(linea) && /[a-z]{2,}/i.test(sinPuntos) && !RE_CADA_UNO.test(linea)
    const siguen = limpias.slice(idx + 1, idx + 3)
    const sinDosPuntos =
      !/\d/.test(linea) &&
      siguen.length === 2 &&
      siguen.every((s) => esCorta(s.linea) && !esCodigoEn(s.linea, cat) && !headerDe(s.linea, almacenes))
    if (conDosPuntos || sinDosPuntos) {
      familia = sinPuntos
      out.push(fila({
        tipo: "grupo", almacen: actual, consulta: familia, grupo: familia,
        qty: 0, qtyDetectada: false, candidatos: [], elegido: null, confianza: "ninguna",
      }))
      return
    }

    // "3) shampoo x 6": la enumeracion solo se quita si hay otra cantidad.
    const enumerada = linea.match(/^\d{1,3}[.)]\s+(.*)$/)
    if (enumerada) {
      const sin = interpretaciones(enumerada[1])
      if (sin[0].detectada) linea = enumerada[1]
      else linea = linea.replace(/^(\d{1,3})[.)]/, "$1")
    }

    // "Rompe Pecho (3 c/u)": una fila por cada producto que coincida.
    const primera = interpretaciones(linea)[0]
    if (primera.cadaUno) {
      // Bajo una familia, "(2 c/u)" sin palabras propias = toda la familia; con
      // palabras propias ("Rompe Pecho (3 c/u)") la familia termino.
      const sinPalabras = !/[a-zñáéíóú]{3,}/i.test(primera.resto)
      if (!sinPalabras) familia = null
      const consulta = familia ? `${familia} ${primera.resto}`.trim() : primera.resto
      const todos = todosLosQueCoinciden(cat, consulta, actual)
      if (todos.length) {
        const candidatos = todos.map((it) => ({ id: it.p.id, score: 1 }))
        for (const it of todos) {
          out.push(fila({
            tipo: "producto", almacen: actual, consulta, cadaUno: true, grupo: familia,
            qty: Math.max(1, primera.qty), qtyDetectada: true,
            candidatos, elegido: it.p.id, confianza: "alta",
          }))
        }
        return
      }
      // Nada coincide con todas las palabras: se lee como una linea normal.
    }

    let m: Resuelta
    if (familia && esCorta(linea)) {
      m = resolverLinea(linea, cat, actual, favoritos, familia)
    } else if (familia) {
      // Una linea con palabras bajo una familia: se queda en la familia solo
      // si asi se entiende claramente mejor ("rubio 7 - 3"); si no, la familia
      // termino.
      const sola = resolverLinea(linea, cat, actual, favoritos, null)
      const conFamilia = resolverLinea(linea, cat, actual, favoritos, familia)
      if (conFamilia.valor > sola.valor + 0.02) m = conFamilia
      else {
        m = sola
        familia = null
      }
    } else {
      m = resolverLinea(linea, cat, actual, favoritos, null)
    }

    out.push(fila({
      tipo: "producto",
      almacen: actual,
      consulta: m.consulta,
      grupo: familia,
      qty: Math.max(1, m.int.qty),
      qtyDetectada: m.int.detectada,
      candidatos: m.cand,
      elegido: m.cand[0]?.id ?? null,
      confianza: confianzaDe(m.cand, m.codigo),
    }))
  })
  return out
}

function esCodigoEn(texto: string, cat: CatalogoNota): boolean {
  const crudos = texto.split(/\s+/).filter(Boolean)
  for (let i = 0; i < crudos.length; i++) {
    const k = claveCodigo(crudos[i])
    if (esCodigo(k) && cat.porCodigo.has(k)) return true
    if (i + 1 < crudos.length && esCodigo(claveCodigo(crudos[i] + crudos[i + 1])) && cat.porCodigo.has(claveCodigo(crudos[i] + crudos[i + 1]))) return true
    const bc = crudos[i].replace(/\D/g, "")
    if (bc.length >= 6 && bc.length === crudos[i].length && cat.porBarcode.has(bc)) return true
  }
  return false
}
