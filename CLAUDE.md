# CLAUDE.md — v0-palm-hills

Sistema de gestión para negocios de salud/belleza. Desarrollado con Next.js 16 + React 19 + TypeScript + Supabase.

---

## Tech Stack

- **Framework**: Next.js 16.2.4 (App Router, client components)
- **UI**: React 19, Tailwind CSS 4, Radix UI (30+ componentes)
- **DB/Auth**: Supabase (PostgreSQL + Auth SSR)
- **PDF**: @react-pdf/renderer (server-side, rutas API) para facturas/estimates
- **Forms**: react-hook-form + zod
- **Search**: fuse.js + motor propio (lib/search.ts) con soporte fonético español
- **Excel/ZIP**: xlsx + jszip para importaciones masivas
- **Deploy**: Vercel + Supabase Cloud
- **Package manager**: SOLO npm (package-lock.json). El pnpm-lock.yaml se eliminó — si reaparece, Vercel falla con ERR_PNPM_OUTDATED_LOCKFILE

---

## Estructura de Carpetas

```
app/
  page.tsx                  # Componente monolítico principal (~6900 líneas) — todos los tabs
  layout.tsx                # Root layout con Vercel Analytics + apple-touch-icon
  auth/                     # Login, sign-up, callback OAuth
  api/admin/users/          # API admin-only para gestión de usuarios
  api/facturas/[id]/pdf/    # PDF de factura generado server-side (auth requerida)
  api/ordenes/[id]/pdf/     # PDF de estimate generado server-side
  clientes/[id]/            # Perfil de cliente, nueva-orden, estado-cuenta
  ordenes/[id]/estimado/    # Vista de estimate (el pick se hace en el tab Ordenes)
  facturas/[id]/            # Detalle de factura (pagos, revertir, PDF)
  notas-credito/[id]/       # Documento de nota de crédito + aplicar a factura
  remitos/[id]/             # Documento de remito imprimible (Castillo)
components/
  bottom-nav.tsx            # Navegación inferior mobile (píldora activa)
  ui/                       # Componentes Radix UI estilizados (50+)
lib/
  supabase/client.ts        # Cliente browser
  supabase/server.ts        # Cliente SSR (usado por las rutas de PDF)
  pdf/documento-pdf.tsx     # Generador PDF compartido factura/estimate (@react-pdf)
  search.ts                 # Motor de búsqueda avanzado con Levenshtein + fonética
  delivery.ts               # Helpers de fechas de entrega
  print.ts                  # (legacy) utilidades de impresión
  utils.ts                  # cn() para merge de clases CSS
scripts/
  test-pdf.ts               # Test del PDF: npx tsx scripts/test-pdf.ts (paginación, headers)
hooks/
  use-mobile.ts             # Detección de pantalla mobile
  use-toast.ts              # Notificaciones toast
supabase/
  functions/backup-database/ # Cloud function de respaldo
```

---

## Tabs / Pantallas Principales

| Tab | Descripción |
|-----|-------------|
| **Home** | Dashboard con meta de ventas (localStorage: `ph_meta_YYYY-MM`), métricas, últimas facturas, log de actividad |
| **Clientes** | CRUD clientes, importación Excel, foto de local, código auto-numérico (`01-0001`) |
| **Inventario** | Dual almacén (palmhills / castillo), fotos, SKU, stock mínimo, importación masiva Excel+ZIP |
| **Facturas** | Sub-tabs Invoices, Credits, Receipts y Remitos; sin impuestos; detalle con pagos |
| **Ordenes** | Sub-tabs Orders/Quotations. Orders: flujo orden → pick → factura, envíos parciales por almacén. Quotations: cotizaciones independientes que no reservan inventario (ver tabla `cotizaciones`) |
| **Calendario** | Fechas de entrega (🚚), visitas, cobros, pedidos; los eventos alimentan el selector de fecha en órdenes/facturas |
| **P&L** | Reporte de utilidad por periodo + gestión de gastos operativos pagados |
| **Purchases** | Ingresado de inventario: facturas de compra a proveedores, actualiza stock y costo |
| **Reports** | Hub central de reportes (2026-08-01) — reemplazó a P&L en el bottom nav; el P&L es un cuadro más adentro. Ver sección "Reports" abajo |
| **Mejoras** | Backlog de tareas internas con prioridad y costo estimado — accesible desde el menú "More" (⋯) del header, no en el bottom nav |
| **Users** | Solo admin — gestión de usuarios en Supabase Auth — accesible desde el menú "More" (⋯) del header |

**Navegación (2026-08-01):** el bottom nav muestra `dash, cal, fact, cli, inv, ord, rep, com` — `rep` (Reports) reemplazó a `pl` (P&L) el 2026-08-01, decisión explícita del usuario ("reemplazar, no agregar un 9no tab"). `pl` sigue en `ALL_TAB_IDS` a propósito: `?tab=pl` abre Reports parado en el Income Statement (el sub-reporte se consume UNA vez vía `repSub` en AppContent, si no rebotaría ahí cada vez que se vuelve al tab).

**Navegación (2026-07-21, histórico):** el bottom nav mostraba `dash, cal, fact, cli, inv, ord, pl, com` (`components/bottom-nav.tsx` → `NAV_TABS`). Mejoras y Users se movieron a un menú desplegable "More" (botón ⋯ en el header de `app/page.tsx`) porque son de uso poco frecuente — decisión explícita del usuario para no saturar el bottom nav al agregar P&L/Purchases. `ALL_TAB_IDS` (superset que incluye `mej`/`usr`) es lo que valida el parámetro `?tab=` en la URL — si se agregan tabs nuevos que no van en el bottom nav, hay que añadirlos ahí también o el deep-link no los reconoce. **Payroll (2026-07-27)** vive en el More (⋯) como `NominaModal`, solo admin (los sueldos son el dato más sensible de la app). Los widgets del Home navegan entre tabs disparando el evento `ph:goto-tab` (CustomEvent con el id del tab) que AppContent escucha — Dashboard no recibe `setTab` como prop.

**Idioma ES/EN (2026-07-27):** `lib/i18n.ts` — hook `useLang()` que devuelve `{ lang, setLang, t }`. Preferencia POR DISPOSITIVO (`localStorage` `ph_lang`, mismo criterio que el tema oscuro), toggle en Appearance (Settings). Diccionario plano: la CLAVE es el texto en inglés tal cual está en el UI, el valor su traducción — una clave sin traducir se muestra en inglés, nunca rompe. Cambiar idioma re-renderiza vía suscriptores del hook. **Cobertura actual**: bottom nav, header/menús (More/Settings/TITLES), Home completo (todos los widgets) y los features nuevos del 2026-07-27; el resto de tabs (Calendario, Facturas, Clientes, Inventario, Ordenes, P&L interno, Purchases, páginas standalone) sigue en inglés — se migra incrementalmente envolviendo strings con `t()` y agregando la clave al diccionario. OJO: en componentes que ya usan `t` como variable de map (ej. `todos.map((t) => ...)` en Dashboard), bindear como `const { t: tr } = useLang()`.

**Settings (ruedita, 2026-07-24):** el header ganó un segundo botón (ícono de engranaje, `NAV_ICONS.set`) separado del "More" (⋯) — pedido explícito del usuario: "no incluyas Improvements/Salespeople/Warehouses [en Settings], esas son tablas del app, lo demás son configuraciones". Se abre `SettingsModal`, un grid de "cuadros" tipo catálogo (mismo lenguaje visual que las tarjetas de producto en Inventario: ícono en círculo + label, `grid-cols-2`) en vez de una lista de texto como el "More". Contiene `SETTINGS_ITEMS`: Appearance (todos los roles) + Company Profile/Document Templates/Manage Users (solo admin). El "More" (⋯) se achicó a `MORE_ITEMS`: solo Improvements/Salespeople/Warehouses — las "tablas operativas" del negocio, no configuración. Ningún punto de entrada existente se perdió: Salespeople ya tenía su propio botón rápido en el tab Clientes, y ambos menús siguen abriendo las mismas modales/tabs de siempre (`EmpresaModal`, `PlantillasModal`, `AppearanceModal`, `VendedoresModal`, `AlmacenesModal`, o navegación a `usr`/`mej` vía `setTab`).

---

## Modelos de Datos (tablas Supabase)

### `clientes`
`id`, `nom`, `codigo_cliente` (formato `01-0001`), `tel` (teléfono principal), `email`, `dir`, `ciudad`, `estado_dir`, `contacto`, `estado` (Active/Inactive/Waiting), `abierto_sabados`, `foto_local` (base64), `lista_precio_id` (→ listas_precios, nullable), `vendedor_id` (→ vendedores, nullable, ver tabla `vendedores` abajo), `fax`, `telefonos` (jsonb `TelefonoContacto[]`: `{rol, nombre?, establecimiento?, num}` — contactos adicionales del cliente, ej. "Manager · Store #2 — Pete — (551) 248-3442"; `rol` es de una lista fija en `ROLES_TELEFONO` (Store/Owner/Manager/Payments/Places orders). Todo número (principal y adicionales) se formatea en vivo a `(xxx) xxx-xxxx` con `formatPhone()` — 2026-07-21, definida por duplicado en `app/page.tsx` y `app/clientes/[id]/page.tsx`, mismo patrón que otros helpers puros del proyecto)

### `vendedores` (2026-07-23)
`id`, `nombre`, `prefijo` (2 dígitos, unique — el mismo prefijo que ya usaba `codigo_cliente`), `comision_venta_pct`, `comision_cobro_pct` (dos porcentajes independientes, pedido explícito del usuario: "1% por ventas, 1% por cobros" no tienen que ser iguales), `base_comision` (`venta`|`cobros`|`ambas` — decide qué línea(s) se muestran como "la" comisión en el reporte), `activo`. RLS: select para cualquier authenticated, write bloqueado a `visitante` (mismo patrón que `compras`/`gastos`).

- **Numeración de clientes por vendedor**: antes `nextCodigoCliente` buscaba el máximo número global sin importar el prefijo (bug latente: si dos vendedores existieran, uno le robaría numeración al otro). Ahora `nextCodigoClienteFor(prefijo)` en el componente `Clientes` calcula el siguiente número SOLO dentro de ese prefijo — un vendedor nuevo (ej. `02`) empieza en `02-0001` sin pisar al `01`.
- **Asignación**: el selector de vendedor solo aparece al CREAR un cliente (en el formulario de Clientes) — recalcula `codigo_cliente` en vivo al cambiar de vendedor. Editar un cliente existente NO permite cambiar de vendedor ahí (para no confundir con renumerar su código ya asignado); la reasignación de vendedor de un cliente existente se hace en su perfil (`/clientes/[id]`, guardado instantáneo igual que Price List) y NUNCA toca `codigo_cliente` — solo decide a quién se le acredita la comisión de ahí en adelante.
- **Reporte de comisión**: pantalla "Salespeople" (`VendedoresModal` en `app/page.tsx`), accesible desde el menú More (⋯) y con botón de acceso rápido en el tab Clientes. Selector de periodo (mismo patrón que P&L: presets + rango custom). Por cada vendedor: `venta` = suma de `facturas.total` con `fecha` en rango para clientes de ese vendedor (por nombre, ya que `facturas.cli` es texto no id); `cobro` = suma de `pagos[].monto` con fecha de pago en rango para esas mismas facturas. Comisión = cada total × su propio porcentaje; se muestra según `base_comision` (una línea, la otra, o ambas).
- **Seed inicial**: "Stephanie Beltrán", prefijo `01`, 1%/1%, `ambas` — los 91 clientes existentes (todos ya usaban prefijo `01`) se le asignaron automáticamente en la migración.

### `productos`
`id`, `nom`, `sku`, `barcode`, `fabricante`, `etiquetas` (string[]), `precio`, `costo`, `cajas`, `stock`, `min`, `foto` (base64), `foto_v` (int, versión de la foto — la incrementa un trigger, ver caché de fotos), `almacen` (palmhills | castillo | null), `categorias` (jsonb `{categoriaId: valores[]}`, ver `categorias` abajo), `ubicacion` (text nullable, 2026-07-29 — ubicación física dentro del almacén, texto libre con la nomenclatura del negocio: `A-01`, `Estante 3`. Solo se edita en almacenes con `lleva_stock`; el form ofrece las ubicaciones ya usadas en ese almacén como pastillas para no terminar con "A-1"/"A01"/"a-1" siendo la misma repisa. Se guarda `null` si viene vacía, así "sin ubicación" es un solo valor y no arma dos grupos en la hoja de conteo. Aparece en la tarjeta de Inventario junto al stock y como opción de orden "Location"), `liquidacion` (bool, 2026-07-28) + `precio_liquidacion` (numeric nullable) — interruptor "Clearance" en el form de producto: lo empuja en las sugerencias de New Order y, si tiene precio, ese precio se aplica solo al agregarlo a una orden (solo si mejora el que ya le tocaba al cliente por su lista). Chip 🏷️ sobre la foto en la tarjeta de Inventario.

### `facturas`
`id`, `num` (empieza en 1001), `cli` (nombre string), `fecha`, `estado` (Pending/Partially Paid/Paid), `total`, `lineas` (LineaFactura[]), `pagos` ([{monto, fecha, nota?, metodo?}] — metodo: Cash/Zelle/Check/Card/Bank Transfer/Credit), `orden_id` (orden que la generó, para revertir). **Borrar una factura con `orden_id`** (2026-12-22) deshace la venta: devuelve al stock lo enviado, borra su orden, sus `faltantes` y su remito no enviado (antes solo borraba la factura y el stock quedaba descontado). Una factura sin orden (hecha a mano) nunca descontó stock: solo se borra. "To Order" (revertir) también borra los `faltantes` de esa orden para no contarlos dos veces al volver a completarla

### `ordenes`
`id`, `num` (empieza en 1), `cli`, `fecha`, `estado` (Pending/In Progress/Completed), `total`, `lineas` (LineaOrden[])

### `notas_credito`
`id`, `num`, `cli`, `fecha`, `monto`, `motivo`, `tipo` (amount|product), `lineas` (LineaNC[]), `aplicada` (bool), `aplicada_en` (texto), `aplicada_fecha`, `aplicada_factura_id`. Al aplicar a una factura se registra como pago (metodo "Credit") en ella; aplicada NO resta del balance global del cliente.

### `remitos`
`id`, `num` (empieza en 5001), `orden_id`, `orden_num`, `cli`, `fecha`, `lineas`, `enviado` (bool), `fecha_envio`. Se generan al completar pick de órdenes Castillo. **RLS estaba deshabilitado por completo (0 policies) hasta el 2026-07-23** — era la única tabla operativa del proyecto sin row level security, cualquiera con la anon key podía leer/escribir sin autenticarse. Se habilitó con policies select/insert/update/delete para `authenticated`, mismo patrón permisivo que `facturas` (sin bloqueo por rol, ya que remitos se generan en el mismo flujo de `completePick`). Si se crea una tabla nueva, verificar SIEMPRE `alter table ... enable row level security` + las 4 policies — ver también el caso de `eventos_calendario` arriba (le faltaba la de UPDATE).

### `recibos` (Payment Receipts, 2026-08-04)
`id`, `num` (numeración propia, empieza en **7001**), `cli`, `cliente_id` (nullable), `fecha`, `monto`, `metodo`, `nota`, `lineas` (jsonb `[{factura_id, factura_num, fecha, balance_antes, aplicado}]`), `pendientes` (jsonb `[{num, fecha, saldo}]`), `total_pendiente`, `created_at`. RLS: 4 policies PERMISSIVE para `authenticated` (mismo patrón que `facturas`/`remitos`, sin bloqueo por rol — emitir el recibo es parte del mismo flujo que registrar el pago). Migración: `migrations/2026-08-04_recibos.sql`. Ver la sección "Recibo de pago" abajo.

### `todos`
`id`, `texto`, `cliente_id`, `cliente_nom`, `fecha_limite`, `completado`, `created_at` — to-dos del dashboard y perfil de cliente.

### `config`
Tabla key/value (RLS authenticated). Keys: `remito_email` (correo fijo de remitos), `meta_YYYY-MM` (sales goal mensual — sobrevive reinstalar la PWA).

### `listas_precios`
`id`, `nombre`, `precios` (jsonb `{prodId: precio}`). Precios especiales por cliente: `clientes.lista_precio_id` apunta a UNA lista (o null = precios base). New Order / New Invoice / Edit Order usan el precio de lista como base automática (se muestra en dorado); el ajuste manual por línea va por encima. Gestión: botón "Lists" en Inventario (precios + asignación de clientes) y selector en el perfil del cliente.

### `mejoras`
`id`, `titulo`, `descripcion`, `costo`, `prioridad` (High/Medium/Low), `estado` (Pending/In Progress/Completed)

### `eventos_calendario`
`id`, `fecha` (YYYY-MM-DD), `completado` (bool, 2026-07-27 — check-in de la Ruta del Día), `tipos` (jsonb `TipoEvento[]`: delivery/visit/collect_money/order_request — 2026-07-21, antes era `tipo` singular; columna vieja sigue en la tabla sin usarse, solo por si acaso — **era NOT NULL y rompía todo INSERT nuevo** hasta que se le quitó la restricción el 2026-07-22, ver [[bugs_conocidos]]), `cliente_id` (nullable), `nota`. Un evento puede tener varios tipos a la vez (ej. Collect money + Order request en una sola visita) salvo "delivery", que siempre va solo y sin cliente. Tocar un evento en el día seleccionado del Calendario abre el mismo modal en modo edición (`updateEvento`) — antes solo se podía borrar con la "x", nunca leer la nota completa ni editar. RLS: recordar que un CRUD completo necesita las 4 policies (SELECT/INSERT/UPDATE/DELETE) — a esta tabla le faltó la de UPDATE hasta el 2026-07-22 (editar un evento fallaba con "cannot coerce the result to a single JSON object"). Consultas por delivery: NO usar `.contains('tipos', ['delivery'])` — el operador `cs` de PostgREST no resolvía bien un array de strings contra esta columna jsonb y dejaba el picker de fecha de New Order sin ningún día seleccionable (bug real, detectado el día después de la migración a `tipos`). Traer los eventos futuros (tabla chica) con `.select('fecha, tipos')` y filtrar `tipos.includes('delivery')` en el cliente.

### `actividad`
`msg`, `ts` — log de eventos del sistema (todo CRUD escribe aquí)

### `empleados` (conectada 2026-07-27, existía huérfana desde el inicio)
`id`, `nom`, `puesto`, `dept`, `sal` (tarifa: por hora si hourly, por período si salary), `ded` (deducciones fijas), `fecha`, `estado` (Active/Inactive), `email`, `tipo_pago` (`hourly`|`salary`|`commission`, agregada 2026-07-27), `periodo` (`weekly`|`biweekly`|`monthly`). RLS: select authenticated, write bloqueado a `visitante` (condición `app_metadata` en las policies PERMISSIVE). UI: `NominaModal` (menú More, solo admin) — CRUD + Run Payroll. Un empleado `commission` se paga con monto manual (las comisiones de VENTA se calculan en el reporte Salespeople, no aquí).

### `pagos_nomina` (2026-07-27)
`id`, `empleado_id` (FK on delete set null), `empleado_nom`, `desde`, `hasta`, `detalle` (ej. "40h × $16.00"), `monto`, `fecha_pago`, `gasto_id` (nullable, no poblado hoy), `created_at`. Historial de nómina por empleado. **Run Payroll** inserta una fila aquí POR EMPLEADO y además llama `addGasto({categoria: "Payroll", pagado: true, ...})` — así el pago fluye al Income Statement y al Cash Flow por el mecanismo existente de gastos sin lógica nueva en el P&L. RLS: select authenticated, write bloqueado a `visitante`.

### `gastos` (2026-07-21)
`id`, `categoria` (texto, ver `CATEGORIAS_GASTO` en page.tsx), `descripcion`, `monto`, `fecha` (fecha del gasto/vencimiento), `pagado` (bool), `fecha_pago`, `comprobante` (foto base64, opcional). RLS bloquea escritura a rol `visitante` (igual patrón que `mejoras`). Solo los gastos con `pagado = true` cuentan en el P&L, filtrados por `fecha_pago` dentro del periodo — un gasto fijo sin pagar (ej. renta pendiente) NO aparece como gasto todavía (pedido explícito del usuario).

### `categorias` (2026-07-21, filtro de almacén 2026-07-23)
`id`, `nombre` (ej. "Tipo de Negocio"), `valores` (jsonb string[], ej. `["Farmacias","Supermercados","Beauty Supply","Botanica","99 Cents"]`). Los productos guardan a cuáles valores pertenecen en `productos.categorias` (`{categoriaId: valores[]}`) — un producto puede tener varios valores de la misma categoría y pertenecer a varias categorías. Gestión: botón "🗂️ Categories" en Inventario (mismo patrón bidireccional que "Lists": crear categoría → agregar valores → buscar y asignar productos a un valor) y sección "Categories" en el edit de un producto existente (chips seleccionables, toggle instantáneo vía `setProductoCategoriaValor`, no espera al Save del form). El picker de productos (dentro de un valor) tiene un filtro All/Palm Hills/Castillo además del buscador (que también busca por marca) — antes solo mostraba los primeros 40 productos (los ya asignados + relleno) sin forma de ver el resto sin escribir en el buscador; ahora pagina con `usePagedList`/`LoadMoreButton` como el resto de la app (mismo fix aplicado a los pickers de producto y cliente en `listas_precios`). RLS: visitante lee, no escribe (igual que `mejoras`/`gastos`/`compras`). Piloto sembrado: categoría "Tipo de Negocio" con los 5 valores de ejemplo.

### Brands (2026-07-23)
Botón "🏭 Brands" en Inventario (`MarcasModal`), mismo esquema bidireccional que Categories pero opera directo sobre `productos.fabricante` (string simple, UN valor por producto) en vez del jsonb multi-valor de `categorias` — no hay tabla propia, la lista de marcas se deriva de los valores distintos ya presentes en `fabricante` entre los productos. Flujo: escribir un nombre de marca (ej. Karseell, Hair Plus, Olaplex) → se abre su picker de productos (mismo filtro de almacén + búsqueda que Categories) → tocar un producto asigna esa marca (sobreescribe cualquier marca previa) o la quita. Mutación dedicada `setProductoFabricante(prodId, fabricante)` (update dirigido, mismo patrón que `setProductoCategoriaValor`). El campo se llama "Brand" en el UI (antes "Manufacturer") — mismo dato, el usuario lo usa para organizar productos por marca comercial y así asignarlos más rápido a los tipos de negocio en Categories. **Rename (2026-07-23)**: botón "Rename" junto a "Delete brand" en el detalle de una marca — renombra en bloque el `fabricante` de todos los productos que la tenían asignada (ej. "Capilo Español" → "Capilo"), reutilizando `setProductoFabricante` por producto.

### `compras` (Ingresado de Inventario, 2026-07-21)
`id`, `num` (auto-incremental, empieza en 1), `proveedor` (texto libre), `num_factura_proveedor` (referencia opcional de la factura del proveedor), `fecha`, `total`, `lineas` (jsonb `LineaCompra[]`: `{prodId, prodNom, sku, qty, costoUnitario, almacen}`), `nota`, `comprobante` (text, data URI base64 — foto/PDF/Excel de la factura del proveedor, 2026-07-22), `comprobante_nombre` (nombre original del archivo). RLS bloquea escritura a `visitante`. Al guardar (`addCompra` en el DataContext): suma `qty` al stock de cada producto (solo `palmhills`, `castillo` no lleva stock en vivo — mismo criterio que `ajustarInventario`) y sobrescribe `productos.costo` con el `costoUnitario` más reciente de cada línea. No hay snapshot histórico de costo por compra — el costo del producto es siempre "el más reciente conocido". El comprobante: fotos se reducen con `compressComprobante` (mismo compresor de gastos), PDF/Excel se guardan sin comprimir (límite 5MB); el tipo se detecta leyendo el prefijo `data:<mime>` del data URI, no hay columna de mime type separada.

### `almacenes` (2026-07-23)
`id` (text, PK — el slug, ej. `"palmhills"`, no un uuid: así no hace falta migrar ningún dato existente), `nombre`, `icono` (emoji), `lleva_stock` (bool), `orden` (int, define cuál es el "principal"/default), `activo` (bool). RLS: select para cualquier `authenticated`, write bloqueado a `visitante` (igual que `compras`/`gastos`). Ver sección "Almacenes" en Patrones Importantes para el detalle completo de `lleva_stock` y los helpers.

### `empresa` (Company Profile, 2026-07-24)
Fila única (`id=1`, constraint que lo obliga). `nombre`, `logo` (text, data URI base64 PNG), `dir`, `ciudad`, `estado_dir`, `zip`, `telefono`, `email`, `eslogan` (2026-07-24, texto corto ej. "Beauty & Health"). RLS: select para cualquier `authenticated` (todos necesitan verla para los documentos), write bloqueado a `visitante`. Sembrada con los datos que antes estaban escritos directo en el código (Palm Hills, `(551) 248-3442`, `admin@palmhillsco.net`, eslogan "Beauty & Health") — mientras nadie edite Company Profile, todo se ve exactamente igual que antes. Tipo + `EMPRESA_DEFAULT` (fallback) en `lib/empresa.ts`, compartido entre el DataContext y las páginas standalone que generan documentos.

**Eslogan (2026-07-24):** reemplaza a ciudad/estado en el header de la app (antes mostraba `[ciudad, estado_dir]` debajo del nombre, ahora `empresa.eslogan`) y se agrega como línea nueva (itálica, gris) entre el nombre y el teléfono/email en el header de factura/estimate/quotation (pantalla + PDF) — remito y nota de crédito no lo llevan, mismo alcance que Layout options. Campo editable en Company Profile.

**Document Templates (fase B, 2026-07-24; `mensaje_recibo` agregado el 2026-08-04):** la misma fila de `empresa` tiene 6 columnas `mensaje_factura`/`mensaje_estimate`/`mensaje_cotizacion`/`mensaje_remito`/`mensaje_nota_credito`/`mensaje_recibo` (texto libre, nullable) — un mensaje opcional al cliente por tipo de documento, editable en "Document Templates" (menú More). Se muestra como bloque adicional (fondo `#f2f4ee`, itálica) junto al contenido estructural fijo (firma de entrega de la factura, disclaimer del estimate/quotation) — NO lo reemplaza. Wireado en: factura y estimate (pantalla + PDF), quotation (pantalla + PDF), remito y nota de crédito (solo pantalla, esos dos usan `window.print()` en vez de un PDF de servidor).

**Layout options (fase B2, 2026-07-24):** el usuario pidió un editor visual completo (drag/resize de cuadros, posición libre del logo, etc.) — se evaluó como un proyecto grande comparable al storefront (requeriría un canvas editor + rearquitecturar el renderer a data-driven) y el usuario, dado a elegir, prefirió esto ahora y el editor visual libre más adelante ("Ambos: opciones ahora, visual después" — el editor visual sigue diferido, no iniciar sin que lo pida). Se implementó como **presets**, no posición libre: 5 columnas más en `empresa` — `doc_logo_pos` (left/center/right), `doc_font_scale` (compact/normal/large), `doc_accent_color` (hex), `doc_show_signature` (bool, firma de entrega en factura), `doc_show_disclaimer` (bool, disclaimer de estimate/quotation). Controles en la misma pantalla "Document Templates" (menú More), arriba de Client Messages. Aplica solo a **factura, estimate y quotation** (los 3 documentos que comparten `lib/pdf/documento-pdf.tsx`) — remito y nota de crédito quedan fuera a propósito, mismo alcance que fase B.

- **PDF** (`lib/pdf/documento-pdf.tsx`): el `StyleSheet.create()` estático se volvió una función `makeStyles(accent, scale)` invocada por render (`f(n, scale)` escala cada `fontSize`/tamaño de logo). `doc_font_scale` se traduce a número vía `FONT_SCALE_FACTOR` (`lib/empresa.ts`: compact=0.85, normal=1, large=1.15) antes de pasarlo al renderer. El dorado (`#b09060`) del título "ESTIMATE"/"QUOTATION" NO es personalizable a propósito (convención ya existente "dorado solo como firma") — solo el título de INVOICE y el resto de los acentos (borde de header, totales, "Thank you") usan `doc_accent_color`.
- **Pantalla (HTML)**: como Tailwind no soporta clases arbitrarias dinámicas en runtime, el color de acento se aplica con `style={{ color/borderColor: empresa.doc_accent_color }}` inline encima de las clases Tailwind existentes, solo en los elementos del documento impreso (borde+título de header, línea de descuento, borde+monto de total, firma/"gracias") — nunca en el chrome de la app (botones Back/Print, chips de método de pago), que se queda siempre verde fijo. Wireado en `facturas/[id]`, `ordenes/[id]/estimado`, `cotizaciones/[id]` (mismos 3 documentos que el PDF).
- Todos los campos son opcionales con default seguro (`|| "#4a6741"`, `|| 1`, `?? true`) — cualquier documento viejo o ruta no actualizada se ve exactamente igual que antes.

### `cotizaciones` (Quotations, fase B, 2026-07-24)
`id`, `num` (numeración propia, empieza en 1), `cli`, `fecha`, `estado` (Pending/Accepted/Rejected/Expired), `lineas` (jsonb `LineaCotizacion[]`: `{prodId, prodNom, sku, barcode, qty, precio, precioCatalogo, almacen}` — sin `qtyEnviada`/`picked`, una cotización nunca se pickea), `total`, `valido_hasta` (fecha opcional), `mensaje` (override por-cotización, no usado por la UI actual que solo edita la plantilla global). RLS: authenticated sin bloqueo por rol (igual que `facturas`).

Documento **completamente independiente de `ordenes`** — a propósito, para resolver que antes la única forma de cotizar era crear una Orden (lo que reserva inventario vía `addOrden`/`ajustarInventario` de inmediato, aunque el cliente ni haya confirmado). Una Quotation nunca toca `productos.reservado`.

- **UI**: tab Orders tiene sub-tabs "Orders"/"Quotations" (`vistaOrdenes` en el componente `Ordenes`). "+ New Quotation" abre `CotizacionModal` (cliente vía `<select>`, líneas de producto con buscador — mismo patrón que "New Invoice" en Facturas).
- **Documento**: `/cotizaciones/[id]` (mismo mecanismo de paginación por altura medida que `/facturas/[id]`), PDF vía `/api/cotizaciones/[id]/pdf`. `lib/pdf/documento-pdf.tsx` ganó el tipo `"quotation"` (título "QUOTATION", disclaimer "does not reserve inventory", muestra `valido_hasta` si está fijada).
- **Estado**: pastillas Pending/Accepted/Rejected/Expired editables directo en el documento (solo admin).
- **Convert to Order**: botón que crea una Orden real con las mismas líneas — ahí sí se reserva inventario (respeta `lleva_stock` por almacén, mismo criterio que `ajustarInventario`) y la cotización pasa a "Accepted". Es la única forma de que una cotización se vuelva una venta real.

### `faltantes` (Missing Stock Report, 2026-07-23)
`id`, `fecha`, `orden_id`/`orden_num`, `cli`, `prod_id`/`prod_nom`/`sku`/`almacen`, `qty`, `precio`, `monto`. Sin UI para crear/editar a mano — se puebla sola en `completePick` (Ordenes): al completar un pick, cada línea que quedó en `qtyEnviada === 0` ("Missing", sin stock para enviarla) genera una fila vía `addFaltantesBulk`, con `qty` = lo pedido originalmente y `monto` = `qty × precio` (la venta que no se pudo facturar). RLS permisiva para `authenticated` (igual que `facturas`/`remitos`, sin bloqueo por rol — completar un pick no está restringido a admin). Reporte: botón "📉 Missing Stock Report" en el tab Orders (`FaltantesModal`), mismo period-preset que P&L/Vendedores + toggle "By date"/"By product" (agrupado, ordenado por $ perdido) para ver qué se queda sin stock más seguido.

---

## LineaFactura / LineaOrden

```ts
// LineaFactura
{ prodNom, sku, barcode, qty, precio, precioOriginal, almacen }

// LineaOrden
{ prodId, prodNom, barcode, sku, precio, precioFinal, qty, qtyEnviada, picked, almacen }
```

---

## Estado Global — DataContext

`DataProvider` en `app/page.tsx` expone:

**Colecciones**: `clientes`, `productos`, `facturas`, `notasCredito`, `ordenes`, `mejoras`, `eventosCalendario`, `logs`

**Computed**: `proximasFechasEntrega` (fechas futuras de tipo "delivery")

**Usuario**: `role` (admin | visitante), `readOnly` (true si visitante)

**Mutaciones**: `addCliente`, `updateCliente`, `deleteCliente`, `addClientesBulk`, `addProducto`, `updateProducto`, `deleteProducto`, `addProductosBulk`, `updateProductoFoto`, `addFactura`, `deleteFactura`, `addNotaCredito`, `deleteNotaCredito`, `addOrden`, `updateOrden`, `deleteOrden`, `addMejora`, `updateMejora`, `deleteMejora`, `addEvento`, `deleteEvento`, `refreshLogs`

**Hooks propios**: `useData()`, `usePagedList(list, resetDeps?, pageSize=40)`

---

## Patrones Importantes

### Carga de fotos en segundo plano
Las fotos (base64) se cargan en lotes para evitar timeouts de Supabase. El estado inicial se carga sin fotos.

**Caché compartido (`lib/foto-cache.ts`, extraído el 2026-07-28):** los helpers de IndexedDB (`idbOpen`/`idbGetAll`/`idbPut`, base `ph-fotos-v1`, stores `prod`/`cli`) vivían dentro de `app/page.tsx` desde el incidente de Disk IO del 2026-07-13; ahora son un módulo compartido. Cada entrada guarda `{foto, v}` con la versión `foto_v` del servidor, así solo se re-descarga la foto que cambió. **Cualquier pantalla nueva que liste productos con foto DEBE usarlo** — `nueva-orden` no lo hacía y re-descargaba las 1.680 fotos (~160 MB, 479 peticiones de 5 productos) en cada apertura, exactamente el patrón que tumbó la base. Al ser la misma base IndexedDB, la foto que ya bajó el Home le sirve a New Order sin pedirla de nuevo.

### PostgREST pagination
Tablas grandes usan `range()` manual (1000 filas por request).

### Numeración
- Facturas: empiezan en **1001**
- Órdenes: empiezan en **1**
- Clientes: código formato `XX-XXXX` (e.g., `01-0001`)

### Almacenes (genéricos y configurables, 2026-07-23)
El campo `almacen` en `productos` y en líneas de factura/orden/compra sigue siendo un string simple (el slug, ej. `"palmhills"`/`"castillo"`) — pero ya NO es un enum fijo en el código. La tabla `almacenes` (ver abajo) le agrega metadata configurable a esos slugs. Helpers en `lib/almacenes.ts`: `almacenInfo(almacenes, slug)` (nombre/icono/lleva_stock, con fallback seguro si el slug no existe) y `almacenPrincipal(almacenes)` (el almacén activo con menor `orden` — reemplaza el viejo fallback hardcodeado `|| "palmhills"` en la mayoría de los lugares que asignan un almacén real a un producto/línea nueva; los que solo arman una *clave interna* de cálculo, como los mapas de costo del P&L, se dejaron con el literal `"palmhills"` a propósito — no vale la pena enchufarles `almacenes` para cero diferencia de comportamiento). Pantalla de gestión: "Warehouses" (`AlmacenesModal`) en el menú More (⋯).

**`lleva_stock`** es el flag que reemplaza toda la lógica que antes comparaba contra el string literal `"castillo"`: decide si el almacén trackea stock en vivo (como Palm Hills) o es de paso/consignación (como Castillo hoy) — en ese caso no descuenta stock (`ajustarInventario`, `addCompra`) y **genera un remito al completar el pick** en vez de facturar directo del inventario (antes hardcodeado "solo para Castillo"; ahora es un remito por cada almacén con `lleva_stock=false` presente en el pick, así que un negocio con dos almacenes de consignación tendría dos remitos separados). También decide si el formulario de producto muestra los campos Stock/Min.

**Sin migración de datos**: la tabla se sembró con los dos almacenes ya existentes (`palmhills` lleva_stock=true, `castillo` lleva_stock=false) — ninguna fila de `productos`/`facturas`/`ordenes`/`compras` se tocó, solo se les agregó metadata a los mismos slugs que ya usaban.

### Stock y reservado (2026-12-26) — `lib/inventario.ts`
**`productos.reservado` lo calcula la base, la app NUNCA lo escribe.** Un trigger sobre `ordenes` (insert/delete/update de `estado` o `lineas`) lo deja igual a la suma de `qty` de las órdenes activas (todo menos Completed/Cancelled; los back orders cuentan), y otro trigger en `productos` ignora cualquier escritura directa. Antes cada pantalla lo sumaba/restaba por su cuenta y New Order escribía el valor que tenía en memoria: quedaron 100+ productos con reservas fantasma (ACROMONA: 400 en stock, 800 reservadas, 0 órdenes) y New Order los mostraba agotados. Migración: `migrations/2026-12-26_reservado_derivado.sql`.
- **Mover stock**: solo con `ajustarStock` (RPC `ajustar_stock`, suma atómica en la base, lanza error si falla). No leer-y-reescribir `stock`.
- **Refresco**: Home y New Order vuelven a leer stock/reservado al regresar a la app (`alVolverALaApp`), porque la PWA del iPhone queda congelada con datos viejos.
- **Editar producto** no manda `stock` ni `foto` si no se tocaron en el form (`omitir` en `updateProducto`): antes pisaba el stock con un valor viejo, y si la foto aún no había cargado la borraba.
- `completePick` se deshace solo si falla antes de crear la factura, para que reintentar no descuente dos veces.

### Company Profile (2026-07-24)
Nombre/logo/dirección/contacto editables desde "Company Profile" en el menú More (solo admin) — reemplazan lo que antes estaba escrito directo en el código en ~10 lugares distintos. `useData().empresa` (o el fetch directo a la tabla `empresa` en las páginas standalone) alimenta: el header de la app, y el encabezado de **todos** los documentos que ve el cliente — factura, estimate, remito, nota de crédito, estado de cuenta — tanto en pantalla (HTML) como en sus PDFs (incluyendo Catalog y Aging Report). El logo se sube y comprime a PNG (preserva transparencia, a diferencia de los compresores de foto de producto/comprobante que rellenan blanco) con `compressLogo`, máx. 400px.

**Deliberadamente sin tocar** (bajo impacto, se difiere hasta que haga falta): las pantallas de login/signup (`app/auth/*`) y los metadatos de `app/layout.tsx` (título de pestaña del navegador, preview al compartir el link) siguen mostrando "Palm Hills" fijo — son páginas sin sesión, y la policy de `empresa` solo permite lectura a `authenticated`. Habilitarlo requeriría una policy de SELECT pública (el nombre de la empresa no es sensible, sería razonable) o convertir el `metadata` estático de `layout.tsx` a `generateMetadata` async.

### Nombres de producto (2026-07-21)
Los nombres de producto se muestran SIEMPRE en mayúscula visualmente (clase `uppercase`, o `.toUpperCase()` en el PDF de `lib/pdf/documento-pdf.tsx` porque `@react-pdf/renderer` no soporta `textTransform`) — el dato en `productos.nom` NO se modifica, solo la presentación. Aplica en Inventario, New/Edit Order, pick sheet, New Invoice, Credit Notes, y en los documentos del cliente (factura/estimate, remito, nota de crédito). Nuevos lugares que rendericen `prodNom`/`p.nom` deben seguir esta convención. Además, no se trunca con `truncate`/"…" — se usa `break-words` para mostrar el nombre completo (excepto el badge diminuto sobre la foto del Top 3 en Home, donde el nombre completo ya se ve debajo).

### Búsqueda avanzada (lib/search.ts)
- Levenshtein con tolerancia según longitud del token
- Variantes fonéticas español: z/c→s, qu→k, v→b, h→"", y/ll→i
- Boost a coincidencias exactas y prefix

### Estilo UI (rediseño 2026-07-10, aprobado por mockup)
- Minimalista tipo Routific/Apple: un solo acento verde `#4a6741`; dorado `#b09060` solo como firma (números de documento, chips almacén)
- Superficies planas: tarjetas blancas, borde `--border #e3e7dd`, sombra sutil — el glassmorphism quedó solo en piezas viejas
- Iconos SVG de línea en botones de acción (NO emoji); los emoji 🏰/🌴 de almacén SÍ se quedan (identidad, pedido explícito)
- Toolbars de documentos: una fila de botones idénticos flex-1 estilo tab bar (icono arriba + etiqueta), tintes por acción (dorado/verde/azul/rojo)
- Chips de estado: tint suave + punto (`Badge` en page.tsx); listas de facturas/NC/remitos en formato 3 columnas apiladas uniforme
- Fondo `--background #f2f4ee` (verde-neutro); bottom nav con píldora activa
- SKUs SIEMPRE en mono gris (el usuario rechazó cambiarles color/fuente)
- **El usuario exige simetría y alineación perfecta en toda la UI** — mismos altos, filas llenas sin huecos, revisar en móvil ~390px
- Mobile-first, max-width 480px, safe-area insets; pull-to-refresh propio en todos los tabs (spinner iOS + anillo de progreso, threshold 80px)
- **Botón "+" (2026-07-22, revertido el mismo día):** componente compartido `AddPillButton` en page.tsx — cápsula verde sólida con degradado sutil (SIN brillo/highlight arriba — se probó y el usuario lo pidió quitar), elegida entre varios mockups. Se probó moverlo inline al header de cada tab, pero el usuario prefirió la ubicación flotante original — quedó como `ADD_PILL_POS` (`fixed bottom-24 right-4 z-[6]`, subido de `bottom-[72px]` para no pegarse tanto al bottom nav) en las 8 tablas donde vive. Los dos que abren un menú de varias opciones (Calendario, Inventario) apilan las opciones arriba del botón fijo, no como dropdown anclado.

### Modo oscuro / Appearance (2026-07-24)
`.dark` en `globals.css` ya existía (definido junto con `:root` desde el rediseño original) pero nunca se usaba — no había ningún toggle. Se expuso vía "Appearance" en el menú More (disponible para cualquier rol, es preferencia de dispositivo, no dato de empresa): `hooks/use-theme.ts` (`useTheme()`) agrega/quita la clase `dark` en `document.documentElement` y persiste en `localStorage` (`ph_theme`, NO en Supabase — es local a este navegador/PWA). `app/layout.tsx` corre un script inline en `<head>` que aplica la clase antes del primer paint (evita flash de tema claro al recargar con dark activo); `<html>`/`<body>` llevan `suppressHydrationWarning` por el mismo motivo.
- El tema oscuro en modo oscuro usa **verde neón `#6aaa2a`** como `--primary` (ya existía en `--chart-2`/`.dark` del rediseño original, nunca se había expuesto) — el usuario lo vio en un mockup y le encantó, así que CUALQUIER componente que use `var(--primary)`/`text-primary`/`bg-primary` cambia de verde oliva a verde neón automáticamente al activar dark, sin tocar el componente.
- Nuevas variables de glassmorphism en `:root`/`.dark`: `--glass`, `--glass-strong`, `--glass-border`, `--glass-shadow` — blanco translúcido en claro, oscuro translúcido en dark. Se usan vía `style={{ background: "var(--glass)", ... }}` (mismo patrón que `var(--secondary)`/`var(--primary)` ya usado en el resto de la app), NUNCA como clases Tailwind arbitrarias.
- **Bug: no se mantenía al cerrar y reabrir la app (fix mismo día):** el script inline aplica la clase `dark` ANTES del primer paint, pero `<html className="bg-background">` en `layout.tsx` es un valor estático que no la incluye — al hidratar, React reconcilia esa clase de vuelta a solo `"bg-background"`, borrando el `dark` que había puesto el script. Como esto pasa en cada carga completa (cerrar y reabrir la PWA = recarga completa = re-hidratación), el modo oscuro "se olvidaba" siempre, aunque `localStorage` sí lo recordaba bien. Fix en `useTheme()`: el efecto de montaje pasó de `useEffect` a **`useLayoutEffect`** y ahora también reaplica `classList.toggle("dark", ...)` él mismo (antes solo sincronizaba el estado de React, confiaba ciegamente en que el script inline bastara) — corre después de la hidratación pero antes del pintado del navegador, así que gana la carrera sin flash visible.

### Top Products / Top Clients — tabla zebra tipo documento (2026-07-27)
El widget "Top Products" del Home se rediseñó DOS veces: el podio de cristal del 2026-07-24 (elegido por mockup entre 3 opciones) le terminó pareciendo desorganizado al usuario ("5 capas de texto apiladas por columna a tamaños distintos"), y el 2026-07-27 se reemplazó — tras otra ronda de 3 mockups — por una **tabla zebra tipo documento**: el mismo lenguaje visual de las facturas (encabezado con regla `border-b-2 border-foreground`, filas alternadas `bg-secondary/40`, números tabulares alineados a la derecha). Columnas: medalla/rank (top 3 = circulito dorado/verde/gris del tema; 4+ número plano), Product (foto miniatura + nombre uppercase + SKU mono gris), Qty, Revenue. Sin barras de progreso — `calcTopProductos`/`top15` (la lógica de datos) no cambió, solo el markup. **Top 3 destacado (mismo día, segundo ajuste)**: fondo con lavado del color de su medalla (`color-mix(in srgb, <color> 8%, transparent)`), nombre en bold y monto en 13px (el anillo de color y el tamaño diferenciado de la foto del top 3 se probaron y el usuario los pidió quitar — todas las fotos van en w-10 con marco gris uniforme `border-2 border-muted-foreground/30`); la zebra corre solo del 4to en adelante (`(i - 3) % 2 === 1`). Las variables de glassmorphism (`--glass` etc.) siguen definidas en globals.css pero ya no las usa este widget.

**Mismo rediseño aplicado a `TopClientesLista`** (pedido en el mismo mensaje): columnas rank/Client/Score/Volume; la línea de comportamiento de pago ("Pays COD ⚡" / "Pays in ~Xd · Y% paid", con su color semántico rojo/verde) se mantiene como sub-línea del nombre; se eliminó la barra de progreso del score (ahora es columna numérica). Como el componente es compartido, el cambio aplica al widget del Home Y al modal "Top 10 Clients" del tab Clientes a la vez.

### Rediseño "Apple-style" — fase 1 (2026-07-22)
Aprobado por el usuario vía mockup (3 opciones de Home + 2 variantes de bottom nav mostradas antes de tocar código real — ver [[feedback_user_preferences]]). Referencia visual: capturas de Calendar/Wallet/Reminders de iOS — el usuario pidió la CURVATURA y la agrupación de Apple, no sus colores (verde `#4a6741` y dorado `#b09060` se mantienen intactos).

- **Radio de tarjeta global**: `rounded-2xl` → `rounded-3xl` en TODAS las tarjetas de página (page.tsx y las pantallas de detalle: perfil de cliente, factura, nota de crédito, aging report, editor de listas de precios). Excepción intencional: las celdas del calendario quedan en `rounded-2xl` (cuadrado) o `rounded-full` (círculo de "hoy"/seleccionado) — bumpearlas también se veía mal en un elemento tan chico.
- **Bottom nav**: una sola caja curva flotante (`rounded-[26px]`, con margen del borde, `bg-card/90 backdrop-blur-md`) en vez de barra pegada de borde a borde. Los 8 tabs y sus íconos reales quedan intactos adentro; el activo tiene su propia píldora verde.
- **"Hoy" en ambos calendarios** (tab Calendario y el selector de fecha en `nueva-orden`): círculo sólido verde con número en blanco (convención real de Apple Calendar), reemplazando el anillo dorado anterior. Tiene prioridad visual sobre el tinte de "delivery day" ese mismo día.
- **Navegación de mes**: los botones ‹ › + el texto "Mes Año" pasan de 3 elementos sueltos a una sola cápsula agrupada (`bg-muted rounded-full`).
- **Home**: la meta de ventas pasa de tarjeta plana a un hero con degradado verde (`from-[#82a175] via-primary to-[#3c5536]`, barra de progreso blanca — se eliminó el color dinámico ámbar/azul/gris del progreso porque no contrastaba bien sobre el degradado). Sales this month / Invoices / Clients / Low stock pasan del grid 2×2 a una lista de filas con ícono en círculo de color.
- **Pendiente (fase 2, no hecho todavía)**: agrupar en una sola cápsula translúcida los toolbars de botones sueltos que quedan en Facturas (buscador + aging report), etc. — el usuario aprobó el concepto en el mockup pero esta parte no se aplicó aún, solo Home/Calendario/Nav/radios. El de Inventario (Top/Lists/Catalog/Categories/Brands) ya se resolvió distinto, ver "Inventory Tools" abajo.

### Inventory Tools (2026-07-24)
Las 5 píldoras sueltas (Top/Lists/Catalog/Categories/Brands) que se cortaban a dos filas en pantallas angostas (fix puntual del 2026-07-23 las separó en su propia fila con `flex-wrap`, pero seguían ocupando una fila entera) se reemplazaron por un solo botón 🛠️ al lado del contador de productos (misma fila que "Sort by · N prod."), que abre `InventoryToolsModal` — un grid de 3 columnas con los 5 accesos como cuadros (mismo componente visual que `SettingsModal`, pero con emoji en vez de íconos SVG, ya que estos 5 siempre usaron emoji). El usuario vio 5 mockups (fila con scroll horizontal, grid en bandeja, barra de vidrio solo-íconos, ícono en el header, integrado en la fila de sort) y eligió la bandeja-grid con el trigger integrado en la fila existente — no agrega ninguna fila nueva a la pantalla.

### Impresión / PDF (definitivo 2026-07-11)
NO usar `window.print()`: iOS/WebKit no repite `<thead>` ni respeta cortes de página. Los botones Print/PDF hacen fetch a `/api/facturas/[id]/pdf` o `/api/ordenes/[id]/pdf` (generación con @react-pdf/renderer, size LETTER, header `<View fixed>` repetido por página) y abren el **share sheet nativo** con el archivo (`navigator.share({files})`) → opción Print/Save/AirDrop. Test: `npx tsx scripts/test-pdf.ts`.

**Fallback si `navigator.share()` falla (2026-07-24):** iOS revoca el "user activation" (el gesto de toque que habilita `navigator.share()`) si pasa demasiado tiempo entre el tap del botón y la llamada — no es un timeout fijo, pero un `fetch` lento o, peor, un loop async antes del fetch (como comprimir 100+ fotos en `CatalogoModal.generar`) fácilmente lo agota. Cuando eso pasa, `navigator.share()` tira `DOMException` `NotAllowedError` con el mensaje engañoso "possibly because the user denied permission" — el usuario NO canceló nada, el navegador ya no lo dejaba compartir. Los 4 lugares que comparten PDF (`facturas/[id]`, `ordenes/[id]/estimado`, `cotizaciones/[id]`, `CatalogoModal` en Inventario) ahora atrapan el `catch` de `navigator.share()` por separado: si tira `AbortError` (cancelación real del share sheet) no hace nada; cualquier otro error (`NotAllowedError` incluido) cae a `window.open(URL.createObjectURL(blob), "_blank")` — el PDF ya se generó bien, solo no se pudo compartir, así que igual se le muestra al usuario en vez de un alert de error.

**Statement y nota de crédito también por PDF de servidor (2026-11-23):** eran los dos documentos que seguían con `window.print()` y en Safari de iPhone el botón no abría nada ("solo se me imprimen las facturas"). Ahora: `lib/pdf/cuenta-pdf.tsx` (`renderEstadoCuentaPdf` + `renderNotaCreditoPdf`, comparten encabezado/estilos; sin opciones de Document Templates, igual que en pantalla) y rutas GET `/api/clientes/[id]/estado-cuenta/pdf?fecha=YYYY-MM-DD` (la fecha de "hoy" la manda el teléfono — el servidor corre en UTC) y `/api/notas-credito/[id]/pdf`. El flujo fetch → share sheet → fallback vive en `lib/compartir-pdf.ts` (`compartirPdf(url, nombre)`) — **usarlo en cualquier documento nuevo** en vez de copiar el bloque otra vez; si `window.open` también queda bloqueado navega al PDF en la misma pestaña. Helvetica no trae emoji ni el menos tipográfico U+2212: los créditos van con guion normal. `lib/print.ts` se eliminó. Test: `npx tsx scripts/test-cuenta.ts`. **Remito (2026-12-16):** era el último que quedaba con `window.print()`. Ahora usa `renderRemitoPdf` (en el mismo `lib/pdf/cuenta-pdf.tsx`) + GET `/api/remitos/[id]/pdf` + `compartirPdf`. Sin precios, con el encabezado de columnas repetido en cada hoja. Test: `npx tsx scripts/test-remito.ts`. Ya no queda ningún documento con `window.print()`.

### Inputs de dinero — `MoneyInput` (2026-07-23)
`components/ui/money-input.tsx`: input estilo POS/cajero para cualquier campo en USD $. El usuario solo escribe dígitos (sin punto decimal) y el valor se acomoda solo de centavos hacia la izquierda — 1 → 0.01, 12 → 0.12, 123 → 1.23 — igual que una calculadora de caja registradora; backspace corre en reversa. Props: `value`/`onChange` son siempre dólares (`number`), el manejo interno es en centavos; acepta el resto de props nativas de `<input>` (`onBlur`, `onKeyDown`, `autoFocus`, `className`, etc.) por spread. Reemplazó los `<input type="number" step="0.01">` y los `<input type="text" inputMode="decimal" pattern="[0-9]*[.,]?[0-9]*">` sueltos en: precio/costo de producto, pago de factura, monto de nota de crédito (general y por línea), gasto, costo unitario de compra, precio ajustado por línea en New Order/Edit Order, meta de ventas.
**Excepción deliberada**: el campo de precio especial por cliente en `components/lista-precios-editor.tsx` NO se convirtió — ahí un campo vacío significa "usar precio base" (semántica de borrar/anular que `MoneyInput` no soporta, siempre resuelve a un monto).

### Descuento de lista de precios en documentos (2026-07-20, switch maestro 2026-07-27)
Facturas y estimates guardan `precioCatalogo` por línea (precio de catálogo puro, sin lista) además de `precio`/`precioOriginal`. En `/facturas/[id]` y `/ordenes/[id]/estimado` hay dos switches:
- **"Show discounts"** (maestro, 2026-07-27, **apagado por defecto** — el documento sale limpio salvo que se prenda a mano): aparece si hay CUALQUIER descuento que ocultar — ajuste manual por línea O descuento de lista. Apagado, el documento queda limpio: solo precios finales, sin tachados ni línea "Discount" (Subtotal = Total). Antes el ajuste manual se mostraba tachado siempre sin forma de ocultarlo (pedido del usuario a raíz de la orden #81).
- **"Show list price as discount"**: solo visible con el maestro encendido y si hay descuento de lista que revelar; decide si el precio tachado es el de catálogo (revela también el descuento de la lista) o el histórico (solo el ajuste manual línea por línea).

El PDF respeta ambos vía `?discounts=1|0&listDiscount=1|0` (`discounts` default 1 por compatibilidad; con 0 la ruta simplemente omite `precioOriginal` en cada `LineaDoc` — `lib/pdf/documento-pdf.tsx` no necesitó cambios, ya era data-driven). Documentos viejos sin `precioCatalogo` lo completan al vuelo con un query a `productos` (por `prodId` en órdenes; por SKU+almacén o nombre en facturas, que no guardan `prodId`).

### Catálogo de productos (2026-07-21, rediseño + agrupado por marca 2026-07-24)
Botón "📖 Catalog" en Inventario abre un modal (`CatalogoModal`) con 3 opciones: almacén (Palm Hills/Castillo/Both), mostrar precio, incluir fotos. El navegador filtra `productos` (ya en memoria vía `useData()`), y si hay fotos las reduce a miniatura ANTES de mandarlas (`compressCatalogPhoto`, canvas) — `@react-pdf/renderer` no recomprime imágenes al embeberlas, así que las ~2200 fotos completas del inventario generarían un PDF de cientos de MB. La ruta `/api/reportes/catalogo/pdf` es POST (no GET): recibe los productos ya resueltos del cliente en vez de consultar Supabase, evitando además sumar una librería de imágenes (sharp/jimp) al servidor — riesgo de deploy en Vercel que no valía la pena para un reporte ocasional. Test: `npx tsx scripts/test-catalogo.ts`.

**Rediseño premium (2026-11-23) — reemplaza lo de abajo del 2026-07-24.** Elegido por mockup entre 3 propuestas (Atelier / Vitrina / Line Sheet): el usuario eligió **portada de Atelier** (verde profundo `#2c4527` a sangre, doble marco dorado, logo en círculo blanco, "The Collection" en Cormorant italic, fila de cifras productos/año — "Brands" se quitó a pedido: el fabricante aún no está cargado en todos los productos y la cifra no sería real) **sin ningún producto en la portada** (pedido explícito), y **hojas de Vitrina** (banda sage por marca con su cantidad, grid de 4 tarjetas, foto sobre blanco, precio en pastilla verde, Manrope). Sin fotos (switch apagado) sale una lista zebra con la misma banda.
- **Productos sin foto → emoji** según el nombre (`emojiDeProducto` en `lib/pdf/catalogo-pdf.tsx`; el primer grupo que coincide gana, por eso "Cold & flu" va antes que "Medicine": NyQuil dice "caplets"). Se dibujan como PNG de **Twemoji** porque @react-pdf no puede usar los emoji del sistema.
- **Assets** en `public/catalogo/`: 7 TTF estáticos (Cormorant Garamond, Manrope, IBM Plex Mono — de Fontsource; @react-pdf no lee fuentes variables) + `emoji/<codepoint>.png`. La ruta los lee **del disco** (`next.config.mjs` → `outputFileTracingIncludes` los mete en la función de esa ruta) y si no están cae a URL del propio sitio. Una ruta local de Windows (`C:\…`) se lee a Buffer: @react-pdf la toma por una URL con protocolo "c:" y falla con "fetch failed".
- `Font.registerHyphenationCallback((w) => [w])`: los nombres de producto nunca se cortan con guión a mitad de palabra. Es global de @react-pdf: afecta también a los otros PDFs una vez generado un catálogo en la misma instancia.
- La banda de cada marca va en un bloque `wrap={false}` junto con su primera fila (4 tarjetas / 3 filas de lista): nunca queda sola ni partida al pie de una hoja.
- El logo de la portada va a 100pt dentro del círculo de 150: el PNG trae fondo blanco cuadrado y más grande se le salen las esquinas.
- Test: `npx tsx scripts/test-catalogo.ts` → `scripts/test-catalogo-{grid,muestra,lista}.pdf` con productos reales de Palm Hills (la "muestra" es corta, para revisarla a ojo).

**Rediseño (2026-07-24):** el usuario mandó un catálogo de referencia (mockup de muebles con portada + secciones) pidiendo algo "bonito", no genérico. `lib/pdf/catalogo-pdf.tsx` ganó:
- **Portada** (`CoverPage`, página propia antes del contenido): panel superior verde con el logo real de la empresa (`empresa.logo`, mismo Buffer que usan factura/estimate/quotation) en una tarjeta blanca, nombre de la empresa, regla dorada, un anillo concéntrico sutil como textura (`RingMark`, `strokeOpacity` — **no** usar `style={{opacity}}` en el `<Svg>` contenedor, `@react-pdf/renderer` no lo respeta ahí, hay que ponerlo por elemento). Un primer intento de silueta de palmera vectorial a mano (5 hojas simétricas rotadas) terminó leyéndose como una hoja de cannabis por el patrón radial simétrico — se descartó por completo a favor de los anillos, más seguro. Panel inferior blanco: título "PRODUCT CATALOG", almacén + cantidad de productos + fecha, y footer con teléfono/correo de la empresa separado por el `·` de `empresaContacto()`.
- **Header/footer en las hojas de producto**: header con logo chico + nombre + "Product Catalog — {almacén}" a la izquierda, "CATALOG" + fecha a la derecha. Footer nuevo (`fixed`, con `render={({pageNumber, totalPages}) => ...}` igual que documento-pdf.tsx): nombre + cantidad + fecha a la izquierda, "Page X of Y" a la derecha — antes no había numeración de página en ningún lado.
- **Bug de layout arreglado de paso**: las tarjetas del grid (`width: 31.8%`, `marginRight: 2.3%`) aplicaban el margen incluso a la 3ra columna, sumando 102.3% de ancho de fila — Yoga (el motor de layout de `@react-pdf`) las envolvía a solo 2 por fila en vez de 3, inflando la cantidad de páginas al doble. Fix: `marginRight: 0` en cada 3er elemento (`(i + 1) % 3 === 0`). Este bug ya existía antes del rediseño, no era nuevo.

**Agrupado por marca + calidad de foto (2026-07-24, mismo día):** el usuario pidió agrupar por marca y subió la calidad de foto tras ver el primer rediseño.
- `DatosCatalogo.productos` (lista plana) se reemplazó por `grupos: GrupoCatalogo[]` (`{ marca, productos }[]`) — tanto el grid como la tabla iteran por grupo, cada uno con su propio encabezado de sección (banda `--secondary` con borde izquierdo verde + cantidad de items). Productos sin `fabricante` caen en el grupo `"Other Products"`, siempre al final (los demás, alfabético). El agrupado se arma en `CatalogoModal.generar` (`app/page.tsx`) con un `Map<marca, items[]>`; `scripts/test-catalogo.ts` tiene su propia función `agrupar()` que replica la misma lógica para el test.
- Como la marca ya se anuncia en el encabezado de sección, se quitó la columna "Brand" de la tabla y el subtítulo de marca por tarjeta del grid (quedaban redundantes) — `ProductoCatalogo` volvió a ser solo `{ nom, sku, precio, foto }`, sin `fabricante`.
- **Calidad de foto**: `compressCatalogPhoto` pasó de 160px/0.55 a **320px/0.72** + `imageSmoothingQuality: "high"` — las fotos se veían borrosas porque una tarjeta del grid mide ~2.3in de ancho, que a 150-200dpi de impresión son ~340-460px reales; 160px quedaba muy por debajo de eso. Archivo más pesado (~7MB para 24 fotos de prueba a tamaño completo sin comprimir, el escenario que exagera el test a propósito) pero manejable para catálogos reales ya comprimidos en el navegador.

### New Order — toma de pedido en el punto de venta (2026-07-28)
`app/clientes/[id]/nueva-orden/page.tsx` (mismo destino desde el perfil del cliente y desde el tab Orders). Rediseño aprobado por mockup (3 opciones de ubicación de las sugerencias; el usuario eligió la B, "cajón que se cierra solo").

**Velocidad** — la pantalla bajaba las 1.680 fotos del catálogo en cada apertura y dibujaba las 2.393 tarjetas de una vez:
- Usa el caché IndexedDB compartido (`lib/foto-cache.ts`): pinta las cacheadas al instante y solo pide las que faltan o cambiaron de `foto_v`.
- **Cola de fotos con prioridad**: `pendientesRef` (Map id→v) con un solo consumidor (`drenarFotos`, lotes de 10). `priorizarFotos(ids)` reordena la cola poniendo al frente lo que está en pantalla — un efecto sobre `visibles` la llama en cada cambio de filtro/página. Un solo consumidor evita el doble fetch y garantiza avance (cada vuelta borra de la cola lo que va a pedir).
- Grilla paginada de a 60 (`PAGE_SIZE`) con botón "Load more"; `page` se resetea al cambiar búsqueda/filtro/orden.
- Buscador con retardo de 150 ms (`searchInput` para el input, `search` para el filtrado): `flexibleSearch` recorre 2.393 productos y trababa la escritura.

**Sugerencias** (`sugerencias`, mezcla pedida por el usuario, máx. 8): `usual` = productos que ESTE cliente ya compra (facturas del último año resueltas a producto por SKU+almacén y si no por nombre — 99,8% de las líneas resuelven), ordenados por veces compradas; el "+" agrega su cantidad habitual (`qty/veces`). `clearance` = `productos.liquidacion`. `slow` = con stock en almacén con `lleva_stock` y sin ventas a NADIE en 90 días, ordenados por dinero parado. Cupos: 4 usual, 2 clearance, 2 slow, y lo que sobre se rellena con más usual. El orden se calcula SIN mirar `cantidades` (si no, la fila se reordena sola mientras se toma el pedido); lo ya agregado se filtra al dibujar. Se excluye lo que no se puede vender (`puedeVender`: disponible > 0 salvo almacenes sin stock).

**Ubicación (opción B):** la barra de una línea (`💡 N suggestions · 4 usual · 2 slow ⌄`) es la última fila del header sticky, justo encima de su fila de tarjetas, que vive al principio del contenido scrolleable (así se va con el scroll y no le quita alto fijo al catálogo). Se pliega SOLA la primera vez que se toca el buscador o entra el primer producto (`colapsarSugerencias` + ref `autoColapsado`, una sola vez). Agregar DESDE una sugerencia no la cierra. Reabrir desde la barra hace `scrollTo({top:0})` para que la fila quede a la vista.

**Foto a pantalla completa:** tocar cualquier miniatura (grilla o lista) abre la foto en overlay negro con nombre, el precio que le toca a ese cliente y el disponible, para enseñársela al cliente. Swipe ← → recorre los productos del resultado actual (`zoomIdx` es índice sobre `visibles`). `renderFoto` es una FUNCIÓN que devuelve JSX, no un componente declarado dentro del render: un componente nuevo por render remontaría todas las `<img>` base64.

**Vista de lista compacta:** tercer modo junto a ▥2/▦3 (`vista: '2'|'3'|'list'`, mismo localStorage `ph_columnas_orden` que antes guardaba solo el número — se parsean los valores viejos). Una fila por producto con miniatura, precio tocable (abre el `MoneyInput` de ajuste en el sitio) y stepper − qty +.

**"Lo compró antes":** cada tarjeta muestra `Last: 12u @ $4.50 · 3 wks ago` cuando ese cliente ya compró ese producto (`historialCliente`), para no cobrarle distinto que la vez pasada.

### New Order desde una nota (2026-11-02)
Después de aceptar la fecha de entrega, New Order pregunta **"How do you want to create it?"** → **Manually** (catálogo de siempre) o **From a note** (pegar la lista de pedido que el usuario lleva en su teléfono). La pregunta se salta si ya hay productos en la orden (draft retomado o cambio de fecha a mitad del pedido). Desde el catálogo también se puede sumar una nota con el botón 📋 junto a la fecha.

- **Parser**: `lib/nota-orden.ts` (`prepararCatalogo` + `parsearNota` + `buscarEnCatalogo`), sin dependencias de React. Una línea que es solo el nombre de un almacén (`PALM HILLS`, `Castillo:`) es un **header**: lo que sigue se busca primero ahí, y cae a todos los almacenes si ahí no hay nada convincente.
- **Código primero**: SKU tolerando guiones/espacios/ceros (`bt56` = `bt 56` = `BT-056`, `hapl18` = `HAPL0018`) o barcode. Si no, texto parcial con el motor fonético de `lib/search.ts` (`tokenWordScore`, exportada para esto) **más** una forma "plana" sin letras dobles, porque la fonética convierte `ll`→`i` y separaba `collagen` de `colagen`. Los números (tamaños, tonos) solo cuentan si son iguales exactos: `8` no matchea `800 ml`.
- **Cantidad**: marcas explícitas (`x6`, `6 pcs`, `qty 6`, `- 6`, `(6)`, `2 dz` = 24) o número suelto al principio/final. Con número suelto se prueban las tres lecturas (inicio / final / sin cantidad) y gana la que mejor explica el producto — así el `280` de `Nutrisse 280` queda como tono. Números pegados a unidad (`8 oz`, `500ml`) y empaques (`24/1`) nunca son cantidad.
- **Confianza** por línea: `codigo` / `alta` (verde) · `media` / `baja` (ámbar, "Check"/"Unsure"). **Ninguna línea queda vacía** (pedido explícito: "no quiero ni una casilla en vacío, solo modificables"): si nada pasa el umbral, `siempre: true` propone lo más parecido por palabras y, si tampoco, por trigramas de letras — score < 0.4, etiqueta ámbar **"Best guess"**. En una suposición, el número suelto de la línea se toma como cantidad (no se le regala a un "4 oz"). Los productos que el cliente ya compra desempatan a su favor (`favoritos` desde `historialCliente`).
- **Revisión** (`components/nota-orden.tsx`): todas las líneas EN EL ORDEN DE LA NOTA con su número de línea y el texto original al lado de lo que entendió la app; cada una permite cambiar el producto (buscador prellenado con la línea), ajustar la cantidad, marcar "It's correct" o quitarla. Filtro "Only to check". Avisos: excede el disponible, producto repetido en otra línea (se suman), producto fuera de su header. **Add to order** mete todo en `cantidades` respetando el orden de la nota, aplica precio de liquidación como `setQty`, y abre directo el Review Order de siempre.
- **Buscador en la revisión (2026-11-23)**: barra "Add a product" fija en el header de la revisión para sumar productos que no estaban en la nota. Crea una fila `agregada: true` (qty 1, etiqueta "＋ Added") al final, bajo el separador "Added by search", y lleva la vista a ella. Si el producto ya está en una fila activa no se duplica: el resultado dice "In list →" y solo lleva a esa fila. Las filas agregadas sobreviven a volver a la nota y releerla.
- **Familias (2026-11-23)**: `Nutrisse Tintes:` (línea que termina en `:`, o una línea sin números seguida de 2+ líneas cortas) es un encabezado `tipo: "grupo"`. Las líneas **cortas** que siguen (`esCorta`: con número y sin ninguna palabra de 3+ letras — `10 - 6`, `51U - 4`) se buscan como familia + tono. La familia es contexto, no requisito: se prueba completa y recortada por el final (`Nutrisse Tintes 51 u` → `Nutrisse 51 u`) y gana la mejor, porque "Nutrisse Ultra Cobertura 51u" no dice "tinte". Una línea con palabras bajo la familia se queda en ella solo si así puntúa claramente mejor (+0.02); si no, la familia termina. También la terminan un almacén u otra familia.
- **`(3 c/u)` (2026-11-23)**: `RE_CADA_UNO` (`c/u`, `c.u.`, `cada uno/una`, `de cada`, `each`) → una fila por CADA producto que contenga todas las palabras de la línea (`todosLosQueCoinciden`, coincidencia completa por palabra: "pecho" no trae "Pechito"), todas con esa cantidad, `cadaUno: true`. Si nada coincide completo, cae a lectura normal. Por eso las filas tienen **`id` único** distinto de `num` (varias filas comparten línea): la UI identifica por `id` y muestra `num`; las de una misma línea dicen "each 2 of 7".
- **Orden de las marcas de cantidad**: las de final de línea (`- 4`, `(4)`, `: 4`) van ANTES que las de unidad (`4u`, `4 pcs`): en `51U - 4` la cantidad es 4, no 51.
- El texto pegado se guarda en `localStorage` (`ph_nota_orden_<clienteId>`) hasta que la orden se envía.
- Test con el catálogo real (incluye familias y c/u): `npx tsx scripts/test-nota-orden.ts <productos.json>` (dump de `select id, nom, sku, barcode, fabricante, almacen from productos`).

### Back Orders (2026-11-23)
Órdenes retenidas porque falta mercancía. Pedido del usuario: mezcladas con las demás no distinguía cuál estaba en back order ni por qué (ej. Viva Pharmacy espera Bronquina en cajita).

- **Dato**: columna `ordenes.back_order` (jsonb, null = orden normal) con la lista de productos esperados `[{prodId, prodNom, sku, qty}]` — tipo y helpers en `lib/back-order.ts` (`esBackOrder`, `estadoEspera`). Va aparte de `lineas` a propósito: el producto que falta normalmente NO es una línea de la orden (sin stock no se pudo agregar), aunque también puede serlo. Migración: `migrations/2026-11-23_ordenes_back_order.sql`.
- **Tab**: tercer sub-tab **Back Orders (N)** en Orders (`vistaOrdenes: "backorders"`). Las retenidas salen SOLO ahí — `ordenesOrdenadas` las excluye. Cada tarjeta tiene el cuadro ámbar **Waiting for** con cada producto, su cantidad y un chip de stock en vivo (`✓ In stock` / `Only N in stock` / `Out of stock`); cuando llegó todo avisa "ready to release". Acciones: Estimate · Edit · **Release** (pone `back_order: null`, la orden vuelve a Orders lista para el pick; si el producto esperado no es línea de la orden, el confirm recuerda agregarlo con Edit — no se agrega solo). Sin botón PICK: hay que soltarla primero.
- **Crear**: en el Review Order de New Order hay un interruptor **⏳ Back order** + selector del producto esperado (obligatorio al menos uno). El "+" del tab Back Orders abre New Order con `?bo=1`, que trae el interruptor encendido.
- **Órdenes existentes**: menú del lápiz → **⏳ Back order** abre la misma modal (`boOrden`).
- **Selector** (`components/back-order-picker.tsx`, compartido): líneas de la orden como acceso rápido + buscador de TODO el catálogo (incluye lo que no tiene stock) con `buscarEnCatalogo` de `lib/nota-orden.ts`.
- `estadoEspera`: si el producto es línea de la orden, sus unidades ya cuentan dentro de `reservado`, así que basta con que `stock − reservado ≥ 0`; si no lo es, hace falta `stock − reservado ≥ qty`. Devuelve null en almacenes sin `lleva_stock`.
- **Agrupadas por producto (2026-11-23)**: el tab Back Orders ya no es una lista de órdenes sino **un grupo por producto esperado** — encabezado con foto (tap = pantalla completa), nombre, SKU, "N clients · M units" y el chip de stock calculado para el GRUPO (unidades libres + las ya reservadas por esas órdenes vs. el total que quieren); debajo, las órdenes que lo esperan, de la más vieja a la más nueva (`created_at`). Grupos que ya llegaron ("✓ It arrived") van arriba, luego los de más clientes. Una orden que espera dos productos sale en los dos grupos, con "Also waiting for". `estadoEspera` de `lib/back-order.ts` ya solo lo usa el selector.
- **Sin día de entrega (2026-11-23)**: un back order no sabe cuándo llega la mercancía, así que no se le pide fecha. En New Order el calendario tiene el botón **⏳ Back order — no date yet** (`sinFecha`), y entrando con `?bo=1` el calendario se salta entero. Como `ordenes.fecha` es NOT NULL, mientras tanto guarda la fecha de HOY como relleno — **no leer `fecha` de un back order como día de entrega**. El día real se elige en **Release** (modal con los próximos delivery days, `proximasFechasEntrega`), que pone `back_order: null` + `fecha`. La tarjeta muestra "since <created_at>" y "No delivery date yet"; el Calendario (`ordenesPorFecha`) excluye los back orders. Apagar el interruptor en Review Order de un back order sin fecha devuelve al calendario (el carrito se conserva). El draft guarda `sinFecha`.
- **Un back order por cliente + borrar (2026-12-26)**: `sumarABackOrderAbierto` (lib/back-order.ts) une lo nuevo al back order más viejo que el cliente tenga abierto y borra los demás; producto repetido = la cantidad MAYOR, no la suma. Lo usan el aviso del pick (`addBackOrder`) y New Order. Origen: devolver una factura a orden y completarla otra vez creaba un segundo back order idéntico. Marcar una orden existente como back order (`guardarBackOrder`) NO une. Cada tarjeta tiene **Delete** (borra la orden entera: desaparece de todos los grupos).
- **No hecho**: badge de back order en el perfil del cliente y en el Home (Briefing/Route siguen tratándola como orden abierta).

### Vendors + Reorder by Vendor + back order al completar el pick (2026-12-22)
Mockup aprobado: opción A ("todo gira alrededor del vendor"). Migración: `migrations/2026-12-22_vendors.sql`.

- **Tablas**: `vendors` (`nombre`, `contacto`, `telefono`, `email`, `notas`) y `producto_vendors` (PK `producto_id`+`vendor_id`, `principal` bool, `ultimo_costo`, `ultima_compra`): un producto puede tener VARIOS vendors y uno es el principal. `compras.vendor_id` nuevo; `compras.proveedor` (texto) se conserva para mostrar. RLS como `compras` (todas PERMISSIVE, escritura bloqueada a visitante). `producto_vendors` no tiene columna `id`: `selectAll` recibe la columna de desempate (`"vendor_id"`).
- **Sembrado**: los 5 proveedores que ya existían en `compras.proveedor` se crearon como vendors y sus productos se ligaron desde las líneas de compra (principal = la compra más reciente).
- **Purchases**: sub-tabs Purchases / Vendors (`VendorsPanel`). En New Purchase el vendor se elige de la lista (o "＋ New vendor…", que lo crea al guardar). `addCompra` hace upsert en `producto_vendors` de cada línea con su costo y fecha; si el producto no tenía principal, este vendor pasa a serlo. Así la asignación se llena sola con el uso.
- **Ficha del vendor** (`VendorDetalleModal`): datos de contacto, sus productos (★ Main / Backup, ✕ para quitar), "+ Products" (picker tipo Brands con filtro "No vendor yet") y "Build order" (abre `ReorderModal` con `vendorInicial`).
- **Edit de producto**: sección "Vendors" (`ProductoVendorsField`), instantánea como Categories. Mutaciones `setProductoVendor` (el primero queda principal; si se quita el principal hereda el siguiente) y `setVendorPrincipal`.
- **Reorder by Vendor** (`ReorderModal` + `calcReorderVendors`; tile en Reports, widget del Home y Briefing abren el mismo): demanda = vendido (facturas, por sku|almacén con fallback por nombre) + faltantes del período (1M/2M/3M/6M/1Y); promedio mensual × meses a cubrir (2 sem/1/2/3 meses), con piso en `min` del producto, − disponible (`stock − reservado`). Productos sin movimiento en el período no se reponen. Lista de vendors con $ (a último costo del vendor, si no `productos.costo`) → orden del vendor con cantidades editables, "⇄ Move to" otro de sus vendors (solo para esa orden) y "Share order" (texto, igual que antes; NO crea Compra). El grupo "No vendor assigned" permite asignar vendor por fila (se guarda).
- **Faltantes parciales**: desde esta fecha `completePick` registra en `faltantes` también las entregas parciales, con `qty` = lo que FALTÓ (antes solo líneas con qtyEnviada 0 y qty = lo pedido).
- **Back order al completar el pick** (`BackOrderPromptModal`): si alguna línea salió incompleta, tras facturar aparece la hoja "N items couldn't ship" con checkbox y cantidad por producto (todos marcados). "Create back order" crea una orden NUEVA para el mismo cliente con esas líneas (reserva inventario como cualquier orden) y `back_order` = las mismas, con `fecha` = hoy como relleno (sin día de entrega, se elige en Release).

### Hoja de conteo físico (2026-07-29)
`ConteoModal` en Inventory Tools (🛠️ → **📋 Count**) genera un PDF para imprimir, llenar a mano caminando el almacén y después pasar los números a la app. Layout aprobado por mockup (opción A: agrupada por ubicación). **La pantalla de captura del conteo NO está hecha a propósito** — el usuario la difirió ("no la hagas aún") porque todavía no sabe las unidades por caja de la mayoría de sus productos; la hoja impresa es justamente lo que le sirve para averiguarlas. No arrancarla sin que la pida.

- **Solo almacenes con `lleva_stock`**: uno de consignación no tiene nada que contar. Si ninguno lleva stock, la modal lo dice en vez de generar una hoja vacía.
- **Opciones**: almacén · alcance (With stock / Everything / Low stock) · agrupar por 📍 Location / 🏭 Brand / A–Z · filtro por ubicación · switch "Show system stock".
- **Conteo a ciegas por defecto** (`conSistema` en false): NO se imprime el stock del sistema — si el papel dice 65, la cabeza cuenta hasta 65 y para. El switch lo enciende para verificaciones rápidas.
- **Las dos columnas que se llenan a mano y hoy están vacías en la base**: `U/box` se imprime cuando el producto tiene `cajas`, y se deja como casilla en blanco cuando no (solo 13 de 157 productos la tienen). Lo mismo `ubicacion`: la columna va SIEMPRE, con el valor impreso o en blanco para escribirlo. Por eso "Group by 📍 Location" se deshabilita solo mientras no exista ninguna ubicación cargada y el default cae a Brand.
- **Render**: `lib/pdf/conteo-pdf.tsx` + ruta POST `/api/reportes/conteo/pdf` (mismo patrón que el catálogo: el cliente manda los productos ya filtrados y agrupados, que ya tiene en el DataContext, en vez de que la ruta vuelva a consultarlos). Documento que fluye solo entre páginas, con header/footer `fixed`, numeración `Page X of Y` y líneas de firma. Filas de 22pt uniformes. Test: `npx tsx scripts/test-conteo.ts` (genera las dos variantes con datos reales y verifica que la columna Sys aparezca solo con el switch encendido). Los PDF que escriben los scripts de prueba están gitignoreados (`scripts/*.pdf`).

### Reports — hub central (2026-08-01)
Tab `rep` (componente `Reportes` en page.tsx), reemplaza a P&L en el bottom nav. Nació de un problema real: había **11 reportes repartidos en 7 puntos de entrada** y nadie los encontraba. Hub aprobado por mockup (opción A de 3): grid de 3 columnas por secciones **Sales / Money / Inventory**, mismo lenguaje visual que `SettingsModal` e `InventoryToolsModal`.

- **Los reportes existentes se ENLAZAN, no se reescriben** — y conservan su punto de entrada original (Top Products sigue en Inventory Tools, Missing Stock en Orders, Commissions en More, etc.). Los cuadros abren: una sub-pantalla (`sub`, con botón ‹ Reports), una modal ya existente (`TaxPackageModal`, `VendedoresModal`, `FaltantesModal`, `ReorderModal`, `ConteoModal`, `CatalogoModal`, `TopProductosModal`, `TopClientesModal`), o navegan a una ruta (Aging Report).
- **`TopProductosModal` se extrajo** de dentro de `Inventario` a componente top-level para compartirlo con el hub; `TopClientesModal` envuelve el `TopClientesLista` que ya era compartido. `PLReport` ganó la prop `vistaInicial` para que Income Statement y Cash Flow sean dos cuadros distintos del mismo reporte.

**Sales Analysis** (`SalesAnalysis`, la pieza nueva — opción B del mockup): responde "ventas por mes / SKU / cliente / vendedor / marca / almacén" con UN solo motor en vez de 6 reportes.
- **Gráfica de 12 meses** arriba (independiente del periodo elegido); tocar una barra salta a ese mes completo.
- **6 agrupadores** (`DIMENSIONES`). Las dimensiones de nivel **factura** (month/client/salesperson) suman `facturas.total` — el número exacto del documento; las de nivel **línea** (product/brand/warehouse) abren `lineas`, única forma de saber a qué producto pertenece cada dólar. Como no hay impuestos, el total de la factura ES la suma de sus líneas, así que ambos caminos reconcilian.
- **Delta vs periodo anterior** por fila: `rangoAnterior()` toma el rango inmediatamente previo del MISMO largo, así funciona con cualquier periodo (mes, trimestre, rango a mano), no solo con presets.
- **Drill-down**: tap en una fila abre su desglose por la dimensión secundaria natural (un cliente → sus productos; un producto → sus clientes; un mes → sus clientes).

**5 reportes nuevos**: `DormantClients` (compraban seguido y pararon, ordenados por lo que gastaban al mes; acciones WhatsApp + agendar visita que crea evento de calendario), `BuyingFrequency` (cada cuántos días compra cada cliente y quién va tarde — solo con 3+ órdenes, con menos el promedio no dice nada), `BestDay` (día de la semana; usa `T12:00:00` al parsear la fecha para que el timezone no corra el día), `WhoBuys` (se elige un producto y salen sus compradores), `SalesVsCollected` (facturado vs cobrado por vendedor o cliente — el % puede pasar de 100 porque cobrado incluye pagos de facturas más viejas, está anotado en pantalla).

**Helpers compartidos nuevos**: `bajarExcel()` (export multi-hoja, `import("xlsx")` dinámico), `BotonExcel`, `SelectorPeriodo` (mismos presets del P&L + rango a mano plegable), `Delta`, `fmtK`/`fmt0`, `indexarProductos`/`resolverProducto`, `calcHistorialClientes`.

**`prodId` en `LineaFactura` (2026-08-01)**: las líneas nuevas (New Invoice y `completePick`) ya lo guardan; `resolverProducto` lo intenta primero y cae a sku+almacén y luego a nombre. **No es retroactivo** — las históricas siguen resolviéndose como siempre, pero agrupar por marca/categoría deja de ser frágil hacia adelante. **Deuda conocida**: el margen por producto/cliente usaría `productos.costo` de HOY, no el costo histórico de cada venta (mismo trade-off que ya acepta el P&L); se arreglaría guardando también el costo en la línea desde ahora.

**Rendimiento**: todo se calcula client-side con las facturas ya en memoria (`useData()`). Con ~840 facturas/año × ~8 líneas (~7k líneas) sobra. A 3-4 años (~30k) habrá que mover la agregación a una función SQL en Supabase — es la ruta de escape prevista, no hace falta todavía.

### Pronóstico de ventas en la meta (2026-08-01)
El hero verde de Sales goal (`goalWidget` en el Dashboard) muestra **Pace** (ventas del mes ÷ días transcurridos) y **Forecast** (ritmo × días del mes) más un chip de veredicto: `✓ $X over goal · on pace` / `⚠ $X short · need $Y/day` / `◷ Early estimate · day N of M`. **Días naturales, no hábiles** — criterio elegido explícitamente por el usuario sobre las otras dos opciones que se le mostraron. Los primeros 3 días del mes se muestra "Early estimate" en gris en vez de un veredicto: con 1-2 días de datos una sola factura grande proyecta el mes entero (el 1 de agosto: $2,681 vendidos = $83,111 proyectados). El bloque solo se renderiza si hay meta fijada para el mes. `fmt0()` (montos redondeados sin centavos) existe para estas cifras estimadas: "$1,367 /day" en vez de "$1,366.67 /day".

### Recibo de pago (2026-08-04)
El pago ya se registraba dentro de `facturas.pagos`; esto agrega el **documento** que el cliente se lleva. Diseño elegido por mockup entre 3 (formal / confirmación grande para WhatsApp / **recibo + estado de cuenta** — ganó la C).

- **Emisión desde la factura**: cada fila del Payment History tiene un botón dorado `Receipt`, y al guardar un pago sale un aviso "Payment recorded → Send receipt" (es cuando el cliente está enfrente). El primer tap CREA el recibo; los siguientes lo abren. La referencia se guarda como `recibo_id` **dentro del pago** (no por índice): borrar otro pago no reapunta el recibo. Un `visitante` puede reimprimir uno ya emitido pero no emitirlo.
- **Snapshot, no cálculo en vivo**: el recibo guarda `pendientes`/`total_pendiente` al momento de emitirlo, y la antigüedad de cada factura se mide contra la **fecha del recibo**. Reimprimir uno viejo devuelve el mismo papel que se entregó ese día, aunque el cliente haya pagado más desde entonces — un documento entregado no puede cambiar. La ruta del PDF no recalcula nada.
- **Multi-factura (fase 2, no construida)**: `lineas` es un array desde el día uno aunque la UI escriba una sola entrada hoy. El cobro a nivel de CLIENTE que se reparte solo entre las facturas abiertas es solo pantalla nueva — no hay que volver a tocar el esquema ni el renderer.
- **Estado de cuenta en cero**: si no quedan facturas abiertas el bloque NO se omite — dice "No outstanding balance — account paid in full", que es la mejor noticia que puede llevarse el cliente.
- **Render**: `lib/pdf/recibo-pdf.tsx` + ruta GET `/api/recibos/[id]/pdf` (mismo patrón que factura/estimate: se genera en el servidor y se abre el share sheet, con el fallback a `window.open` si iOS revoca el user activation). Vive aparte de `documento-pdf.tsx` a propósito: allá las líneas son PRODUCTOS, aquí son FACTURAS que el pago cubre. Pantalla en `/recibos/[id]`. Lista en el sub-tab **Receipts** de Facturas (buscar/reimprimir/anular; no se crean desde ahí). Test: `npx tsx scripts/test-recibo.ts`.
- **Borrar un recibo NO toca el pago**: el dinero sigue registrado en su factura, lo que se anula es el comprobante (y se suelta el `recibo_id` para poder re-emitirlo).
- Hereda de Document Templates el mensaje al cliente (`empresa.mensaje_recibo`) y las opciones de layout (logo pos, escala, color de acento, firma) — **es el 4to documento que usa esos presets**, además de factura/estimate/quotation.

### Aging Report (2026-07-20)
Botón junto al buscador de Invoices → `/reportes/facturas-pendientes`: lista facturas Pending/Partially Paid ordenadas por antigüedad (+30 días resaltadas en rojo), con toggle "By age" (plano) / "By client" (agrupado, clientes con la factura pendiente más vieja primero). PDF vía `/api/reportes/facturas-pendientes/pdf?groupBy=flat|client` (mismo patrón @react-pdf; al ser tabla que fluye no necesita la paginación manual de facturas/estimates). Test: `npx tsx scripts/test-reporte-cartera.ts`.

**Facturas en $0 (2026-11-23):** una factura con total $0.00 (producto a precio cero: muestra, reposición sin cargo) nacía `Pending` y se quedaba así para siempre — nadie le registra un pago — saliendo en $0.00 en el Aging Report. Ahora `addFactura` la crea directamente `Paid` si `total < 0.005`, y el reporte (pantalla + PDF) descarta cualquier fila sin saldo aunque su `estado` diga otra cosa. Las 4 que existían (#1137, #1143, #1183, #1251) se pasaron a `Paid` por SQL.

### P&L Report (2026-07-21, separado en dos reportes 2026-07-22)
Tab "P&L" (componente `PLReport` en page.tsx). Selector de periodo (presets This Month/Last Month/This Quarter/This Year + rango custom `desde`/`hasta`). El usuario pidió explícitamente separar el reporte mezclado original en dos vistas puras (toggle `vista: "income" | "cash"`) porque las compras de inventario no se veían reflejadas en ningún lado — no sabe de contabilidad y pidió que se optimizara esa parte como lo haría un experto:

**Income Statement (accrual — pestaña "Income Statement")**: el P&L de verdad, principio de devengado/matching.
- **Revenue = Invoiced**: total facturado en el periodo (`facturas[].total` por `fecha`), cobrado o no.
- **COGS**: líneas de las facturas facturadas en el periodo × **costo actual** de `productos.costo` (no hay snapshot histórico por venta — mismo trade-off aceptado en `compras`). Resuelve el producto por SKU+almacén o nombre (las líneas de factura no guardan `prodId`).
- **Gastos**: cuentan por **fecha de incurrido** (`gastos[].fecha`), pagados o no — así funciona un P&L real. Distinto a propósito del Cash Flow de abajo.
- **Sales commissions** (2026-07-23): suma, por cada `vendedor` con `base_comision` en `venta`/`ambas`, de la venta facturada en el periodo de sus clientes (por nombre, vía `clientes.vendedor_id`) × `comision_venta_pct`. Se resta del Net Income con el mismo criterio que "Expenses incurred" — es una comisión ya devengada este periodo, se le haya pagado o no al vendedor todavía.
- **Net Income** = Gross Profit (Invoiced − COGS) − Expenses incurred − Sales commissions.

**Cash Flow (pestaña "Cash Flow")**: solo lo que realmente entró y salió de caja.
- **Cash In** = Cash Collected: suma de `pagos[].monto` con fecha de pago en el periodo.
- **Cash Out** = **Inventory Purchases** (`compras` filtradas por `fecha` en el periodo — esto es lo que faltaba: comprar mercancía es salida de caja real aunque el inventario no se haya vendido y por ende no sea gasto todavía en el Income Statement) + **Expenses Paid** (`gastos` con `pagado = true` y `fecha_pago` en el periodo).
- **Net Cash Flow** = Cash Collected − Total Cash Out.
- **Outstanding Receivables**: total pendiente de cobro HOY (no acotado al periodo, mismo cálculo que el Aging Report) — se muestra solo aquí, como contexto de caja futura; en el Income Statement sería redundante porque Revenue ya lo cuenta como facturado.
- **Commissions owed (on collections)** (2026-07-23): mismo cálculo que arriba pero sobre `comision_cobro_pct` × cobros del periodo, para vendedores con `base_comision` en `cobros`/`ambas`. Se muestra solo como referencia — a propósito NO se resta del Net Cash Flow, porque la app no sabe si esa comisión ya se le pagó de verdad al vendedor. El pago real se registra como un `Gasto` normal (categoría comisión) cuando ocurre, y ese sí cuenta como salida de caja vía el mecanismo existente de Expenses Paid.

La gestión de Gastos (alta/edición, filtro All/Pending/Paid, comprobante de pago) es compartida por ambas vistas — no depende del toggle.

### Home con widgets + widget editor (2026-07-27)
El Dashboard es un **registry de widgets** con orden y visibilidad configurables por dispositivo (`localStorage` `ph_widgets_v1`, `WIDGET_ORDER_DEFAULT` en page.tsx — un id nuevo agregado ahí aparece automáticamente al final para configs guardadas viejas). Botón "⊞ Edit widgets" arriba del Home: en modo edición cada widget muestra barra con título + flechas ↑↓ (mover) + Hide; los ocultos se listan abajo con "+ Show". Sin drag & drop a propósito (flechas son más confiables en móvil). Widgets: `briefing`, `goal` (meta de ventas), `stats` (métricas), `todos`, `collections`, `route`, `topprod`, `topcli`, `reorder`, `activity`, `remitos`.

### Features de "negocio completo" (2026-07-27 — 6 piezas aprobadas por mockup)
1. **Daily Briefing** (`BriefingCard`): lo accionable de HOY — entregas (eventos delivery), facturas vencidas 30+ (con total y la más vieja), stock bajo (→ abre Reorder), visitas; mini-stats Sales today / Outstanding. Cada fila navega a resolver.
2. **Collections** (`CollectionsCard`): saldos por cliente ordenados por antigüedad (rojo 30+). "💬 Remind" abre WhatsApp (`wa.me`) con resumen del saldo y números de factura (usa `clientes.tel`, prefija 1 a números de 10 dígitos). "🤝 Promise" pide fecha y crea evento `collect_money` con nota `Promise: ...` — la promesa se muestra en la fila y cae al calendario. Link al Aging Report.
3. **Payroll** (`NominaModal`): ver tablas `empleados`/`pagos_nomina` arriba.
4. **Smart Reorder** — REEMPLAZADO el 2026-12-22 por "Reorder by Vendor" (ver sección Vendors). Lo que sigue es histórico. (`ReorderModal` + `ReorderCard` + `calcReorder`): sugerencia = productos de almacenes `lleva_stock` con `stock <= min` (default min 5, como low stock) o demanda 30d > stock; demanda = ventas 30d (por sku|almacen, fallback nombre) + faltantes 30d (por prod_id); cantidad sugerida = `max(min×2, ceil(demanda)) − stock`. Checkboxes (preseleccionados los bajo mínimo) → "Share order" comparte la lista como TEXTO (share sheet, fallback clipboard) para mandarla al proveedor — NO crea una Compra (la compra se registra en Purchases cuando llega la mercancía, que es cuando toca stock/costo).
5. **Tax Package** (`TaxPackageModal`, botón dorado en el tab P&L): resumen trimestral/anual (Q1–Q4/Year, año actual o anterior) con los mismos criterios del P&L (Income Statement accrual + Cash Flow), Payroll como línea separada de los demás gastos. "Export Excel" genera 3 hojas (Income Statement, Cash Flow, detalle de gastos) vía `import("xlsx")` dinámico.
6. **Today's Route** (`RutaHoyCard`): eventos de HOY no-delivery como paradas — cliente, dirección (link a Google Maps), acciones derivadas de datos reales (Collect $saldo si tiene `collect_money`, Deliver #orden por órdenes abiertas del cliente, Take order, Visit) y check-in (botón ✓) que persiste en `eventos_calendario.completado` (columna nueva 2026-07-27). El orden óptimo de paradas (Google Maps) sigue pendiente de la API key del usuario.

### Top Clients (score honesto)
`calcTopClientes` en page.tsx: score = 60% volumen + 40% pago (pago = %pagado × speedFactor30: COD≤2d=1.0, 3-30d 0.9→0.7, >30d cae a 0.4→0.1). Se muestra en Home, modal en Clientes; `calcTopProductos` alimenta Home + modal en Inventario (1m/3m) + top 25% en perfil de cliente.

**Filtro por almacén en el modal "Top Products" de Inventario (2026-07-24):** `calcTopProductos(facturas, desde, limite, almacen?)` ganó un 4to parámetro opcional que filtra las líneas de factura por `l.almacen` antes de sumar (sin filtro o `"todos"` = combinado, el comportamiento de siempre). El modal agrega una fila de pills "All" + un botón por cada almacén activo (mismo patrón que el filtro de almacén en Categories/Brands), estado `topAlmacenFiltro`. Solo aplicado a este modal — el widget "Top Products" de Home sigue combinado (no tiene selector de periodo tampoco, es solo un vistazo rápido).

### Cargas paginadas
Toda carga con `.range()` DEBE ordenar con `.order(col).order("id")` — miles de productos comparten `created_at` y sin desempate PostgREST duplica/salta filas.

---

## Variables de Entorno

```
NEXT_PUBLIC_SUPABASE_URL=https://fpzurpkszplgqarpozmt.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJhbGc...
```

---

## Configuración Notable

```js
// next.config.mjs
{
  typescript: { ignoreBuildErrors: true },  // Build no falla por errores de tipos
  images: { unoptimized: true }             // Sin optimización de imágenes en Vercel
}
```

---

## Deuda Técnica Conocida

- `app/page.tsx` es un componente monolítico de ~13700 líneas (todos los tabs en uno)
- Sin framework de tests (solo `scripts/test-*.ts` para los PDFs, correr con tsx)
- Error handling básico con `alert()` (sin error boundaries)
- Casi todas las queries son client-side directas a Supabase (solo los PDFs tienen ruta API)
- TypeScript con `ignoreBuildErrors: true`
- `ordenes/[id]/estimado` y `remitos/[id]` no tienen ningún check de `readOnly`/rol — a diferencia de facturas/cotizaciones/clientes, cualquier usuario autenticado (incluido visitante) ve los botones de acción ahí. Gap preexistente, no tocado en el fix de RLS de 2026-07-24 (era sobre otra cosa — ver abajo).
- Pendiente: envío de remitos por Gmail con PDF adjunto (esperando App Password de admin@palmhillsco.net)

### Seguridad: rol en `app_metadata` + RLS sin bypass (fix 2026-07-24, con una regresión corregida el mismo día)
Dos bugs de seguridad reales encontrados en una auditoría (no teóricos — afectaban la app de un solo tenant, no solo el multi-tenant futuro):

1. **El rol vivía en `user_metadata`**, que el usuario puede reescribir él mismo desde el navegador (`supabase.auth.updateUser({ data: {...} })`) — un `visitante` podía auto-asignarse `role: "admin"` sin pasar por `/api/admin/users`. Fix: el rol se movió a **`app_metadata`** (solo escribible con la service role key, nunca desde el cliente) en `app/api/admin/users/route.ts` (`createUser`/`updateUserById` con `app_metadata` en vez de `user_metadata`) y en los ~7 lugares que leen `data.user?.user_metadata?.role` en el cliente (ahora `app_metadata`). Migración SQL en `auth.users`: `UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || jsonb_build_object('role', ...) WHERE raw_app_meta_data->>'role' IS NULL` (copia el rol viejo de `user_metadata`, default `admin` si no había nada).
2. **Políticas RLS de bloqueo a `visitante` que en la práctica nunca bloqueaban nada.** 6 tablas (`clientes`, `facturas`, `ordenes`, `productos`, `mejoras`, `actividad`) tenían, para INSERT/UPDATE/DELETE, una policy `..._block_visitante_...` de tipo **RESTRICTIVE** conviviendo con dos policies PERMISSIVE sin condición (`with_check: true`). Un `visitante` podía escribir en esas tablas directo contra Supabase (saltándose los botones que la UI le esconde) porque, aunque la restrictiva estaba ahí, nunca se había verificado que realmente aplicara.

**⚠️ Regresión introducida al arreglar el punto 2, corregida el mismo día:** el fix original dropeó las 2 policies PERMISSIVE "sobrantes" de cada tabla/comando, dejando SOLO la policy RESTRICTIVE de bloqueo — razonamiento equivocado de que esas dos policies permisivas eran duplicados inútiles que "anulaban por OR" a la restrictiva. **Eso es incorrecto**: en Postgres, políticas RESTRICTIVE no funcionan solas — el chequeo final es `(OR de todas las PERMISSIVE) AND (AND de todas las RESTRICTIVE)`. Sin NINGUNA policy PERMISSIVE para ese comando, el OR da `false` sin importar qué diga la restrictiva, y **Postgres deniega todo, incluido al admin**. Resultado: nadie (ni siquiera admin) podía crear una orden, cliente, factura, producto o mejora — se manifestó como "Error creating the order" en `nueva-orden`. Fix definitivo: se recrearon las policies PERMISSIVE base (`{tabla}_insert_authenticated`/`_update_authenticated`/`_delete_authenticated`, `USING/WITH CHECK (true)` para `authenticated`) en las 6 tablas, dejando la RESTRICTIVE de `block_visitante` (ya migrada a `app_metadata`) como el filtro que de verdad bloquea a visitante encima de esa base. Verificado con `SET LOCAL role authenticated; SET LOCAL request.jwt.claims = '...'` simulando ambos roles antes de dar el fix por bueno.

**Al crear/tocar una tabla con rol restringido:** SIEMPRE debe existir, para cada comando (INSERT/UPDATE/DELETE), **al menos una policy PERMISSIVE** que otorgue el acceso base — la policy RESTRICTIVE de `block_visitante` sola no alcanza, por más correcta que parezca su condición. Antes de dropear cualquier policy "duplicada", confirmar con `select policyname, permissive, cmd from pg_policies where tablename = '...'` si es PERMISSIVE o RESTRICTIVE — el comportamiento al combinarlas es completamente distinto.

**Segunda tanda del mismo hueco (2026-07-27):** el fix del 2026-07-24 solo migró las 6 tablas con policies RESTRICTIVE — quedaron **6 tablas más** (`almacenes`, `categorias`, `compras`, `empresa`, `gastos`, `vendedores` — las que bloquean visitante con la condición DENTRO de su única policy PERMISSIVE) cuyas policies seguían chequeando `user_metadata` (auto-editable por el usuario). Se corrigieron con `alter policy ... using/with check` cambiando a `app_metadata`. Verificado: `select count(*) from pg_policies where qual like '%user_metadata%' or with_check like '%user_metadata%'` = 0. Al auditar policies de rol, buscar SIEMPRE por `user_metadata` en TODO pg_policies, no solo en las tablas del incidente original.

---

## Deploy

- **Plataforma**: Vercel
- **URL producción**: https://v0-palm-hills.vercel.app
- **Backend**: Supabase Cloud
- **Analytics**: Vercel Analytics (solo producción)
