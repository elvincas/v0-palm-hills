"use client";

import { ajustarStock, alVolverALaApp, aplicarStock, leerStock } from "@/lib/inventario";
import { useState, useEffect, useMemo, createContext, useContext, useRef, type ReactNode, type ComponentType } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { createClient } from "@/lib/supabase/client";
import { flexibleSearch, normTag } from "@/lib/search";
import "react-easy-crop/react-easy-crop.css";
import JSZip from "jszip";
import type { CropperProps } from "react-easy-crop";
import { BottomNav, NAV_TABS, ALL_TAB_IDS, NAV_ICONS } from "@/components/bottom-nav";
import { proximaFechaEntrega } from "@/lib/delivery";
import { MoneyInput } from "@/components/ui/money-input";
import { QtyInput } from "@/components/ui/qty-input";
import { type Almacen, almacenInfo, almacenPrincipal } from "@/lib/almacenes";
import { idbOpen, idbGetAll, idbPut, type FotoCache } from "@/lib/foto-cache";
import { type Empresa, EMPRESA_DEFAULT } from "@/lib/empresa";
import { Switch } from "@/components/ui/switch";
import { useTheme, type Theme } from "@/hooks/use-theme";
import { useLang } from "@/lib/i18n";
import { BackOrderPicker } from "@/components/back-order-picker";
import { type BackOrderItem, esBackOrder, sumarABackOrderAbierto } from "@/lib/back-order";

const Cropper = dynamic(() => import("react-easy-crop"), { ssr: false }) as ComponentType<
  Partial<CropperProps>
>;

// ------------------------------
// Types
// ------------------------------
interface TelefonoContacto {
  rol: string;
  nombre?: string;
  establecimiento?: string;
  num: string;
}

// Formatea un numero mientras se escribe: (xxx) xxx-xxxx (formato US).
// Ignora cualquier caracter que no sea digito y trunca a 10 digitos.
const formatPhone = (value: string) => {
  const d = value.replace(/\D/g, "").slice(0, 10);
  if (d.length <= 3) return d.length ? `(${d}` : "";
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
};

interface NotaVisita {
  id: string;
  fecha: string;
  texto: string;
  ts: string;
}

interface Todo {
  id: string;
  cliente_id?: string;
  cliente_nom?: string;
  texto: string;
  completado: boolean;
  completado_at?: string;
  created_at: string;
}

interface Cliente {
  id: string;
  nom: string;
  codigo_cliente?: string;
  tel?: string;
  email?: string;
  dir?: string;
  ciudad?: string;
  estado_dir?: string;
  contacto?: string;
  estado: string;
  abierto_sabados?: boolean;
  foto_local?: string;
  foto_local_v?: number;
  telefonos?: TelefonoContacto[];
  fax?: string;
  notas_visita?: NotaVisita[];
  lista_precio_id?: string | null;
  vendedor_id?: string | null;
}

// Vendedor: comision configurable por venta facturada y/o por cobro real
// (pedido explicito del usuario, ambos porcentajes son independientes). El
// prefijo de 2 digitos es el mismo que ya usaba codigo_cliente (antes fijo
// en "01" para todos) — ahora cada vendedor tiene el suyo y los clientes
// nuevos se numeran por separado dentro del prefijo de su vendedor.
interface Vendedor {
  id: string;
  nombre: string;
  prefijo: string;
  comision_venta_pct: number;
  comision_cobro_pct: number;
  base_comision: "venta" | "cobros" | "ambas";
  activo: boolean;
}

// Lista de precios por cliente: precios especiales por producto (prodId -> precio).
// Un cliente tiene a lo sumo UNA lista; los productos fuera de la lista usan el
// precio base del inventario.
interface ListaPrecio {
  id: string;
  nombre: string;
  precios: Record<string, number>;
}

// Categoria (ej. "Tipo de Negocio") + sus valores posibles (ej. "Farmacias",
// "Supermercados"...). Un producto guarda a cuales valores pertenece por
// categoria en `Producto.categorias`.
interface Categoria {
  id: string;
  nombre: string;
  valores: string[];
  created_at?: string;
}

interface Producto {
  id: string;
  nom: string;
  sku?: string;
  barcode?: string;
  fabricante?: string;
  etiquetas: string[];
  precio: number;
  costo: number;
  cajas: number;
  stock: number;
  min: number;
  reservado?: number;
  icon?: string;
  foto?: string | null;
  foto_v?: number;
  almacen?: string;
  categorias?: Record<string, string[]>;
  // Liquidacion: el producto se empuja en las sugerencias de New Order y, si
  // tiene precio_liquidacion, ese precio se aplica solo al agregarlo a la orden.
  liquidacion?: boolean;
  precio_liquidacion?: number | null;
  // Ubicacion fisica dentro del almacen (texto libre: "A-01", "Estante 3").
  // Ordena y agrupa la hoja de conteo para contar caminando los estantes.
  ubicacion?: string | null;
}

interface LineaFactura {
  // 2026-08-01: las lineas nuevas guardan el id del producto. Las historicas
  // no lo tienen y se siguen resolviendo por sku+almacen o nombre (ver
  // resolverProducto) — no es retroactivo, solo deja de ser fragil de aqui en
  // adelante para los reportes que agrupan por marca/categoria.
  prodId?: string;
  prodNom: string;
  sku?: string;
  barcode?: string;
  qty: number;
  precio: number;
  precioOriginal?: number;
  // Precio de catalogo puro (sin lista de precios ni ajuste manual), guardado
  // solo para poder mostrar el descuento de lista como opcional en la factura.
  precioCatalogo?: number;
  almacen?: string;
}

interface Factura {
  id: string;
  num: number;
  cli: string;
  fecha: string;
  estado: string;
  total: number;
  lineas?: LineaFactura[];
  pagos?: { monto: number; fecha: string; nota?: string }[];
  // Orden que genero esta factura (via completePick). Permite "revertir" la
  // factura reabriendo esa orden para ajustarla y volver a facturar.
  orden_id?: string | null;
}

interface LineaNC {
  prodNom: string;
  sku?: string;
  qty: number;
  precio: number;
}

interface NotaCredito {
  id: string;
  num: number;
  cli: string;
  fecha: string;
  monto: number;
  motivo: string;
  tipo?: "amount" | "product";
  lineas?: LineaNC[];
  // Una NC aplicada ya se uso (contra una factura) y deja de restar del balance
  aplicada?: boolean;
  aplicada_en?: string; // descripcion libre: a que factura se aplico
  aplicada_fecha?: string;
  // Factura contra la que se aplico. La NC deja un pago "Credit" dentro de esa
  // factura, asi que borrarla tiene que ir a limpiarlo.
  aplicada_factura_id?: string | null;
}

// Recibo de pago (2026-08-04). Se emite desde la factura (app/facturas/[id]),
// no desde aqui: el DataContext solo lo lista. `lineas` es un array desde el
// dia uno para el recibo multi-factura, aunque hoy lleve una sola entrada.
interface Recibo {
  id: string;
  num: number;
  cli: string;
  fecha: string;
  monto: number;
  metodo?: string | null;
  nota?: string | null;
  lineas?: { factura_id?: string; factura_num: number; fecha: string; balance_antes: number; aplicado: number }[];
  pendientes?: { num: number; fecha: string; saldo: number }[];
  total_pendiente?: number;
}

interface Remito {
  id: string;
  num: number;
  orden_id: string;
  orden_num: number;
  cli: string;
  fecha: string;
  lineas?: LineaOrden[];
  enviado: boolean;
  fecha_envio?: string;
  total?: number;
}

interface LineaOrden {
  prodId: string;
  prodNom: string;
  barcode: string;
  sku: string;
  precio: number;
  precioFinal?: number;
  precioCatalogo?: number;
  qty: number;
  qtyEnviada?: number;
  picked?: boolean;
  almacen?: string;
}

interface Orden {
  id: string;
  num: number;
  cli: string;
  fecha: string;
  estado: string;
  total: number;
  lineas?: LineaOrden[];
  // Back order: productos que se estan esperando para sacar la orden (null =
  // orden normal). Ver lib/back-order.ts.
  back_order?: BackOrderItem[] | null;
  created_at?: string;
}

interface Mejora {
  id: string;
  titulo: string;
  descripcion: string;
  costo: number;
  prioridad: string;
  estado: string;
  created_at?: string;
}

interface LogEntry {
  msg: string;
  ts: string;
}

// Categorias fijas de gastos operativos para un negocio B2B tipo almacen.
// "Other" siempre disponible para lo que no encaje.
const CATEGORIAS_GASTO = [
  "Payroll",
  "Rent",
  "Phone",
  "Electricity",
  "Water",
  "Gas",
  "Internet",
  "Parking Meter",
  "Supplies",
  "Insurance",
  "Vehicle Maintenance",
  "Facility Maintenance",
  "Software & Subscriptions",
  "Professional Fees",
  "Advertising & Marketing",
  "Licenses & Permits",
  "Bank & Card Fees",
  "Other",
] as const;

interface Gasto {
  id: string;
  categoria: string;
  descripcion?: string;
  monto: number;
  fecha: string;
  pagado: boolean;
  fecha_pago?: string | null;
  comprobante?: string | null;
  created_at?: string;
}

interface LineaCompra {
  prodId: string;
  prodNom: string;
  sku?: string;
  qty: number;
  costoUnitario: number;
  almacen?: string;
}

// Vendors (2026-12-22): a quien se le compra. Un producto puede tener varios
// (producto_vendors); el principal decide en que orden sugerida cae.
interface Vendor {
  id: string;
  nombre: string;
  contacto?: string | null;
  telefono?: string | null;
  email?: string | null;
  notas?: string | null;
  created_at?: string;
}

interface ProductoVendor {
  producto_id: string;
  vendor_id: string;
  principal: boolean;
  ultimo_costo?: number | null;
  ultima_compra?: string | null;
}

interface Compra {
  id: string;
  num: number;
  proveedor: string;
  vendor_id?: string | null;
  num_factura_proveedor?: string;
  fecha: string;
  total: number;
  lineas: LineaCompra[];
  nota?: string;
  // Comprobante de la factura del proveedor (foto, PDF o Excel) como data URI
  // base64, con el nombre original para mostrarlo y para el tipo (data:<mime>;base64,...).
  comprobante?: string | null;
  comprobante_nombre?: string | null;
  created_at?: string;
}

// Registro de venta perdida: se crea automaticamente en completePick por
// cada linea que quedo en "missing" (qtyEnviada = 0, sin stock para
// enviarla) — no hay UI para crearlo a mano, solo el reporte para leerlo.
interface Faltante {
  id: string;
  fecha: string;
  orden_id?: string | null;
  orden_num?: number | null;
  cli: string;
  prod_id?: string | null;
  prod_nom: string;
  sku?: string;
  almacen?: string;
  qty: number;
  precio: number;
  monto: number;
}

// Quotation (fase B, 2026-07-24): documento propio, independiente de Orden —
// a diferencia de una orden, NO reserva inventario (es solo una propuesta de
// precio, puede que el cliente nunca la acepte). Si el cliente acepta, se
// "convierte" creando una Orden real con las mismas lineas (ahi si reserva).
interface LineaCotizacion {
  prodId: string;
  prodNom: string;
  barcode?: string;
  sku?: string;
  precio: number;
  precioCatalogo?: number;
  qty: number;
  almacen?: string;
}

interface Cotizacion {
  id: string;
  num: number;
  cli: string;
  fecha: string;
  estado: string; // Pending | Accepted | Rejected | Expired
  lineas: LineaCotizacion[];
  total: number;
  valido_hasta?: string | null;
  mensaje?: string | null;
}

// Almacen: genérico, configurable (2026-07-23) — reemplaza el enum fijo
// "palmhills"|"castillo". Definido en lib/almacenes.ts (compartido con las
// paginas standalone que no usan el DataContext, ej. nueva-orden, facturas/[id]).

type TipoEvento = "delivery" | "visit" | "collect_money" | "order_request";

interface EventoCalendario {
  id: string;
  fecha: string;
  tipos: TipoEvento[];
  cliente_id: string | null;
  nota?: string;
  // Check-in de la Ruta del Día (2026-07-27): marca que la visita ya se hizo
  completado?: boolean;
  created_at?: string;
}

// Empleado (2026-07-27): la tabla existia en Supabase desde el inicio pero
// nunca se conecto a la app — se retomo para la nomina. `sal` es la tarifa
// (por hora si tipo_pago=hourly, por periodo si salary); `ded` deducciones
// fijas por periodo. Las comisiones de VENTA no van aqui: eso es la tabla
// `vendedores` y su reporte — un empleado tipo "commission" se paga con
// monto manual en Run Payroll.
interface Empleado {
  id: string;
  nom: string;
  puesto?: string;
  dept?: string;
  sal: number;
  ded: number;
  fecha?: string;
  estado: string; // Active | Inactive
  email?: string;
  tipo_pago: "hourly" | "salary" | "commission";
  periodo: "weekly" | "biweekly" | "monthly";
  created_at?: string;
}

// Pago de nomina individual (historial por empleado). Ademas de esta fila,
// Run Payroll registra un Gasto categoria "Payroll" (pagado) por el mismo
// monto — asi el pago fluye al P&L/Cash Flow por el mecanismo existente.
interface PagoNomina {
  id: string;
  empleado_id?: string | null;
  empleado_nom: string;
  desde: string;
  hasta: string;
  detalle?: string;
  monto: number;
  fecha_pago: string;
  gasto_id?: string | null;
  created_at?: string;
}

// ------------------------------
// Formatting utilities
// ------------------------------
const fmt = (n: number) =>
  "$" +
  Number(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

// Monto sin centavos, para cifras estimadas (pronostico de ventas) donde los
// decimales son ruido: "$1,367 /day" se lee mejor que "$1,366.67 /day".
const fmt0 = (n: number) =>
  "$" + Math.round(Number(n)).toLocaleString("en-US", { maximumFractionDigits: 0 });

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const fdate = (s: string) => {
  if (!s) return "";
  const [y, m, d] = s.split("-");
  return `${m}/${d}/${y}`;
};

// MM/DD/YYYY de un timestamp (created_at) en la hora LOCAL del telefono: cortar
// el ISO a 10 caracteres daria el dia UTC, que de noche ya es manana.
const fechaLocal = (ts: string) => {
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
};

// Estilos de botones tipo "vidrio" (glassmorphism), reutilizables en toda la app
const GLASS_BTN =
  "backdrop-blur-md bg-white/50 border border-white/60 shadow-sm hover:bg-white/70 active:scale-[0.97] transition-all text-card-foreground";
const GLASS_BTN_PRIMARY =
  "backdrop-blur-md bg-primary/85 border border-white/30 shadow-md hover:bg-primary/95 active:scale-[0.97] transition-all text-primary-foreground";
const GLASS_BTN_DESTRUCTIVE =
  "backdrop-blur-md bg-red-50/80 border border-red-200/60 shadow-sm hover:bg-red-100/80 active:scale-[0.97] transition-all text-destructive";

// ------------------------------
// Badge component
// ------------------------------
const BM: Record<string, string> = {
  Paid: "bg-green-50 text-green-800",
  Pending: "bg-amber-50 text-amber-800",
  "In Review": "bg-sky-50 text-sky-800",
  "In Progress": "bg-sky-50 text-sky-800",
  Delivered: "bg-green-50 text-green-800",
  Cancelled: "bg-red-50 text-red-700",
  Current: "bg-green-50 text-green-800",
  Issue: "bg-amber-50 text-amber-800",
  Active: "bg-green-50 text-green-800",
  Inactive: "bg-red-50 text-red-700",
  Waiting: "bg-amber-50 text-amber-800",
  "Out of stock": "bg-red-50 text-red-700",
  "Low stock": "bg-amber-50 text-amber-800",
  "In Stock": "bg-green-50 text-green-800",
  High: "bg-red-50 text-red-700",
  Medium: "bg-amber-50 text-amber-800",
  Low: "bg-sky-50 text-sky-800",
  Completed: "bg-green-50 text-green-800",
};

const Badge = ({ e }: { e: string }) => (
  <span
    className={`pl-2 pr-2.5 py-0.5 rounded-full text-xs font-bold inline-flex items-center gap-1.5 ${BM[e] || "bg-sky-50 text-sky-800"}`}
  >
    <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70 shrink-0" aria-hidden="true" />
    {e}
  </span>
);

// ------------------------------
// UI Components
// ------------------------------
const Field = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="mb-3">
    <label className="text-sm font-semibold text-muted-foreground block mb-1.5">
      {label}
    </label>
    {children}
  </div>
);

const Row2 = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0">{children}</div>
);

const Empty = ({ text }: { text: string }) => (
  <div className="text-center py-7 text-muted-foreground text-sm">{text}</div>
);

const LIST_PAGE_SIZE = 40;

// Pagina listas largas (clientes, facturas, ordenes, productos, etc.) para no
// renderizar de una sola vez listas de miles de filas.
//
// El reinicio a la primera pagina se controla con `resetDeps` (busqueda,
// filtros, almacen, orden) en vez de la propia `list`: las fotos de
// productos/clientes se cargan en segundo plano en lotes y eso cambia la
// referencia de `productos`/`clientes` (y por lo tanto de `list`) muchas
// veces mientras cargan, sin que el filtro haya cambiado. Si el reinicio
// dependiera de `list`, un "Cargar mas" se deshacia solo cada vez que
// llegaba un lote de fotos.
function usePagedList<T>(list: T[], resetDeps: unknown[] = [], pageSize: number = LIST_PAGE_SIZE) {
  const [visibleCount, setVisibleCount] = useState(pageSize);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setVisibleCount(pageSize);
  }, resetDeps);
  return {
    visible: list.slice(0, visibleCount),
    hasMore: visibleCount < list.length,
    remaining: Math.max(0, list.length - visibleCount),
    loadMore: () => setVisibleCount((c) => c + pageSize),
  };
}

const LoadMoreButton = ({
  hasMore,
  remaining,
  onClick,
}: {
  hasMore: boolean;
  remaining: number;
  onClick: () => void;
}) => {
  if (!hasMore) return null;
  return (
    <button
      onClick={onClick}
      className="w-full mt-3 py-2.5 rounded-xl border border-border text-sm font-bold text-secondary-foreground"
    >
      Load more ({remaining} remaining)
    </button>
  );
};

// Boton "+" en pildora: relleno verde solido con un degradado sutil (sin
// brillo/highlight — el usuario lo pidio quitar), mismo verde/borde/sombra
// que los botones planos de documentos (ej. Print/PDF) pero ovalado.
// Flota fijo en la esquina inferior (ubicacion que el usuario prefiere),
// un poco mas arriba que el circulo original.
const ADD_PILL_POS = "fixed bottom-24 right-4 z-[6]";
const AddPillButton = ({
  onClick,
  active,
  "aria-label": ariaLabel,
  className = "",
}: {
  onClick: () => void;
  active?: boolean;
  "aria-label"?: string;
  className?: string;
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={ariaLabel}
    className={`shrink-0 w-12 h-9 rounded-full bg-gradient-to-b from-[#5c7d52] via-[#4a6741] to-[#3c5536] border border-[#3c5536] shadow-[0_3px_8px_rgba(28,31,25,0.16),0_1px_2px_rgba(28,31,25,0.08)] active:scale-[0.97] transition-all flex items-center justify-center text-white ${className}`}
  >
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.6}
      strokeLinecap="round"
      aria-hidden="true"
      className={`transition-transform ${active ? "rotate-45" : ""}`}
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  </button>
);

const Li = ({ left, right }: { left: ReactNode; right: ReactNode }) => (
  <div className="flex items-center justify-between py-3 border-b border-border last:border-b-0 gap-2.5">
    <div className="flex-1 min-w-0">{left}</div>
    <div className="text-right shrink-0">{right}</div>
  </div>
);

const Modal = ({
  title,
  onClose,
  children,
}: {
  title?: string;
  onClose: () => void;
  children: ReactNode;
}) => (
  <div
    className="fixed inset-0 bg-black/50 z-20 flex items-end justify-center"
    onClick={(e) => e.target === e.currentTarget && onClose()}
  >
    <div className="bg-card rounded-t-3xl p-5 pb-8 w-full max-w-[480px] max-h-[90svh] overflow-y-auto">
      <div className="w-10 h-1 bg-border rounded-full mx-auto mb-4" />
      {title && (
        <div className="flex items-center justify-between mb-4">
          <span className="text-lg font-bold text-card-foreground">{title}</span>
          <button
            onClick={onClose}
            className="bg-transparent border-none text-xl cursor-pointer text-muted-foreground hover:text-foreground"
          >
            X
          </button>
        </div>
      )}
      {children}
    </div>
  </div>
);



// ------------------------------
// Data Context
// ------------------------------
interface DataContextType {
  role: "admin" | "visitante";
  readOnly: boolean;
  clientes: Cliente[];
  productos: Producto[];
  facturas: Factura[];
  ordenes: Orden[];
  remitos: Remito[];
  mejoras: Mejora[];
  eventosCalendario: EventoCalendario[];
  proximasFechasEntrega: string[];
  logs: LogEntry[];
  loading: boolean;
  addCliente: (c: Omit<Cliente, "id">) => Promise<void>;
  deleteCliente: (id: string) => Promise<void>;
  updateCliente: (id: string, c: Omit<Cliente, "id">) => Promise<void>;
  addClientesBulk: (rows: Omit<Cliente, "id">[]) => Promise<number>;
  addProducto: (p: Omit<Producto, "id">) => Promise<void>;
  addProductosBulk: (
    rows: Omit<Producto, "id">[],
    skipDuplicates?: boolean,
    updatePrices?: boolean
  ) => Promise<{ insertados: number; duplicados: number; actualizados: number }>;
  updateProducto: (id: string, p: Omit<Producto, "id">, omitir?: ("stock" | "foto")[]) => Promise<void>;
  updateProductoFoto: (id: string, foto: string) => Promise<void>;
  deleteProducto: (id: string) => Promise<void>;
  addFactura: (f: Omit<Factura, "id" | "num">) => Promise<void>;
  deleteFactura: (id: string) => Promise<void>;
  notasCredito: NotaCredito[];
  addNotaCredito: (n: Omit<NotaCredito, "id" | "num">) => Promise<void>;
  deleteNotaCredito: (id: string) => Promise<void>;
  setNotaCreditoAplicada: (id: string, aplicada: boolean, aplicadaEn?: string) => Promise<void>;
  addOrden: (o: Omit<Orden, "id" | "num">) => Promise<void>;
  addBackOrder: (o: Omit<Orden, "id" | "num">) => Promise<void>;
  deleteOrden: (id: string) => Promise<void>;
  updateOrden: (id: string, o: Orden) => Promise<void>;
  addRemito: (r: Omit<Remito, "id" | "num">) => Promise<void>;
  marcarRemitoEnviado: (id: string) => Promise<void>;
  recibos: Recibo[];
  deleteRecibo: (id: string) => Promise<void>;
  ajustarInventario: (
    cambios: { prodId: string; deltaStock: number }[]
  ) => Promise<void>;
  addMejora: (m: Omit<Mejora, "id">) => Promise<void>;
  deleteMejora: (id: string) => Promise<void>;
  updateMejora: (id: string, m: Omit<Mejora, "id">) => Promise<void>;
  addEvento: (e: Omit<EventoCalendario, "id">) => Promise<void>;
  updateEvento: (id: string, e: Omit<EventoCalendario, "id">) => Promise<void>;
  deleteEvento: (id: string) => Promise<void>;
  listasPrecios: ListaPrecio[];
  addListaPrecio: (l: Omit<ListaPrecio, "id">) => Promise<ListaPrecio>;
  updateListaPrecio: (id: string, l: Omit<ListaPrecio, "id">) => Promise<void>;
  deleteListaPrecio: (id: string) => Promise<void>;
  asignarListaAClientes: (listaId: string | null, clienteIds: string[]) => Promise<void>;
  categorias: Categoria[];
  addCategoria: (c: Omit<Categoria, "id">) => Promise<Categoria>;
  updateCategoria: (id: string, c: Omit<Categoria, "id">) => Promise<void>;
  deleteCategoria: (id: string) => Promise<void>;
  setProductoCategoriaValor: (prodId: string, categoriaId: string, valor: string, activo: boolean) => Promise<void>;
  setProductoFabricante: (prodId: string, fabricante: string) => Promise<void>;
  refreshLogs: () => void;
  refreshAll: () => Promise<void>;
  todos: Todo[];
  addTodo: (t: Omit<Todo, "id" | "created_at" | "completado">) => Promise<void>;
  toggleTodo: (id: string) => Promise<void>;
  gastos: Gasto[];
  addGasto: (g: Omit<Gasto, "id">) => Promise<void>;
  updateGasto: (id: string, g: Omit<Gasto, "id">) => Promise<void>;
  deleteGasto: (id: string) => Promise<void>;
  compras: Compra[];
  addCompra: (c: Omit<Compra, "id" | "num">) => Promise<void>;
  deleteCompra: (id: string) => Promise<void>;
  vendors: Vendor[];
  productoVendors: ProductoVendor[];
  addVendor: (v: Omit<Vendor, "id">) => Promise<Vendor>;
  updateVendor: (id: string, v: Omit<Vendor, "id">) => Promise<void>;
  deleteVendor: (id: string) => Promise<void>;
  setProductoVendor: (prodId: string, vendorId: string, activo: boolean) => Promise<void>;
  setVendorPrincipal: (prodId: string, vendorId: string) => Promise<void>;
  vendedores: Vendedor[];
  addVendedor: (v: Omit<Vendedor, "id">) => Promise<Vendedor>;
  updateVendedor: (id: string, v: Omit<Vendedor, "id">) => Promise<void>;
  deleteVendedor: (id: string) => Promise<void>;
  faltantes: Faltante[];
  addFaltantesBulk: (rows: Omit<Faltante, "id">[]) => Promise<void>;
  almacenes: Almacen[];
  addAlmacen: (a: Almacen) => Promise<void>;
  updateAlmacen: (id: string, a: Omit<Almacen, "id">) => Promise<void>;
  deleteAlmacen: (id: string) => Promise<void>;
  empresa: Empresa;
  updateEmpresa: (e: Omit<Empresa, "id">) => Promise<void>;
  cotizaciones: Cotizacion[];
  addCotizacion: (c: Omit<Cotizacion, "id" | "num">) => Promise<Cotizacion>;
  updateCotizacion: (id: string, c: Omit<Cotizacion, "id" | "num">) => Promise<void>;
  deleteCotizacion: (id: string) => Promise<void>;
}

const DataContext = createContext<DataContextType | null>(null);

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });

const DataProvider = ({ children }: { children: ReactNode }) => {
  const supabase = useMemo(() => createClient(), []);
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);
  const fotosProdRunRef = useRef(0);
  const fotosCliRunRef = useRef(0);
  const idbRef = useRef<IDBDatabase | null>(null);
  const [facturas, setFacturas] = useState<Factura[]>([]);
  const [notasCredito, setNotasCredito] = useState<NotaCredito[]>([]);
  const [ordenes, setOrdenes] = useState<Orden[]>([]);
  const [remitos, setRemitos] = useState<Remito[]>([]);
  const [recibos, setRecibos] = useState<Recibo[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [mejoras, setMejoras] = useState<Mejora[]>([]);
  const [gastos, setGastos] = useState<Gasto[]>([]);
  const [compras, setCompras] = useState<Compra[]>([]);
  const [eventosCalendario, setEventosCalendario] = useState<EventoCalendario[]>([]);
  const [listasPrecios, setListasPrecios] = useState<ListaPrecio[]>([]);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [vendedores, setVendedores] = useState<Vendedor[]>([]);
  const [faltantes, setFaltantes] = useState<Faltante[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [productoVendors, setProductoVendors] = useState<ProductoVendor[]>([]);
  const [almacenes, setAlmacenes] = useState<Almacen[]>([]);
  const [empresa, setEmpresa] = useState<Empresa>(EMPRESA_DEFAULT);
  const [cotizaciones, setCotizaciones] = useState<Cotizacion[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<"admin" | "visitante">("admin");

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const r = data.user?.app_metadata?.role;
      setRole(r === "visitante" ? "visitante" : "admin");
    }).catch(() => {});
  }, [supabase]);

  const refreshLogs = async () => {
    const { data } = await supabase
      .from("actividad")
      .select("msg, created_at")
      .order("created_at", { ascending: false })
      .limit(30);
    setLogs((data || []).map((r) => ({ msg: r.msg, ts: fmtTime(r.created_at) })));
  };

  const logAct = async (msg: string) => {
    await supabase.from("actividad").insert({ msg });
    await refreshLogs();
  };

  // Columnas livianas: las fotos (base64) se cargan despues, en segundo plano,
  // para que la app no tenga que esperar varios MB de imagenes antes de mostrar nada.
  const CLIENTE_COLS =
    "id, nom, codigo_cliente, tel, email, dir, ciudad, estado_dir, contacto, estado, abierto_sabados, telefonos, fax, notas_visita, lista_precio_id, vendedor_id, foto_local_v, created_at";
  const PRODUCTO_COLS =
    "id, nom, sku, barcode, fabricante, etiquetas, precio, costo, cajas, stock, min, reservado, almacen, foto_v, categorias, liquidacion, precio_liquidacion, ubicacion, created_at";

  // Las fotos pesan varios MB en total: pedirlas todas de una vez supera el
  // timeout de la base de datos. Con fotos de hasta 500KB, 10 por request = ~5MB,
  // bien dentro del limite de Supabase (10MB por response).
  const FOTO_CHUNK = 10;

  // Recibe solo los registros cuya foto falta en el cache o cambio de version
  // (foto_v); las fotos sin cambios se sirven desde IndexedDB sin tocar la red.
  const loadFotosProductos = async (items: { id: string; v: number }[]) => {
    const run = ++fotosProdRunRef.current;
    const idb = idbRef.current;
    for (let i = 0; i < items.length; i += FOTO_CHUNK) {
      if (fotosProdRunRef.current !== run) return; // nueva carga iniciada, abortar
      const lote = items.slice(i, i + FOTO_CHUNK);
      try {
        const { data, error } = await supabase.from("productos").select("id, foto").in("id", lote.map((x) => x.id));
        if (error) { console.error("[v0] Error cargando fotos de productos:", error.message); continue; }
        if (!data || data.length === 0) continue;
        const vPorId = new Map(lote.map((x) => [x.id, x.v]));
        const updates = new Map<string, string>();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const r of data as any[]) {
          // Se cachea tambien foto=null: sin esa marca, los productos sin foto
          // se volverian a pedir en cada apertura.
          if (idb) idbPut(idb, "prod", r.id, { foto: r.foto ?? null, v: vPorId.get(r.id) ?? 1 });
          if (r.foto) updates.set(r.id, r.foto);
        }
        if (updates.size > 0) {
          setProductos((prev) => prev.map((p) => (updates.has(p.id) ? { ...p, foto: updates.get(p.id) } : p)));
        }
      } catch (err) {
        console.error("[v0] Error inesperado en lote de fotos de productos:", err);
      }
    }
  };

  const loadFotosClientes = async (items: { id: string; v: number }[]) => {
    const run = ++fotosCliRunRef.current;
    const idb = idbRef.current;
    for (let i = 0; i < items.length; i += FOTO_CHUNK) {
      if (fotosCliRunRef.current !== run) return; // nueva carga iniciada, abortar
      const lote = items.slice(i, i + FOTO_CHUNK);
      try {
        const { data, error } = await supabase.from("clientes").select("id, foto_local").in("id", lote.map((x) => x.id));
        if (error) { console.error("[v0] Error cargando fotos de clientes:", error.message); continue; }
        if (!data || data.length === 0) continue;
        const vPorId = new Map(lote.map((x) => [x.id, x.v]));
        const updates = new Map<string, string>();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const r of data as any[]) {
          if (idb) idbPut(idb, "cli", r.id, { foto: r.foto_local ?? null, v: vPorId.get(r.id) ?? 1 });
          if (r.foto_local) updates.set(r.id, r.foto_local);
        }
        if (updates.size > 0) {
          setClientes((prev) => prev.map((c) => (updates.has(c.id) ? { ...c, foto_local: updates.get(c.id) } : c)));
        }
      } catch (err) {
        console.error("[v0] Error inesperado en lote de fotos de clientes:", err);
      }
    }
  };

  // PostgREST limita cada respuesta a 1000 filas por defecto: con mas de 1000
  // registros en una tabla, una sola llamada .select() se trunca en silencio.
  // Se pagina con .range() hasta que una pagina vuelva incompleta.
  const PAGE_SIZE = 1000;
  const selectAll = async <T,>(
    table: string,
    cols: string,
    orderCol: string,
    ascending: boolean,
    // Columna de desempate unica; producto_vendors no tiene "id" (PK compuesta).
    tiebreak = "id"
  ): Promise<T[]> => {
    const rows: T[] = [];
    let from = 0;
    while (true) {
      const { data, error } = await supabase
        .from(table)
        .select(cols)
        .order(orderCol, { ascending })
        // Desempate por id: si orderCol tiene valores repetidos (ej. una
        // importacion masiva deja el mismo created_at en miles de productos),
        // el orden entre paginas no es estable y .range() puede duplicar
        // filas en una pagina y saltarse otras.
        .order(tiebreak, { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error || !data) break;
      rows.push(...(data as T[]));
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }
    return rows;
  };

  const loadAll = async () => {
    try {
      const [c, p, f, nc, o, r, e, ev, lp, ga, co, cat, ven, falt, alm, emp, cotz, rec, vnd, pvnd] = await Promise.all([
        selectAll<Cliente>("clientes", CLIENTE_COLS, "created_at", false),
        selectAll<Producto>("productos", PRODUCTO_COLS, "created_at", false),
        selectAll<Factura>("facturas", "*", "num", false),
        selectAll<NotaCredito>("notas_credito", "*", "num", false),
        selectAll<Orden>("ordenes", "*", "num", false),
        selectAll<Remito>("remitos", "*", "num", false),
        selectAll<Mejora>("mejoras", "*", "created_at", false),
        selectAll<EventoCalendario>("eventos_calendario", "*", "fecha", true),
        selectAll<ListaPrecio>("listas_precios", "*", "created_at", true),
        selectAll<Gasto>("gastos", "*", "fecha", false),
        selectAll<Compra>("compras", "*", "num", false),
        selectAll<Categoria>("categorias", "*", "created_at", true),
        selectAll<Vendedor>("vendedores", "*", "created_at", true),
        selectAll<Faltante>("faltantes", "*", "fecha", false),
        selectAll<Almacen>("almacenes", "*", "orden", true),
        supabase.from("empresa").select("*").eq("id", 1).maybeSingle(),
        selectAll<Cotizacion>("cotizaciones", "*", "num", false),
        selectAll<Recibo>("recibos", "*", "num", false),
        selectAll<Vendor>("vendors", "*", "nombre", true),
        selectAll<ProductoVendor>("producto_vendors", "producto_id, vendor_id, principal, ultimo_costo, ultima_compra", "producto_id", true, "vendor_id"),
      ]);
      setClientes(c);
      setProductos(p.map((row) => ({ ...row, etiquetas: row.etiquetas || [], categorias: row.categorias || {} })));
      setFacturas(f);
      setNotasCredito(nc);
      setOrdenes(o.map((row) => ({ ...row, lineas: row.lineas || [] })));
      setRemitos(r.map((row) => ({ ...row, lineas: row.lineas || [] })));
      setMejoras(e);
      setEventosCalendario(ev.map((row) => ({ ...row, tipos: row.tipos || [] })));
      setListasPrecios(lp.map((row) => ({ ...row, precios: row.precios || {} })));
      setGastos(ga);
      setCategorias(cat.map((row) => ({ ...row, valores: row.valores || [] })));
      setCompras(co.map((row) => ({ ...row, lineas: row.lineas || [] })));
      setVendedores(ven);
      setFaltantes(falt);
      setVendors(vnd);
      setProductoVendors(pvnd);
      setAlmacenes(alm);
      if (emp.data) setEmpresa(emp.data as Empresa);
      setCotizaciones(cotz.map((row) => ({ ...row, lineas: row.lineas || [] })));
      setRecibos(rec.map((row) => ({ ...row, lineas: row.lineas || [], pendientes: row.pendientes || [] })));
      await refreshLogs();

      // Abrir IndexedDB y aplicar fotos cacheadas al instante (sin esperar red)
      if (!idbRef.current) idbRef.current = await idbOpen();
      const idb = idbRef.current;
      let cachedProd = new Map<string, FotoCache>();
      let cachedCli = new Map<string, FotoCache>();
      if (idb) {
        [cachedProd, cachedCli] = await Promise.all([
          idbGetAll(idb, "prod"),
          idbGetAll(idb, "cli"),
        ]);
        if (cachedProd.size > 0) {
          setProductos((prev) => prev.map((pd) => cachedProd.get(pd.id)?.foto ? { ...pd, foto: cachedProd.get(pd.id)!.foto } : pd));
        }
        if (cachedCli.size > 0) {
          setClientes((prev) => prev.map((cl) => cachedCli.get(cl.id)?.foto ? { ...cl, foto_local: cachedCli.get(cl.id)!.foto! } : cl));
        }
      }

      // Background: bajar SOLO las fotos sin cachear o cuya version (foto_v)
      // cambio en el servidor. Re-descargar los ~160MB de fotos en cada
      // apertura agotaba el Disk IO Budget de Supabase y tumbaba la base.
      // (palm hills primero)
      const prodPendiente = (r: Producto) => {
        const cache = cachedProd.get(r.id);
        return !cache || cache.v !== (r.foto_v ?? 1);
      };
      const phIds = p.filter((r) => (!r.almacen || r.almacen === "palmhills") && prodPendiente(r)).map((r) => ({ id: r.id, v: r.foto_v ?? 1 }));
      const castIds = p.filter((r) => r.almacen === "castillo" && prodPendiente(r)).map((r) => ({ id: r.id, v: r.foto_v ?? 1 }));
      loadFotosProductos([...phIds, ...castIds]).catch(() => {});
      const cliPendientes = c
        .filter((r) => {
          const cache = cachedCli.get(r.id);
          return !cache || cache.v !== (r.foto_local_v ?? 1);
        })
        .map((r) => ({ id: r.id, v: r.foto_local_v ?? 1 }));
      loadFotosClientes(cliPendientes).catch(() => {});
      // Load pending todos
      const { data: td } = await supabase.from("todos").select("*").eq("completado", false).order("created_at", { ascending: false });
      setTodos((td as Todo[]) || []);
    } catch (err) {
      // Si la carga inicial falla (ej. corte de red), no dejamos la app
      // congelada en "Loading..." para siempre.
      console.error("[v0] loadAll failed:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Numeracion consultada a la base al momento de insertar (no del estado en
  // memoria): reduce el riesgo de numeros duplicados cuando dos dispositivos
  // crean documentos a la vez con datos locales desactualizados.
  const nextNumDb = async (table: string, start: number): Promise<number> => {
    const { data } = await supabase
      .from(table)
      .select("num")
      .order("num", { ascending: false })
      .limit(1);
    const max = data && data.length ? Number(data[0].num) || 0 : 0;
    return Math.max(start - 1, max) + 1;
  };

  // Trae stock/reservado frescos de la base (de esos productos, o de todos).
  // Si falla no interrumpe nada: queda lo que ya habia en pantalla.
  const refreshStock = async (ids?: string[]) => {
    try {
      const filas = await leerStock(supabase, ids);
      setProductos((prev) => aplicarStock(prev, filas));
    } catch (err) {
      console.error("[v0] No se pudo refrescar el inventario:", err);
    }
  };

  // Mueve stock de forma atomica en la base; lanza error si no se pudo.
  const ajustarInventario = async (cambios: { prodId: string; deltaStock: number }[]) => {
    const filas = await ajustarStock(supabase, cambios);
    setProductos((prev) => aplicarStock(prev, filas));
  };

  useEffect(() => alVolverALaApp(() => { refreshStock(); }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []);

  // --- Clientes ---
  const addCliente = async (cliente: Omit<Cliente, "id">) => {
    const { data, error } = await supabase.from("clientes").insert(cliente).select().single();
    if (error) throw new Error(error.message);
    setClientes((prev) => [data as Cliente, ...prev]);
    await logAct(`New client: ${cliente.nom}`);
  };

  const deleteCliente = async (id: string) => {
    const { error } = await supabase.from("clientes").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setClientes((prev) => prev.filter((c) => c.id !== id));
    await logAct(`Client deleted`);
  };

  const updateCliente = async (id: string, updated: Omit<Cliente, "id">) => {
    const anterior = clientes.find((c) => c.id === id);
    // foto_local_v lo administra el trigger de la base; no se escribe desde el cliente.
    const { foto_local_v: _flv, ...payload } = updated;
    const { data, error } = await supabase.from("clientes").update(payload).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setClientes((prev) => prev.map((c) => (c.id === id ? (data as Cliente) : c)));
    const cliRow = data as Cliente;
    if (idbRef.current) idbPut(idbRef.current, "cli", id, { foto: cliRow.foto_local ?? null, v: cliRow.foto_local_v ?? 1 });
    // Facturas, notas de credito, ordenes y remitos quedan ligados por NOMBRE:
    // si el nombre cambia, se renombran en cascada para no dejar huerfanos.
    if (anterior && anterior.nom !== updated.nom) {
      await Promise.all([
        supabase.from("facturas").update({ cli: updated.nom }).eq("cli", anterior.nom),
        supabase.from("notas_credito").update({ cli: updated.nom }).eq("cli", anterior.nom),
        supabase.from("ordenes").update({ cli: updated.nom }).eq("cli", anterior.nom),
        supabase.from("remitos").update({ cli: updated.nom }).eq("cli", anterior.nom),
      ]);
      setFacturas((prev) => prev.map((f) => (f.cli === anterior.nom ? { ...f, cli: updated.nom } : f)));
      setNotasCredito((prev) => prev.map((n) => (n.cli === anterior.nom ? { ...n, cli: updated.nom } : n)));
      setOrdenes((prev) => prev.map((o) => (o.cli === anterior.nom ? { ...o, cli: updated.nom } : o)));
      setRemitos((prev) => prev.map((r) => (r.cli === anterior.nom ? { ...r, cli: updated.nom } : r)));
    }
    await logAct(`Client updated: ${updated.nom}`);
  };

  const addClientesBulk = async (rows: Omit<Cliente, "id">[]): Promise<number> => {
    const { data, error } = await supabase.from("clientes").insert(rows).select();
    if (error) throw new Error(error.message);
    if (data) setClientes((prev) => [...(data as Cliente[]), ...prev]);
    await logAct(`Bulk import: ${rows.length} clients`);
    return data?.length ?? 0;
  };

  // --- Productos ---
  const sanitizeProducto = (prod: Omit<Producto, "id">) => {
    const validated = {
      ...prod,
      precio: Math.max(0, Number(prod.precio) || 0),
      costo: Math.max(0, Number(prod.costo) || 0),
      cajas: Math.max(0, Number(prod.cajas) || 0),
      stock: Math.max(0, Number(prod.stock) || 0),
      min: Math.max(0, Number(prod.min) || 5),
      // Cada etiqueta es una sola palabra (como las keywords de busqueda de
      // Amazon); si llega una frase de varias palabras se separa en palabras sueltas.
      etiquetas: Array.isArray(prod.etiquetas)
        ? Array.from(
            new Set(
              prod.etiquetas
                .flatMap((t) => String(t).trim().toLowerCase().split(/\s+/))
                .filter(Boolean)
            )
          )
        : [],
      fabricante: (prod.fabricante || "").trim(),
      liquidacion: !!prod.liquidacion,
      // Sin precio de liquidacion se guarda null (no 0): significa "en
      // liquidacion pero al precio normal", no "gratis".
      precio_liquidacion:
        prod.liquidacion && Number(prod.precio_liquidacion) > 0
          ? Number(prod.precio_liquidacion)
          : null,
      // Vacia se guarda como null (no ""), asi "sin ubicacion" es un solo valor
      // y el agrupado de la hoja de conteo no arma dos grupos distintos.
      ubicacion: (prod.ubicacion || "").trim() || null,
    };
    delete (validated as { icon?: string }).icon;
    return validated;
  };

  const addProducto = async (prod: Omit<Producto, "id">) => {
    const { data, error } = await supabase.from("productos").insert(sanitizeProducto(prod)).select().single();
    if (error) throw new Error(error.message);
    setProductos((prev) => [data as Producto, ...prev]);
    await logAct(`New product: ${prod.nom}`);
  };

  const addProductosBulk = async (
    rows: Omit<Producto, "id">[],
    skipDuplicates = false,
    updatePrices = false
  ) => {
    const payload = rows.map(sanitizeProducto);

    // El SKU es el identificador dominante dentro de cada almacen: dos productos
    // con el mismo SKU en almacenes distintos son entradas independientes.
    const dupKey = (sku: string, almacen: string) => `${sku}__${almacen || "palmhills"}`;

    const skusToCheck = payload.filter((p) => p.sku).map((p) => p.sku);
    let duplicados: Producto[] = [];

    if (skusToCheck.length > 0) {
      const almacenes = Array.from(new Set(payload.map((p) => p.almacen || "palmhills")));
      const { data: existentes } = await supabase
        .from("productos")
        .select("*")
        .in("sku", skusToCheck)
        .in("almacen", almacenes);
      duplicados = (existentes || []) as Producto[];
    }

    // Si hay duplicados y no se autorizo saltarlos ni actualizar precios, avisa primero.
    if (duplicados.length > 0 && !skipDuplicates && !updatePrices) {
      throw new Error(`${duplicados.length} products already exist (by SKU). Check the duplicate SKUs.`);
    }

    const duplicadosMap = new Map(
      duplicados.map((d) => [dupKey(d.sku || "", d.almacen || "palmhills"), d])
    );
    const nuevos = payload.filter(
      (p) => !duplicadosMap.has(dupKey(p.sku || "", p.almacen || "palmhills"))
    );

    // Actualizar precio: solo toca el precio de los productos existentes, conserva
    // foto, descripcion, stock y todo lo demas.
    let actualizados = 0;
    if (updatePrices) {
      // key -> nuevo precio subido a granel para ese SKU/almacen existente
      const preciosNuevos = new Map<string, number>();
      for (const p of payload) {
        const key = dupKey(p.sku || "", p.almacen || "palmhills");
        if (duplicadosMap.has(key)) preciosNuevos.set(key, p.precio);
      }
      await Promise.all(
        Array.from(preciosNuevos.entries()).map(([key, precio]) =>
          supabase.from("productos").update({ precio }).eq("id", duplicadosMap.get(key)!.id)
        )
      );
      actualizados = preciosNuevos.size;
      if (actualizados > 0) {
        setProductos((prev) =>
          prev.map((prod) => {
            const key = dupKey(prod.sku || "", prod.almacen || "palmhills");
            return preciosNuevos.has(key) ? { ...prod, precio: preciosNuevos.get(key)! } : prod;
          })
        );
      }
    }

    if (nuevos.length === 0) {
      if (updatePrices) {
        await logAct(`Bulk price update: ${actualizados} products updated`);
        return { insertados: 0, duplicados: duplicados.length, actualizados };
      }
      throw new Error("All products already exist in the database.");
    }

    try {
      const { data, error } = await supabase.from("productos").insert(nuevos).select();
      if (error) {
        console.error("[v0] Bulk insert error:", error.message, error.details, error.hint);
        throw new Error(`Error de Supabase: ${error.message}${error.details ? ` - ${error.details}` : ""}`);
      }
      if (data) setProductos((prev) => [...(data as Producto[]), ...prev]);
      await logAct(
        `Bulk upload: ${data?.length || 0} new products${
          updatePrices ? `, ${actualizados} prices updated` : skipDuplicates ? ` (${duplicados.length} duplicates skipped)` : ""
        }`
      );
      return { insertados: data?.length || 0, duplicados: duplicados.length, actualizados };
    } catch (err) {
      console.error("[v0] Bulk operation failed:", err);
      throw err;
    }
  };

  // `omitir`: campos que el usuario no toco en el form. No se mandan, para no
  // pisar con un valor viejo el stock que movio una orden o una foto que aun
  // no habia terminado de cargar.
  const updateProducto = async (id: string, prod: Omit<Producto, "id">, omitir: ("stock" | "foto")[] = []) => {
    // foto_v lo administra el trigger de la base; un valor viejo del cliente
    // no debe pisarlo.
    const { foto_v: _fv, ...sinFotoV } = sanitizeProducto(prod);
    const validated: Partial<Producto> = sinFotoV;
    for (const campo of omitir) delete validated[campo];
    const { data, error } = await supabase.from("productos").update(validated).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setProductos((prev) => prev.map((p) => (p.id === id ? (data as Producto) : p)));
    const prodRow = data as Producto;
    if (idbRef.current) idbPut(idbRef.current, "prod", id, { foto: prodRow.foto ?? null, v: prodRow.foto_v ?? 1 });
    await logAct(`Product updated: ${prod.nom}`);
  };

  const updateProductoFoto = async (id: string, foto: string) => {
    const { data, error } = await supabase.from("productos").update({ foto }).eq("id", id).select("foto_v").single();
    if (error) throw new Error(error.message);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = (data as any)?.foto_v ?? 1;
    setProductos((prev) => prev.map((p) => (p.id === id ? { ...p, foto, foto_v: v } : p)));
    if (idbRef.current) idbPut(idbRef.current, "prod", id, { foto, v });
  };

  const deleteProducto = async (id: string) => {
    const { error } = await supabase.from("productos").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setProductos((prev) => prev.filter((p) => p.id !== id));
    await logAct(`Product deleted`);
  };

  // --- Facturas ---
  const addFactura = async (factura: Omit<Factura, "id" | "num">) => {
    const num = await nextNumDb("facturas", 1001);
    // Una factura en $0 (muestra, reposicion sin cargo) no tiene nada que cobrar:
    // nace Paid. Si naciera Pending se quedaria asi para siempre — nadie le va
    // a registrar un pago — y saldria en $0.00 en el Aging Report.
    if (Number(factura.total) < 0.005) factura = { ...factura, estado: "Paid" };
    let { data, error } = await supabase.from("facturas").insert({ ...factura, num }).select().single();
    // Si la columna orden_id aun no existe en la base (migracion pendiente),
    // reintentar sin ella para no bloquear la facturacion.
    if (error && /orden_id/i.test(error.message) && "orden_id" in factura) {
      const { orden_id: _skip, ...sinOrden } = factura;
      ({ data, error } = await supabase.from("facturas").insert({ ...sinOrden, num }).select().single());
    }
    if (error) throw new Error(error.message);
    setFacturas((prev) => [data as Factura, ...prev]);
    await logAct(`Invoice #${num} → ${factura.cli}`);
  };

  // --- Remitos (Constancia de Retiro Castillo) ---
  const addRemito = async (remito: Omit<Remito, "id" | "num">) => {
    const num = await nextNumDb("remitos", 5001);
    const { data, error } = await supabase.from("remitos").insert({ ...remito, num }).select().single();
    if (error) throw new Error(error.message);
    setRemitos((prev) => [data as Remito, ...prev]);
    await logAct(`Remito #${num} (Castillo) → ${remito.cli}`);
  };

  const marcarRemitoEnviado = async (remitoId: string) => {
    const { error } = await supabase
      .from("remitos")
      .update({ enviado: true, fecha_envio: new Date().toISOString().split("T")[0] })
      .eq("id", remitoId);
    if (error) throw new Error(error.message);
    setRemitos((prev) =>
      prev.map((r) =>
        r.id === remitoId ? { ...r, enviado: true, fecha_envio: new Date().toISOString().split("T")[0] } : r
      )
    );
    await logAct(`Remito marked as sent`);
  };

  // --- Recibos de pago ---
  // Se emiten desde la factura (app/facturas/[id]); aqui solo se listan y se
  // pueden anular. Borrar el recibo NO toca el pago: el dinero sigue
  // registrado en su factura, lo que se anula es el comprobante emitido.
  const deleteRecibo = async (id: string) => {
    const rec = recibos.find((r) => r.id === id);
    const { error } = await supabase.from("recibos").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setRecibos((prev) => prev.filter((r) => r.id !== id));
    // Soltar la referencia guardada en el pago, para que la factura vuelva a
    // ofrecer emitirlo.
    const facturaId = rec?.lineas?.[0]?.factura_id;
    if (facturaId) {
      const { data: f } = await supabase.from("facturas").select("pagos").eq("id", facturaId).maybeSingle();
      if (f?.pagos) {
        const pagos = (f.pagos as { recibo_id?: string }[]).map((p) =>
          p.recibo_id === id ? { ...p, recibo_id: undefined } : p
        );
        await supabase.from("facturas").update({ pagos }).eq("id", facturaId);
        setFacturas((prev) => prev.map((fx) => (fx.id === facturaId ? { ...fx, pagos: pagos as Factura["pagos"] } : fx)));
      }
    }
    await logAct(`Receipt #${String(rec?.num ?? "?").padStart(4, "0")} deleted`);
  };

  const deleteFactura = async (id: string) => {
    const { error } = await supabase.from("facturas").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setFacturas((prev) => prev.filter((f) => f.id !== id));
    await logAct(`Invoice deleted`);
  };

  // --- Notas de Crédito ---
  const addNotaCredito = async (nota: Omit<NotaCredito, "id" | "num">) => {
    const num = await nextNumDb("notas_credito", 1);
    const { data, error } = await supabase.from("notas_credito").insert({ ...nota, num }).select().single();
    if (error) throw new Error(error.message);
    setNotasCredito((prev) => [data as NotaCredito, ...prev]);
    await logAct(`Credit note #${num} → ${nota.cli} — $${nota.monto}`);
  };

  // Una NC aplicada dejo un pago "Credit" dentro de su factura. Hay que soltarlo
  // antes de borrar: un pago huerfano deja la factura cobrada con dinero que ya
  // no existe. Mismo criterio que app/notas-credito/[id].
  const deleteNotaCredito = async (id: string) => {
    const nota = notasCredito.find((n) => n.id === id);
    if (nota?.aplicada_factura_id) {
      const { data: f } = await supabase
        .from("facturas")
        .select("id, total, pagos")
        .eq("id", nota.aplicada_factura_id)
        .maybeSingle();
      if (f) {
        const marca = `Credit Note #${nota.num}`;
        const pagos = ((f.pagos || []) as { monto: number; nota?: string }[]).filter((pg) => pg.nota !== marca);
        const pagado = pagos.reduce((acc, pg) => acc + pg.monto, 0);
        const estado = pagado >= Number(f.total) - 0.009 ? "Paid" : pagado > 0 ? "Partially Paid" : "Pending";
        const { error: fErr } = await supabase.from("facturas").update({ pagos, estado }).eq("id", f.id);
        if (fErr) throw new Error(fErr.message);
        setFacturas((prev) => prev.map((fx) => (fx.id === f.id ? { ...fx, pagos: pagos as Factura["pagos"], estado } : fx)));
      }
    }
    const { error } = await supabase.from("notas_credito").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setNotasCredito((prev) => prev.filter((n) => n.id !== id));
    await logAct(`Credit note #${nota?.num ?? "?"} deleted`);
  };

  // Marca/desmarca una NC como aplicada. Una NC aplicada ya se uso contra una
  // factura (descrita en aplicada_en) y deja de restar del balance del cliente.
  const setNotaCreditoAplicada = async (id: string, aplicada: boolean, aplicadaEn?: string) => {
    const cambios = aplicada
      ? { aplicada: true, aplicada_en: aplicadaEn || null, aplicada_fecha: today() }
      : { aplicada: false, aplicada_en: null, aplicada_fecha: null };
    const { error } = await supabase.from("notas_credito").update(cambios).eq("id", id);
    if (error) throw new Error(error.message);
    setNotasCredito((prev) =>
      prev.map((n) =>
        n.id === id
          ? { ...n, aplicada, aplicada_en: aplicada ? aplicadaEn : undefined, aplicada_fecha: aplicada ? today() : undefined }
          : n
      )
    );
    const nc = notasCredito.find((n) => n.id === id);
    await logAct(
      aplicada
        ? `Credit note #${nc?.num ?? "?"} marked as applied${aplicadaEn ? ` (${aplicadaEn})` : ""}`
        : `Credit note #${nc?.num ?? "?"} unmarked as applied`
    );
  };

  // --- Ordenes ---
  const addOrden = async (orden: Omit<Orden, "id" | "num">) => {
    const num = await nextNumDb("ordenes", 1);
    const { data, error } = await supabase.from("ordenes").insert({ ...orden, num }).select().single();
    if (error) throw new Error(error.message);
    setOrdenes((prev) => [{ ...(data as Orden), lineas: (data as Orden).lineas || [] }, ...prev]);
    // La reserva la calcula la base (trigger sobre ordenes); aca solo se lee.
    await refreshStock((orden.lineas || []).map((l) => l.prodId));
    await logAct(`Order #${num} → ${orden.cli}`);
  };

  // Crea un back order, o lo une al que el cliente ya tenga abierto.
  const addBackOrder = async (orden: Omit<Orden, "id" | "num">) => {
    const c = clientes.find((x) => x.id === orden.cli) || clientes.find((x) => x.nom === orden.cli);
    const clis = Array.from(new Set([orden.cli, ...(c ? [c.id, c.nom] : [])]));
    const union = await sumarABackOrderAbierto(supabase, clis, { lineas: orden.lineas || [], back_order: orden.back_order || [] });
    if (!union) return addOrden(orden);
    const act = union.orden as unknown as Orden;
    setOrdenes((prev) => prev.filter((o) => !union.borradas.includes(o.id)).map((o) => (o.id === act.id ? { ...o, ...act } : o)));
    await refreshStock((act.lineas || []).map((l) => l.prodId));
    await logAct(`Back order #${act.num} updated`);
  };

  const deleteOrden = async (id: string) => {
    const orden = ordenes.find((o) => o.id === id);
    const { error } = await supabase.from("ordenes").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setOrdenes((prev) => prev.filter((o) => o.id !== id));
    if (orden) await refreshStock((orden.lineas || []).map((l) => l.prodId));
    await logAct(`Order deleted`);
  };

  const updateOrden = async (id: string, updated: Orden) => {
    const anterior = ordenes.find((o) => o.id === id);
    const { id: _omit, ...payload } = updated;
    const { data, error } = await supabase.from("ordenes").update(payload).eq("id", id).select().single();
    if (error) {
      console.error("[v0] Supabase error actualizando orden:", error);
      throw new Error(error.message);
    }
    setOrdenes((prev) => prev.map((o) => (o.id === id ? { ...(data as Orden), lineas: (data as Orden).lineas || [] } : o)));
    await refreshStock([...(anterior?.lineas || []), ...(updated.lineas || [])].map((l) => l.prodId));
    await logAct(`Order #${updated.num} updated`);
  };

  // --- Mejoras ---
  const sanitizeMejora = (m: Omit<Mejora, "id">) => ({
    titulo: (m.titulo || "").trim(),
    descripcion: (m.descripcion || "").trim(),
    costo: Math.max(0, Number(m.costo) || 0),
    prioridad: m.prioridad || "Medium",
    estado: m.estado || "Pending",
  });

  const addMejora = async (m: Omit<Mejora, "id">) => {
    const { data, error } = await supabase.from("mejoras").insert(sanitizeMejora(m)).select().single();
    if (error) throw new Error(error.message);
    setMejoras((prev) => [data as Mejora, ...prev]);
    await logAct(`Improvement added: ${m.titulo}`);
  };

  const deleteMejora = async (id: string) => {
    const { error } = await supabase.from("mejoras").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setMejoras((prev) => prev.filter((e) => e.id !== id));
    await logAct(`Improvement deleted`);
  };

  const updateMejora = async (id: string, m: Omit<Mejora, "id">) => {
    const { data, error } = await supabase.from("mejoras").update(sanitizeMejora(m)).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setMejoras((prev) => prev.map((e) => (e.id === id ? (data as Mejora) : e)));
    await logAct(`Improvement updated: ${m.titulo}`);
  };

  // --- Gastos (P&L: solo los pagados cuentan como gasto real del periodo) ---
  const sanitizeGasto = (g: Omit<Gasto, "id">) => ({
    categoria: g.categoria || "Other",
    descripcion: (g.descripcion || "").trim(),
    monto: Math.max(0, Number(g.monto) || 0),
    fecha: g.fecha,
    pagado: !!g.pagado,
    fecha_pago: g.pagado ? g.fecha_pago || null : null,
    comprobante: g.pagado ? g.comprobante || null : null,
  });

  const addGasto = async (g: Omit<Gasto, "id">) => {
    const { data, error } = await supabase.from("gastos").insert(sanitizeGasto(g)).select().single();
    if (error) throw new Error(error.message);
    setGastos((prev) => [data as Gasto, ...prev]);
    await logAct(`Expense added: ${g.categoria} — ${fmt(g.monto)}`);
  };

  const updateGasto = async (id: string, g: Omit<Gasto, "id">) => {
    const { data, error } = await supabase.from("gastos").update(sanitizeGasto(g)).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setGastos((prev) => prev.map((e) => (e.id === id ? (data as Gasto) : e)));
    await logAct(g.pagado ? `Expense marked as paid: ${g.categoria} — ${fmt(g.monto)}` : `Expense updated: ${g.categoria}`);
  };

  const deleteGasto = async (id: string) => {
    const { error } = await supabase.from("gastos").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setGastos((prev) => prev.filter((e) => e.id !== id));
    await logAct(`Expense deleted`);
  };

  // --- Compras (ingresado de inventario): suma stock solo en almacenes con
  // lleva_stock=true (ver ajustarInventario) y actualiza el costo del
  // producto al mas reciente.
  const addCompra = async (c: Omit<Compra, "id" | "num">) => {
    const { data: maxRow } = await supabase.from("compras").select("num").order("num", { ascending: false }).limit(1);
    const num = (maxRow && maxRow.length ? Number(maxRow[0].num) || 0 : 0) + 1;
    const { data, error } = await supabase
      .from("compras")
      .insert({ ...c, num, proveedor: (c.proveedor || "").trim() })
      .select()
      .single();
    if (error) throw new Error(error.message);

    // Primero el stock: si no se pudo sumar, se quita la compra recien creada
    // para que reintentar no la duplique.
    try {
      await ajustarInventario(c.lineas.map((l) => ({ prodId: l.prodId, deltaStock: Number(l.qty) || 0 })));
    } catch (err) {
      await supabase.from("compras").delete().eq("id", (data as Compra).id);
      throw err;
    }
    setCompras((prev) => [data as Compra, ...prev]);

    // Actualizar el costo de cada producto al mas reciente
    await Promise.all(
      c.lineas.map((l) => supabase.from("productos").update({ costo: l.costoUnitario }).eq("id", l.prodId))
    );
    setProductos((prev) =>
      prev.map((p) => {
        const l = c.lineas.find((x) => x.prodId === p.id);
        return l ? { ...p, costo: l.costoUnitario } : p;
      })
    );

    // Cada compra le asigna el vendor a los productos que trae (con su ultimo
    // costo), asi la asignacion se va llenando sola con el uso. Si el producto
    // no tenia vendor principal, este pasa a serlo.
    if (c.vendor_id) {
      const filas: ProductoVendor[] = Array.from(new Map(c.lineas.map((l) => [l.prodId, l])).values()).map((l) => {
        const yaTienePrincipal = productoVendors.some((pv) => pv.producto_id === l.prodId && pv.principal && pv.vendor_id !== c.vendor_id);
        const actual = productoVendors.find((pv) => pv.producto_id === l.prodId && pv.vendor_id === c.vendor_id);
        return {
          producto_id: l.prodId,
          vendor_id: c.vendor_id as string,
          principal: actual?.principal || !yaTienePrincipal,
          ultimo_costo: l.costoUnitario,
          ultima_compra: c.fecha,
        };
      });
      const { error: pvError } = await supabase.from("producto_vendors").upsert(filas, { onConflict: "producto_id,vendor_id" });
      if (!pvError) {
        setProductoVendors((prev) => [
          ...prev.filter((pv) => !(pv.vendor_id === c.vendor_id && filas.some((x) => x.producto_id === pv.producto_id))),
          ...filas,
        ]);
      }
    }

    await logAct(`Purchase #${num} from ${c.proveedor}: ${c.lineas.length} product(s), ${fmt(c.total)}`);
  };

  // --- Vendors ---
  const addVendor = async (v: Omit<Vendor, "id">) => {
    const { data, error } = await supabase.from("vendors").insert({ ...v, nombre: v.nombre.trim() }).select().single();
    if (error) throw new Error(error.message);
    setVendors((prev) => [...prev, data as Vendor].sort((a, b) => a.nombre.localeCompare(b.nombre, "en")));
    await logAct(`Vendor created: ${v.nombre}`);
    return data as Vendor;
  };

  const updateVendor = async (id: string, v: Omit<Vendor, "id">) => {
    const { data, error } = await supabase.from("vendors").update({ ...v, nombre: v.nombre.trim() }).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setVendors((prev) => prev.map((x) => (x.id === id ? (data as Vendor) : x)).sort((a, b) => a.nombre.localeCompare(b.nombre, "en")));
  };

  const deleteVendor = async (id: string) => {
    const nombre = vendors.find((x) => x.id === id)?.nombre || "";
    const { error } = await supabase.from("vendors").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setVendors((prev) => prev.filter((x) => x.id !== id));
    setProductoVendors((prev) => prev.filter((pv) => pv.vendor_id !== id));
    await logAct(`Vendor deleted: ${nombre}`);
  };

  // Agrega o quita UN vendor de UN producto. El primer vendor de un producto
  // queda como principal; si se quita el principal, el siguiente toma su lugar.
  const setProductoVendor = async (prodId: string, vendorId: string, activo: boolean) => {
    const delProducto = productoVendors.filter((pv) => pv.producto_id === prodId);
    if (activo) {
      if (delProducto.some((pv) => pv.vendor_id === vendorId)) return;
      const fila: ProductoVendor = { producto_id: prodId, vendor_id: vendorId, principal: !delProducto.some((pv) => pv.principal) };
      const { error } = await supabase.from("producto_vendors").insert(fila);
      if (error) throw new Error(error.message);
      setProductoVendors((prev) => [...prev, fila]);
    } else {
      const quitado = delProducto.find((pv) => pv.vendor_id === vendorId);
      if (!quitado) return;
      const { error } = await supabase.from("producto_vendors").delete().eq("producto_id", prodId).eq("vendor_id", vendorId);
      if (error) throw new Error(error.message);
      const resto = delProducto.filter((pv) => pv.vendor_id !== vendorId);
      const heredero = quitado.principal && resto.length ? resto[0] : null;
      if (heredero) {
        await supabase.from("producto_vendors").update({ principal: true }).eq("producto_id", prodId).eq("vendor_id", heredero.vendor_id);
      }
      setProductoVendors((prev) =>
        prev
          .filter((pv) => !(pv.producto_id === prodId && pv.vendor_id === vendorId))
          .map((pv) => (heredero && pv.producto_id === prodId && pv.vendor_id === heredero.vendor_id ? { ...pv, principal: true } : pv))
      );
    }
  };

  const setVendorPrincipal = async (prodId: string, vendorId: string) => {
    const { error: e1 } = await supabase.from("producto_vendors").update({ principal: false }).eq("producto_id", prodId).neq("vendor_id", vendorId);
    if (e1) throw new Error(e1.message);
    const { error: e2 } = await supabase.from("producto_vendors").update({ principal: true }).eq("producto_id", prodId).eq("vendor_id", vendorId);
    if (e2) throw new Error(e2.message);
    setProductoVendors((prev) => prev.map((pv) => (pv.producto_id === prodId ? { ...pv, principal: pv.vendor_id === vendorId } : pv)));
  };

  const deleteCompra = async (id: string) => {
    const { error } = await supabase.from("compras").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setCompras((prev) => prev.filter((e) => e.id !== id));
    await logAct(`Purchase deleted`);
  };

  // --- Calendario (agenda de ruta) ---
  const addEvento = async (ev: Omit<EventoCalendario, "id">) => {
    const { data, error } = await supabase.from("eventos_calendario").insert(ev).select().single();
    if (error) throw new Error(error.message);
    setEventosCalendario((prev) => [...prev, data as EventoCalendario]);
    await logAct(`Calendar event added: ${ev.tipos.join(" + ")} on ${ev.fecha}`);
  };

  const updateEvento = async (id: string, ev: Omit<EventoCalendario, "id">) => {
    const { data, error } = await supabase.from("eventos_calendario").update(ev).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setEventosCalendario((prev) => prev.map((e) => (e.id === id ? (data as EventoCalendario) : e)));
    await logAct(`Calendar event updated: ${ev.tipos.join(" + ")} on ${ev.fecha}`);
  };

  const deleteEvento = async (id: string) => {
    const { error } = await supabase.from("eventos_calendario").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setEventosCalendario((prev) => prev.filter((e) => e.id !== id));
    await logAct(`Calendar event deleted`);
  };

  // Fechas (>= hoy) ya marcadas como dia de entrega en el calendario: de aca
  // se eligen las fechas de entrega de ordenes/facturas, en vez de un campo
  // de fecha libre.
  const proximasFechasEntrega = useMemo(
    () =>
      Array.from(
        new Set(
          eventosCalendario
            .filter((e) => e.tipos.includes("delivery") && e.fecha >= today())
            .map((e) => e.fecha)
        )
      ).sort(),
    [eventosCalendario]
  );

  // --- Listas de precios ---
  const addListaPrecio = async (l: Omit<ListaPrecio, "id">) => {
    const { data, error } = await supabase.from("listas_precios").insert(l).select().single();
    if (error) throw new Error(error.message);
    const lista = { ...(data as ListaPrecio), precios: (data as ListaPrecio).precios || {} };
    setListasPrecios((prev) => [...prev, lista]);
    await logAct(`Price list created: ${l.nombre}`);
    return lista;
  };

  const updateListaPrecio = async (id: string, l: Omit<ListaPrecio, "id">) => {
    const { data, error } = await supabase.from("listas_precios").update(l).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setListasPrecios((prev) => prev.map((x) => (x.id === id ? { ...(data as ListaPrecio), precios: (data as ListaPrecio).precios || {} } : x)));
    await logAct(`Price list updated: ${l.nombre}`);
  };

  const deleteListaPrecio = async (id: string) => {
    const nombre = listasPrecios.find((x) => x.id === id)?.nombre || "";
    // Desasignar de los clientes que la tenian antes de borrarla
    const { error: eCli } = await supabase.from("clientes").update({ lista_precio_id: null }).eq("lista_precio_id", id);
    if (eCli) throw new Error(eCli.message);
    const { error } = await supabase.from("listas_precios").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setListasPrecios((prev) => prev.filter((x) => x.id !== id));
    setClientes((prev) => prev.map((c) => (c.lista_precio_id === id ? { ...c, lista_precio_id: null } : c)));
    await logAct(`Price list deleted: ${nombre}`);
  };

  // Asignacion grupal: fija (o quita, con null) la lista de varios clientes a la vez
  const asignarListaAClientes = async (listaId: string | null, clienteIds: string[]) => {
    if (clienteIds.length === 0) return;
    const { error } = await supabase.from("clientes").update({ lista_precio_id: listaId }).in("id", clienteIds);
    if (error) throw new Error(error.message);
    const ids = new Set(clienteIds);
    setClientes((prev) => prev.map((c) => (ids.has(c.id) ? { ...c, lista_precio_id: listaId } : c)));
    const nombre = listaId ? listasPrecios.find((x) => x.id === listaId)?.nombre || "" : "none";
    await logAct(`Price list "${nombre}" assigned to ${clienteIds.length} client(s)`);
  };

  // --- Categorias (Tipo de Negocio, etc.) ---
  const addCategoria = async (c: Omit<Categoria, "id">) => {
    const { data, error } = await supabase.from("categorias").insert(c).select().single();
    if (error) throw new Error(error.message);
    const cat = { ...(data as Categoria), valores: (data as Categoria).valores || [] };
    setCategorias((prev) => [...prev, cat]);
    await logAct(`Category created: ${c.nombre}`);
    return cat;
  };

  const updateCategoria = async (id: string, c: Omit<Categoria, "id">) => {
    const { data, error } = await supabase.from("categorias").update(c).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setCategorias((prev) => prev.map((x) => (x.id === id ? { ...(data as Categoria), valores: (data as Categoria).valores || [] } : x)));
  };

  const deleteCategoria = async (id: string) => {
    const nombre = categorias.find((x) => x.id === id)?.nombre || "";
    const { error } = await supabase.from("categorias").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setCategorias((prev) => prev.filter((x) => x.id !== id));
    // Limpiar la categoria borrada de todos los productos que la tuvieran
    setProductos((prev) =>
      prev.map((p) => {
        if (!p.categorias?.[id]) return p;
        const rest = { ...p.categorias };
        delete rest[id];
        return { ...p, categorias: rest };
      })
    );
    await logAct(`Category deleted: ${nombre}`);
  };

  // Marca/desmarca UN valor de UNA categoria en UN producto, sin tocar el
  // resto del producto (a diferencia de updateProducto, que reemplaza todo).
  const setProductoCategoriaValor = async (prodId: string, categoriaId: string, valor: string, activo: boolean) => {
    const p = productos.find((x) => x.id === prodId);
    if (!p) return;
    const actuales = p.categorias?.[categoriaId] || [];
    const nuevos = activo ? Array.from(new Set([...actuales, valor])) : actuales.filter((v) => v !== valor);
    const categoriasNuevas = { ...(p.categorias || {}), [categoriaId]: nuevos };
    const { error } = await supabase.from("productos").update({ categorias: categoriasNuevas }).eq("id", prodId);
    if (error) throw new Error(error.message);
    setProductos((prev) => prev.map((x) => (x.id === prodId ? { ...x, categorias: categoriasNuevas } : x)));
  };

  // Asigna (o quita, con "") la marca de UN producto sin tocar el resto —
  // mismo espiritu que setProductoCategoriaValor, para el picker bidireccional
  // de Brands (escribir la marca una vez, marcar productos, en vez de entrar
  // al edit de cada uno).
  const setProductoFabricante = async (prodId: string, fabricante: string) => {
    const { error } = await supabase.from("productos").update({ fabricante }).eq("id", prodId);
    if (error) throw new Error(error.message);
    setProductos((prev) => prev.map((x) => (x.id === prodId ? { ...x, fabricante } : x)));
  };

  // --- Vendedores (comision por venta y/o por cobro) ---
  const addVendedor = async (v: Omit<Vendedor, "id">) => {
    const { data, error } = await supabase.from("vendedores").insert(v).select().single();
    if (error) throw new Error(error.message);
    const vend = data as Vendedor;
    setVendedores((prev) => [...prev, vend]);
    await logAct(`Salesperson created: ${v.nombre}`);
    return vend;
  };

  const updateVendedor = async (id: string, v: Omit<Vendedor, "id">) => {
    const { data, error } = await supabase.from("vendedores").update(v).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setVendedores((prev) => prev.map((x) => (x.id === id ? (data as Vendedor) : x)));
  };

  const deleteVendedor = async (id: string) => {
    const nombre = vendedores.find((x) => x.id === id)?.nombre || "";
    // Desasignar de los clientes que lo tenian antes de borrarlo
    const { error: eCli } = await supabase.from("clientes").update({ vendedor_id: null }).eq("vendedor_id", id);
    if (eCli) throw new Error(eCli.message);
    const { error } = await supabase.from("vendedores").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setVendedores((prev) => prev.filter((x) => x.id !== id));
    setClientes((prev) => prev.map((c) => (c.vendedor_id === id ? { ...c, vendedor_id: null } : c)));
    await logAct(`Salesperson deleted: ${nombre}`);
  };

  // Ventas perdidas por falta de stock: se registran solas en completePick,
  // una fila por linea que quedo en 0 (missing) al cerrar el pick.
  const addFaltantesBulk = async (rows: Omit<Faltante, "id">[]) => {
    if (!rows.length) return;
    const { data, error } = await supabase.from("faltantes").insert(rows).select();
    if (error) throw new Error(error.message);
    setFaltantes((prev) => [...(data as Faltante[]), ...prev]);
  };

  // --- Almacenes (genericos, configurables) ---
  const addAlmacen = async (a: Almacen) => {
    const { data, error } = await supabase.from("almacenes").insert(a).select().single();
    if (error) throw new Error(error.message);
    setAlmacenes((prev) => [...prev, data as Almacen].sort((x, y) => x.orden - y.orden));
    await logAct(`Warehouse created: ${a.nombre}`);
  };

  const updateAlmacen = async (id: string, a: Omit<Almacen, "id">) => {
    const { data, error } = await supabase.from("almacenes").update(a).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setAlmacenes((prev) => prev.map((x) => (x.id === id ? (data as Almacen) : x)).sort((x, y) => x.orden - y.orden));
  };

  const deleteAlmacen = async (id: string) => {
    const nombre = almacenes.find((x) => x.id === id)?.nombre || "";
    const { error } = await supabase.from("almacenes").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setAlmacenes((prev) => prev.filter((x) => x.id !== id));
    await logAct(`Warehouse deleted: ${nombre}`);
  };

  // --- Company Profile (fila unica) ---
  const updateEmpresa = async (e: Omit<Empresa, "id">) => {
    const { data, error } = await supabase.from("empresa").update(e).eq("id", 1).select().single();
    if (error) throw new Error(error.message);
    setEmpresa(data as Empresa);
    await logAct(`Company profile updated`);
  };

  // --- Cotizaciones (Quotations): documento independiente, NO reserva
  // inventario (a diferencia de addOrden). Numeracion propia, empieza en 1.
  const addCotizacion = async (c: Omit<Cotizacion, "id" | "num">) => {
    const num = await nextNumDb("cotizaciones", 1);
    const { data, error } = await supabase.from("cotizaciones").insert({ ...c, num }).select().single();
    if (error) throw new Error(error.message);
    const cot = { ...(data as Cotizacion), lineas: (data as Cotizacion).lineas || [] };
    setCotizaciones((prev) => [cot, ...prev]);
    await logAct(`Quotation #${num} → ${c.cli}`);
    return cot;
  };

  const updateCotizacion = async (id: string, c: Omit<Cotizacion, "id" | "num">) => {
    const { data, error } = await supabase.from("cotizaciones").update(c).eq("id", id).select().single();
    if (error) throw new Error(error.message);
    setCotizaciones((prev) => prev.map((x) => (x.id === id ? { ...(data as Cotizacion), lineas: (data as Cotizacion).lineas || [] } : x)));
  };

  const deleteCotizacion = async (id: string) => {
    const { error } = await supabase.from("cotizaciones").delete().eq("id", id);
    if (error) throw new Error(error.message);
    setCotizaciones((prev) => prev.filter((x) => x.id !== id));
    await logAct(`Quotation deleted`);
  };

  const addTodo = async (t: Omit<Todo, "id" | "created_at" | "completado">) => {
    const { data, error } = await supabase.from("todos").insert({ ...t, completado: false }).select().single();
    if (error) throw new Error(error.message);
    setTodos((prev) => [data as Todo, ...prev]);
  };

  const toggleTodo = async (id: string) => {
    const { error } = await supabase.from("todos").update({ completado: true, completado_at: new Date().toISOString() }).eq("id", id);
    if (error) throw new Error(error.message);
    setTodos((prev) => prev.filter((t) => t.id !== id));
  };

  const value: DataContextType = {
    role,
    readOnly: role === "visitante",
    clientes,
    productos,
    facturas,
    ordenes,
    remitos,
    mejoras,
    eventosCalendario,
    proximasFechasEntrega,
    logs,
    loading,
    addCliente,
    deleteCliente,
    updateCliente,
    addClientesBulk,
    addProducto,
    addProductosBulk,
    updateProducto,
    updateProductoFoto,
    deleteProducto,
    addFactura,
    deleteFactura,
    notasCredito,
    addNotaCredito,
    deleteNotaCredito,
    setNotaCreditoAplicada,
    addOrden,
    addBackOrder,
    deleteOrden,
    updateOrden,
    addRemito,
    marcarRemitoEnviado,
    recibos,
    deleteRecibo,
    ajustarInventario,
    addMejora,
    deleteMejora,
    updateMejora,
    addEvento,
    updateEvento,
    deleteEvento,
    listasPrecios,
    addListaPrecio,
    updateListaPrecio,
    deleteListaPrecio,
    asignarListaAClientes,
    categorias,
    addCategoria,
    updateCategoria,
    deleteCategoria,
    setProductoCategoriaValor,
    setProductoFabricante,
    refreshLogs,
    refreshAll: loadAll,
    todos,
    addTodo,
    toggleTodo,
    gastos,
    addGasto,
    updateGasto,
    deleteGasto,
    compras,
    addCompra,
    deleteCompra,
    vendors,
    productoVendors,
    addVendor,
    updateVendor,
    deleteVendor,
    setProductoVendor,
    setVendorPrincipal,
    vendedores,
    addVendedor,
    updateVendedor,
    deleteVendedor,
    faltantes,
    addFaltantesBulk,
    almacenes,
    addAlmacen,
    updateAlmacen,
    deleteAlmacen,
    empresa,
    updateEmpresa,
    cotizaciones,
    addCotizacion,
    updateCotizacion,
    deleteCotizacion,
  };

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
};

const useData = () => {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error("useData must be used within DataProvider");
  return ctx;
};


// ------------------------------
// Dashboard
// ------------------------------
const mesActualKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
// Top de productos por monto facturado desde una fecha (YYYY-MM-DD)
const calcTopProductos = (facturas: Factura[], desde: string, limite = 15, almacen?: string) => {
  const totals: Record<string, { nom: string; sku: string; qty: number; monto: number }> = {};
  for (const f of facturas) {
    if ((f.fecha || "") < desde) continue;
    for (const l of f.lineas || []) {
      if (almacen && almacen !== "todos" && (l.almacen || "") !== almacen) continue;
      const key = l.sku || l.prodNom;
      if (!totals[key]) totals[key] = { nom: l.prodNom, sku: l.sku || "", qty: 0, monto: 0 };
      totals[key].qty += Number(l.qty) || 0;
      totals[key].monto += (Number(l.qty) || 0) * (Number(l.precio) || 0);
    }
  }
  return Object.values(totals).sort((a, b) => b.monto - a.monto).slice(0, limite);
};

// Score honesto de clientes (últimos N meses): 60% volumen + 40% pago.
// - Volumen: total facturado relativo al mejor cliente.
// - Pago: % pagado × rapidez, con corte en TERMINOS DE 30 DIAS:
//     COD (0-2 dias)  → 1.0 (premio maximo)
//     3-30 dias       → 0.9 bajando suave a 0.7 en el dia 30
//     mas de 30 dias  → cae de golpe a 0.4 y sigue hasta 0.1 a los 90
//   (promedio de dias ponderado por monto pagado)
// Así un cliente COD mediano puede superar a uno grande que tarda meses.
const speedFactor30 = (dias: number) => {
  if (dias <= 2) return 1.0;
  if (dias <= 30) return 0.9 - 0.2 * ((dias - 2) / 28);
  return Math.max(0.1, 0.4 - 0.3 * ((dias - 30) / 60));
};

const calcTopClientes = (facturas: Factura[], meses = 6, limite = 10) => {
  const d = new Date();
  d.setMonth(d.getMonth() - meses);
  const desde = d.toISOString().slice(0, 10);
  const porCli: Record<string, { comprado: number; pagado: number; diasPond: number }> = {};
  for (const f of facturas) {
    if ((f.fecha || "") < desde) continue;
    const e = (porCli[f.cli] ??= { comprado: 0, pagado: 0, diasPond: 0 });
    e.comprado += Number(f.total) || 0;
    const t0 = new Date(f.fecha + "T00:00:00").getTime();
    for (const p of f.pagos || []) {
      const dias = Math.max(0, (new Date(p.fecha + "T00:00:00").getTime() - t0) / 86400000);
      e.pagado += Number(p.monto) || 0;
      e.diasPond += dias * (Number(p.monto) || 0);
    }
  }
  const arr = Object.entries(porCli)
    .filter(([, e]) => e.comprado > 0)
    .map(([cli, e]) => {
      const diasProm = e.pagado > 0 ? e.diasPond / e.pagado : 0;
      const speed = e.pagado > 0 ? speedFactor30(diasProm) : 0.2;
      const pctPagado = Math.min(1, e.pagado / e.comprado);
      return { cli, comprado: e.comprado, pctPagado, diasProm, payScore: pctPagado * speed };
    });
  const maxComprado = Math.max(...arr.map((a) => a.comprado), 1);
  return arr
    .map((a) => ({ ...a, score: 0.6 * (a.comprado / maxComprado) + 0.4 * a.payScore }))
    .sort((x, y) => y.score - x.score)
    .slice(0, limite);
};

// Lista compacta de top clientes (usada en Home y en el modal de Clientes).
// Tabla zebra tipo documento (2026-07-27), mismo lenguaje que Top Products.
const TopClientesLista = ({ facturas }: { facturas: Factura[] }) => {
  const { t } = useLang();
  const top = useMemo(() => calcTopClientes(facturas), [facturas]);
  if (!top.length) return <Empty text={t("Not enough invoice data yet.")} />;
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr className="text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground">
          <th className="pt-2.5 pb-2 pl-4 border-b-2 border-foreground" />
          <th className="pt-2.5 pb-2 px-2 text-left border-b-2 border-foreground">{t("Client")}</th>
          <th className="pt-2.5 pb-2 px-2 text-right border-b-2 border-foreground">{t("Score")}</th>
          <th className="pt-2.5 pb-2 pl-2 pr-4 text-right border-b-2 border-foreground">{t("Volume")}</th>
        </tr>
      </thead>
      <tbody>
        {top.map((c, i) => {
          // Top 3 con medalla de color del tema: dorado / verde / gris,
          // destacados con un lavado del color de fondo, nombre en bold y
          // monto mas grande; la zebra corre solo del 4to en adelante.
          const dot = i < 3 ? ["var(--accent)", "var(--primary)", "var(--muted-foreground)"][i] : null;
          return (
            <tr
              key={c.cli}
              className={!dot && (i - 3) % 2 === 1 ? "bg-secondary/40" : ""}
              style={dot ? { background: `color-mix(in srgb, ${dot} 8%, transparent)` } : undefined}
            >
              <td className="py-2.5 pl-4 pr-1 align-middle w-9 text-center">
                {dot ? (
                  <span
                    className="w-5 h-5 rounded-full inline-flex items-center justify-center text-[10px] font-extrabold text-white"
                    style={{ background: dot }}
                  >
                    {i + 1}
                  </span>
                ) : (
                  <span className="text-[11px] font-extrabold text-muted-foreground tabular-nums">{i + 1}</span>
                )}
              </td>
              <td className="py-2.5 px-2 align-middle">
                <div className={`text-xs ${dot ? "font-bold" : "font-semibold"} text-card-foreground break-words leading-tight`}>{c.cli}</div>
                <div className={`text-[10px] leading-tight mt-0.5 ${c.pctPagado > 0 && c.diasProm > 30 ? "text-red-600 font-semibold" : c.diasProm <= 2 && c.pctPagado >= 0.95 ? "text-green-700 font-semibold" : "text-muted-foreground"}`}>
                  {c.diasProm <= 2 && c.pctPagado >= 0.95
                    ? t("Pays COD ⚡")
                    : c.pctPagado === 0
                      ? t("No payments yet")
                      : `${t("Pays in ~")}${Math.round(c.diasProm)}d · ${Math.round(c.pctPagado * 100)}% ${t("paid")}`}
                </div>
              </td>
              <td className="py-2.5 px-2 text-right align-middle text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
                {(c.score * 100).toFixed(0)}
              </td>
              <td className={`py-2.5 pl-2 pr-4 text-right align-middle ${dot ? "text-[13px]" : "text-xs"} font-extrabold text-card-foreground tabular-nums whitespace-nowrap`}>
                {fmt(c.comprado)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

const mesActualNombre = () => {
  const nombre = new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" });
  return nombre.charAt(0).toUpperCase() + nombre.slice(1);
};

// ── Helpers de cobranza / briefing (2026-07-27) ──
const saldoDeFactura = (f: Factura) =>
  Number(f.total) - (f.pagos || []).reduce((a, p) => a + Number(p.monto || 0), 0);
const diasDesde = (fecha: string) =>
  Math.floor((Date.now() - new Date(fecha + "T00:00:00").getTime()) / 86400000);

// ══════════════════════════════════════════════════════════════════
// Daily Briefing (2026-07-27): lo accionable de HOY en una tarjeta —
// entregas, facturas vencidas 30+, stock bajo, visitas. Los datos ya
// existian regados en 5 tabs; esto solo los junta y linkea a resolver.
// ══════════════════════════════════════════════════════════════════
const BriefingCard = ({ onReorder, goTab }: { onReorder: () => void; goTab: (id: string) => void }) => {
  const { facturas, productos, almacenes, eventosCalendario } = useData();
  const { t } = useLang();
  const router = useRouter();
  const hoy = today();

  const entregasHoy = eventosCalendario.filter((e) => e.fecha === hoy && e.tipos.includes("delivery")).length;
  const visitasHoy = eventosCalendario.filter((e) => e.fecha === hoy && e.tipos.some((tp) => tp !== "delivery")).length;
  const vencidas = useMemo(
    () => facturas.filter((f) => f.estado !== "Paid" && saldoDeFactura(f) > 0.005 && diasDesde(f.fecha) > 30),
    [facturas]
  );
  const totalVencido = vencidas.reduce((a, f) => a + saldoDeFactura(f), 0);
  const masVieja = vencidas.reduce<Factura | null>((acc, f) => (!acc || f.fecha < acc.fecha ? f : acc), null);
  const lowStockCount = useMemo(
    () => productos.filter((p) => almacenInfo(almacenes, p.almacen || almacenPrincipal(almacenes)).lleva_stock && Number(p.stock) <= Number(p.min || 5)).length,
    [productos, almacenes]
  );
  const ventasHoy = facturas.filter((f) => f.fecha === hoy).reduce((a, f) => a + Number(f.total), 0);
  const outstanding = useMemo(
    () => facturas.filter((f) => f.estado !== "Paid").reduce((a, f) => a + saldoDeFactura(f), 0),
    [facturas]
  );

  const hora = new Date().getHours();
  const saludo = hora < 12 ? `${t("Good morning")} ☀️` : hora < 19 ? `${t("Good afternoon")} 🌤️` : `${t("Good evening")} 🌙`;

  const rows: { icon: string; tint: string; title: string; sub?: string; subRed?: boolean; chip: string; chipRed?: boolean; onClick: () => void }[] = [];
  if (entregasHoy > 0)
    rows.push({ icon: "🚚", tint: "bg-secondary", title: `${entregasHoy} ${t(entregasHoy === 1 ? "delivery today" : "deliveries today")}`, chip: t("View"), onClick: () => goTab("cal") });
  if (vencidas.length > 0)
    rows.push({
      icon: "⏰", tint: "bg-red-50", chipRed: true, subRed: true,
      title: `${vencidas.length} ${t(vencidas.length === 1 ? "invoice overdue 30+ days" : "invoices overdue 30+ days")}`,
      sub: `${fmt(totalVencido)}${masVieja ? ` — ${t("oldest")}: #${masVieja.num} (${diasDesde(masVieja.fecha)}d)` : ""}`,
      chip: t("Collect"), onClick: () => router.push("/reportes/facturas-pendientes"),
    });
  if (lowStockCount > 0)
    rows.push({ icon: "📦", tint: "bg-secondary", title: `${lowStockCount} ${t(lowStockCount === 1 ? "product below minimum" : "products below minimum")}`, chip: t("Reorder"), onClick: onReorder });
  if (visitasHoy > 0)
    rows.push({ icon: "📅", tint: "bg-accent/15", title: `${visitasHoy} ${t(visitasHoy === 1 ? "visit today" : "visits today")}`, chip: t("Route"), onClick: () => goTab("cal") });

  return (
    <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
      <div className="px-4 pt-4 pb-3">
        <div className="text-sm font-bold text-card-foreground">{saludo}</div>
        <div className="text-[10px] text-muted-foreground mt-0.5">
          {fdate(hoy)} · {rows.length === 0 ? `${t("All clear for today")} 🎉` : `${rows.length} ${t(rows.length === 1 ? "thing needs you today" : "things need you today")}`}
        </div>
      </div>
      {rows.map((r) => (
        <button
          key={r.title}
          onClick={r.onClick}
          className="w-full flex items-center gap-3 px-4 py-2.5 border-t border-border text-left active:bg-muted transition-colors"
        >
          <div className={`w-9 h-9 rounded-xl ${r.tint} flex items-center justify-center text-base shrink-0`}>{r.icon}</div>
          <div className="flex-1 min-w-0">
            <div className="text-xs font-bold text-card-foreground leading-tight">{r.title}</div>
            {r.sub && <div className={`text-[10px] leading-tight mt-0.5 ${r.subRed ? "text-red-600 font-semibold" : "text-muted-foreground"}`}>{r.sub}</div>}
          </div>
          <span className={`text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0 ${r.chipRed ? "bg-red-50 text-red-700" : ""}`} style={r.chipRed ? undefined : { background: "var(--secondary)", color: "var(--primary)" }}>
            {r.chip}
          </span>
        </button>
      ))}
      <div className="grid grid-cols-2 border-t border-border">
        <div className="px-4 py-2.5 border-r border-border">
          <div className="text-sm font-extrabold tabular-nums text-card-foreground">{fmt(ventasHoy)}</div>
          <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">{t("Sales today")}</div>
        </div>
        <div className="px-4 py-2.5">
          <div className="text-sm font-extrabold tabular-nums text-card-foreground">{fmt(outstanding)}</div>
          <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">{t("Outstanding")}</div>
        </div>
      </div>
    </div>
  );
};

// ══════════════════════════════════════════════════════════════════
// Collections (2026-07-27): cobranza priorizada por antiguedad. "Remind"
// abre WhatsApp con el resumen del saldo; "Promise" agenda la promesa de
// pago como evento collect_money en el calendario (aparece en el Briefing
// y la Ruta del dia prometido).
// ══════════════════════════════════════════════════════════════════
const CollectionsCard = () => {
  const { facturas, clientes, empresa, eventosCalendario, addEvento, readOnly } = useData();
  const { t } = useLang();
  const router = useRouter();

  const porCliente = useMemo(() => {
    const m = new Map<string, { saldo: number; oldest: number; nums: number[] }>();
    for (const f of facturas) {
      if (f.estado === "Paid") continue;
      const saldo = saldoDeFactura(f);
      if (saldo <= 0.005) continue;
      const e = m.get(f.cli) || { saldo: 0, oldest: 0, nums: [] };
      e.saldo += saldo;
      e.oldest = Math.max(e.oldest, diasDesde(f.fecha));
      e.nums.push(f.num);
      m.set(f.cli, e);
    }
    return Array.from(m.entries())
      .map(([cli, e]) => ({ cli, ...e }))
      .sort((a, b) => b.oldest - a.oldest);
  }, [facturas]);

  const totalOut = porCliente.reduce((a, c) => a + c.saldo, 0);
  const numVencidos = porCliente.filter((c) => c.oldest > 30).length;

  // Promesa de pago futura de un cliente (evento collect_money con nota "Promise...")
  const promesaDe = (cliNom: string) => {
    const cl = clientes.find((c) => c.nom === cliNom);
    if (!cl) return null;
    const ev = eventosCalendario.find(
      (e) => e.cliente_id === cl.id && e.fecha >= today() && e.tipos.includes("collect_money") && (e.nota || "").startsWith("Promise")
    );
    return ev?.fecha || null;
  };

  const remind = (row: { cli: string; saldo: number; nums: number[] }) => {
    const cl = clientes.find((c) => c.nom === row.cli);
    const tel = (cl?.tel || "").replace(/\D/g, "");
    if (!tel) {
      alert(t("This client has no phone number saved"));
      return;
    }
    const full = tel.length === 10 ? "1" + tel : tel;
    const nums = [...row.nums].sort((a, b) => a - b).map((n) => `#${n}`).join(", ");
    const msg = `${t("Hello")} ${row.cli}, ${t("friendly reminder from")} ${empresa.nombre}: ${t("your pending balance is")} ${fmt(row.saldo)}. ${t("Invoices:")} ${nums}. ${t("Thank you!")}`;
    window.open(`https://wa.me/${full}?text=${encodeURIComponent(msg)}`, "_blank");
  };

  const promise = async (row: { cli: string; saldo: number }) => {
    const fecha = prompt(`${t("Payment promise date:")} (YYYY-MM-DD)`, today());
    if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return;
    const cl = clientes.find((c) => c.nom === row.cli);
    try {
      await addEvento({ fecha, tipos: ["collect_money"], cliente_id: cl?.id ?? null, nota: `Promise: ${row.cli} ${fmt(row.saldo)}` });
      alert(t("Promise saved to calendar"));
    } catch (e) {
      alert("Error: " + (e instanceof Error ? e.message : String(e)));
    }
  };

  return (
    <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
      <div className="px-4 pt-4 pb-3 flex items-center justify-between border-b border-border">
        <div>
          <div className="text-sm font-bold text-card-foreground">{t("Collections")}</div>
          <div className="text-[10px] text-muted-foreground">
            {fmt(totalOut)} {t("outstanding")} · {porCliente.length} {t(porCliente.length === 1 ? "client" : "clients")}
          </div>
        </div>
        {numVencidos > 0 && (
          <div className="text-xs font-bold px-2.5 py-1 rounded-full bg-red-50 text-red-700">
            {numVencidos} {t("overdue")}
          </div>
        )}
      </div>
      {porCliente.length === 0 ? (
        <Empty text={`${t("No pending balances")} 🎉`} />
      ) : (
        <>
          {porCliente.slice(0, 6).map((row) => {
            const promesa = promesaDe(row.cli);
            const vencido = row.oldest > 30;
            const nums = [...row.nums].sort((a, b) => a - b).slice(0, 3).map((n) => `#${n}`).join(", ");
            return (
              <div key={row.cli} className="flex items-center gap-2.5 px-4 py-2.5 border-b border-border last:border-b-0">
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-bold text-card-foreground leading-tight break-words">{row.cli}</div>
                  <div className={`text-[10px] leading-tight mt-0.5 ${vencido ? "text-red-600 font-semibold" : "text-muted-foreground"}`}>
                    {fmt(row.saldo)} · {row.oldest}d{vencido ? "" : ` — ${t("current")}`} — {nums}
                    {row.nums.length > 3 ? ` +${row.nums.length - 3}` : ""}
                  </div>
                  {promesa && <div className="text-[10px] text-green-700 font-semibold mt-0.5">🤝 {t("Promised")} {fdate(promesa)}</div>}
                </div>
                <button
                  onClick={() => remind(row)}
                  title={t("Remind")}
                  className="w-9 h-9 rounded-xl border border-border bg-secondary flex items-center justify-center text-base shrink-0 active:scale-95 transition-transform"
                >
                  💬
                </button>
                {!readOnly && (
                  <button
                    onClick={() => promise(row)}
                    title={t("Promise")}
                    className="w-9 h-9 rounded-xl border border-border bg-secondary flex items-center justify-center text-base shrink-0 active:scale-95 transition-transform"
                  >
                    🤝
                  </button>
                )}
              </div>
            );
          })}
          <button
            onClick={() => router.push("/reportes/facturas-pendientes")}
            className="w-full py-2.5 text-xs font-bold text-primary border-t border-border active:bg-muted"
          >
            {t("Aging report")} →
          </button>
        </>
      )}
    </div>
  );
};

// ══════════════════════════════════════════════════════════════════
// Today's Route (2026-07-27): las visitas de HOY del calendario como ruta
// accionable — que hacer en cada parada (cobrar el saldo real, entregar
// ordenes abiertas, tomar pedido) + check-in que marca la visita hecha.
// ══════════════════════════════════════════════════════════════════
const RutaHoyCard = () => {
  const { eventosCalendario, clientes, facturas, ordenes, updateEvento, readOnly } = useData();
  const { t } = useLang();
  const hoy = today();

  const paradas = eventosCalendario.filter((e) => e.fecha === hoy && e.tipos.some((tp) => tp !== "delivery"));

  const saldoCliente = (nom?: string) =>
    nom ? facturas.filter((f) => f.cli === nom && f.estado !== "Paid").reduce((a, f) => a + saldoDeFactura(f), 0) : 0;

  const checkIn = async (e: EventoCalendario) => {
    try {
      await updateEvento(e.id, { fecha: e.fecha, tipos: e.tipos, cliente_id: e.cliente_id, nota: e.nota, completado: !e.completado });
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
      <div className="px-4 pt-4 pb-3 flex items-center justify-between border-b border-border">
        <div>
          <div className="text-sm font-bold text-card-foreground">{t("Today's Route")}</div>
          <div className="text-[10px] text-muted-foreground">
            {paradas.length} {t(paradas.length === 1 ? "stop" : "stops")} · {fdate(hoy)}
          </div>
        </div>
      </div>
      {paradas.length === 0 ? (
        <Empty text={t("No visits scheduled today")} />
      ) : (
        paradas.map((e, i) => {
          const cl = clientes.find((c) => c.id === e.cliente_id);
          const saldo = saldoCliente(cl?.nom);
          // Ordenes abiertas del cliente (cli puede ser nombre o id segun la epoca)
          const ordenesAbiertas = cl
            ? ordenes.filter((o) => (o.cli === cl.nom || o.cli === cl.id) && o.estado !== "Completed")
            : [];
          const dir = [cl?.dir, cl?.ciudad].filter(Boolean).join(", ");
          const acciones: string[] = [];
          if (e.tipos.includes("collect_money")) acciones.push(`💰 ${t("Collect")}${saldo > 0.005 ? ` ${fmt(saldo)}` : ""}`);
          for (const o of ordenesAbiertas.slice(0, 2)) acciones.push(`🚚 ${t("Deliver")} #${o.num}`);
          if (e.tipos.includes("order_request")) acciones.push(`📋 ${t("Take order")}`);
          if (e.tipos.includes("visit") && acciones.length === 0) acciones.push(`👋 ${t("Visit")}`);
          return (
            <div key={e.id} className={`flex items-start gap-3 px-4 py-2.5 border-b border-border last:border-b-0 ${e.completado ? "opacity-55" : ""}`}>
              <div className="w-7 h-7 rounded-full bg-secondary flex items-center justify-center text-[11px] font-extrabold shrink-0 mt-0.5" style={{ color: "var(--primary)" }}>
                {i + 1}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-bold text-card-foreground leading-tight break-words">{cl?.nom || e.nota || "—"}</div>
                {dir && (
                  <a
                    href={`https://maps.google.com/?q=${encodeURIComponent(`${dir}${cl?.estado_dir ? ", " + cl.estado_dir : ""}`)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[10px] text-muted-foreground underline decoration-dotted"
                  >
                    📍 {dir}
                  </a>
                )}
                {acciones.length > 0 && (
                  <div className="text-[10px] text-green-700 font-semibold mt-0.5 leading-snug">{acciones.join(" · ")}</div>
                )}
                {e.nota && cl && <div className="text-[10px] text-muted-foreground italic mt-0.5">{e.nota}</div>}
              </div>
              {!readOnly && (
                <button
                  onClick={() => checkIn(e)}
                  title={e.completado ? t("Visited") : t("Check in")}
                  className={`w-8 h-8 rounded-lg border flex items-center justify-center text-sm font-bold shrink-0 transition-colors ${
                    e.completado ? "bg-primary text-primary-foreground border-primary" : "bg-card text-muted-foreground border-border"
                  }`}
                >
                  ✓
                </button>
              )}
            </div>
          );
        })
      )}
    </div>
  );
};

// ══════════════════════════════════════════════════════════════════
// Reorder por vendor (2026-12-22, reemplaza al Smart Reorder de 30 dias).
// Demanda = vendido (facturas) + faltante (Missing Stock) en el periodo
// elegido. Promedio mensual × meses a cubrir (minimo: el `min` del producto)
// − disponible (stock − reservado) = lo que hay que pedir. Cada producto cae
// con su vendor principal, o en "No vendor". La orden se comparte como texto;
// la compra se registra en Purchases cuando llega la mercancia.
// ══════════════════════════════════════════════════════════════════
interface LineaReorder {
  p: Producto;
  vendido: number;
  faltante: number;
  porMes: number;
  disponible: number;
  sugerido: number;
  costo: number;
  /** Vendor principal (null = sin vendor asignado). */
  vendorId: string | null;
  /** Todos los vendors del producto, principal primero. */
  vendorIds: string[];
}

const REORDER_PERIODOS = [
  { m: 1, label: "1M" },
  { m: 2, label: "2M" },
  { m: 3, label: "3M" },
  { m: 6, label: "6M" },
  { m: 12, label: "1Y" },
];
const REORDER_CUBRIR = [
  { m: 0.5, label: "2 wk" },
  { m: 1, label: "1 mo" },
  { m: 2, label: "2 mo" },
  { m: 3, label: "3 mo" },
];

const calcReorderVendors = (
  productos: Producto[],
  facturas: Factura[],
  faltantes: Faltante[],
  almacenes: Almacen[],
  productoVendors: ProductoVendor[],
  meses: number,
  cubrir: number
): LineaReorder[] => {
  const d = new Date();
  d.setMonth(d.getMonth() - meses);
  const desde = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const ventaSku: Record<string, number> = {};
  const ventaNom: Record<string, number> = {};
  for (const f of facturas) {
    if ((f.fecha || "") < desde) continue;
    for (const l of f.lineas || []) {
      const qty = Number(l.qty) || 0;
      if (l.sku) {
        const key = `${l.sku.trim().toLowerCase()}|${l.almacen || "palmhills"}`;
        ventaSku[key] = (ventaSku[key] || 0) + qty;
      }
      ventaNom[l.prodNom] = (ventaNom[l.prodNom] || 0) + qty;
    }
  }
  const faltProd: Record<string, number> = {};
  for (const ft of faltantes) {
    if ((ft.fecha || "") < desde || !ft.prod_id) continue;
    faltProd[ft.prod_id] = (faltProd[ft.prod_id] || 0) + (Number(ft.qty) || 0);
  }
  const pvPorProd = new Map<string, ProductoVendor[]>();
  for (const pv of productoVendors) {
    const arr = pvPorProd.get(pv.producto_id) || [];
    arr.push(pv);
    pvPorProd.set(pv.producto_id, arr);
  }

  const out: LineaReorder[] = [];
  for (const p of productos) {
    if (!almacenInfo(almacenes, p.almacen || almacenPrincipal(almacenes)).lleva_stock) continue;
    const key = `${(p.sku || "").trim().toLowerCase()}|${p.almacen || "palmhills"}`;
    const vendido = (p.sku ? ventaSku[key] : undefined) ?? ventaNom[p.nom] ?? 0;
    const faltante = faltProd[p.id] || 0;
    const total = vendido + faltante;
    if (total <= 0) continue; // sin movimiento en el periodo: no se repone
    const porMes = total / meses;
    const disponible = (Number(p.stock) || 0) - (Number(p.reservado) || 0);
    const objetivo = Math.max(Math.ceil(porMes * cubrir), Number(p.min || 0));
    const sugerido = objetivo - disponible;
    if (sugerido <= 0) continue;
    const pvs = [...(pvPorProd.get(p.id) || [])].sort((a, b) => Number(b.principal) - Number(a.principal));
    const principal = pvs[0] || null;
    out.push({
      p,
      vendido,
      faltante,
      porMes,
      disponible,
      sugerido,
      costo: Number(principal?.ultimo_costo ?? p.costo) || 0,
      vendorId: principal?.vendor_id || null,
      vendorIds: pvs.map((x) => x.vendor_id),
    });
  }
  return out.sort((a, b) => a.p.nom.localeCompare(b.p.nom, "en"));
};

const iniciales = (nombre: string) =>
  nombre
    .split(/[\s&]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

const SegPills = <T extends number>({ opciones, valor, onChange }: { opciones: { m: T; label: string }[]; valor: T; onChange: (v: T) => void }) => (
  <div className="flex bg-muted rounded-xl p-1 gap-0.5 mb-3">
    {opciones.map((o) => (
      <button
        key={o.label}
        onClick={() => onChange(o.m)}
        className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${valor === o.m ? "bg-card text-card-foreground shadow-sm" : "text-muted-foreground"}`}
      >
        {o.label}
      </button>
    ))}
  </div>
);

const SIN_VENDOR = "__none__";

const ReorderModal = ({ onClose, vendorInicial }: { onClose: () => void; vendorInicial?: string | null }) => {
  const { productos, facturas, faltantes, almacenes, empresa, vendors, productoVendors, setProductoVendor, readOnly } = useData();
  const { t } = useLang();
  const [meses, setMeses] = useState(3);
  const [cubrir, setCubrir] = useState(1);
  const [abierto, setAbierto] = useState<string | null>(vendorInicial ?? null);
  const [qtys, setQtys] = useState<Record<string, number>>({});
  // Mover un producto a otro de sus vendors solo para esta orden (no cambia el principal)
  const [movido, setMovido] = useState<Record<string, string>>({});

  const lineas = useMemo(
    () => calcReorderVendors(productos, facturas, faltantes, almacenes, productoVendors, meses, cubrir),
    [productos, facturas, faltantes, almacenes, productoVendors, meses, cubrir]
  );
  // Al cambiar el periodo o la cobertura, las cantidades vuelven a la sugerencia
  useEffect(() => setQtys({}), [meses, cubrir]);

  const vendorDe = (l: LineaReorder) => movido[l.p.id] ?? l.vendorId ?? SIN_VENDOR;
  const qtyDe = (l: LineaReorder) => qtys[l.p.id] ?? l.sugerido;

  const grupos = useMemo(() => {
    const map = new Map<string, LineaReorder[]>();
    for (const l of lineas) {
      const k = vendorDe(l);
      map.set(k, [...(map.get(k) || []), l]);
    }
    const resumen = (k: string, ls: LineaReorder[]) => ({
      k,
      lineas: ls,
      unidades: ls.reduce((a, l) => a + qtyDe(l), 0),
      monto: ls.reduce((a, l) => a + qtyDe(l) * l.costo, 0),
    });
    const conVendor = vendors.filter((v) => map.has(v.id)).map((v) => resumen(v.id, map.get(v.id)!));
    conVendor.sort((a, b) => b.monto - a.monto);
    return { conVendor, sinVendor: map.has(SIN_VENDOR) ? resumen(SIN_VENDOR, map.get(SIN_VENDOR)!) : null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineas, vendors, movido, qtys]);

  const vendorNombre = (id: string) => (id === SIN_VENDOR ? t("No vendor assigned") : vendors.find((v) => v.id === id)?.nombre || "?");
  const grupoAbierto = abierto ? (abierto === SIN_VENDOR ? grupos.sinVendor : grupos.conVendor.find((g) => g.k === abierto)) : null;
  const vendorAbierto = abierto && abierto !== SIN_VENDOR ? vendors.find((v) => v.id === abierto) : null;

  const compartir = async () => {
    if (!grupoAbierto || !vendorAbierto) return;
    const conQty = grupoAbierto.lineas.filter((l) => qtyDe(l) > 0);
    if (!conQty.length) return;
    const lineasTxt = conQty.map((l) => `• ${l.p.sku ? l.p.sku + " — " : ""}${l.p.nom.toUpperCase()} × ${qtyDe(l)}`);
    const texto = `${t("Purchase order")} — ${empresa.nombre} — ${fdate(today())}\n${t("To")}: ${vendorAbierto.nombre}\n\n${lineasTxt.join("\n")}`;
    try {
      if (navigator.share) {
        await navigator.share({ text: texto });
        return;
      }
      throw new Error("no share");
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      try {
        await navigator.clipboard.writeText(texto);
        alert(t("Order copied — paste it to your supplier"));
      } catch {
        alert(texto);
      }
    }
  };

  const asignar = async (prodId: string, vendorId: string) => {
    try {
      await setProductoVendor(prodId, vendorId, true);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const Avatar = ({ k }: { k: string }) => (
    <div
      className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${
        k === SIN_VENDOR ? "bg-amber-50 text-amber-700" : "bg-secondary text-primary"
      }`}
    >
      {k === SIN_VENDOR ? "?" : iniciales(vendorNombre(k))}
    </div>
  );

  return (
    <Modal title={grupoAbierto ? vendorNombre(grupoAbierto.k) : `📦 ${t("Reorder")}`} onClose={onClose}>
      {!grupoAbierto ? (
        <>
          <div className="text-[11px] text-muted-foreground mb-3 -mt-2">{t("Sales + missing stock, minus what you have on hand")}</div>
          <div className="text-[11px] font-bold text-muted-foreground mb-1.5">{t("Average based on")}</div>
          <SegPills opciones={REORDER_PERIODOS} valor={meses} onChange={setMeses} />
          <div className="text-[11px] font-bold text-muted-foreground mb-1.5">{t("Order enough for")}</div>
          <SegPills opciones={REORDER_CUBRIR} valor={cubrir} onChange={setCubrir} />
          {lineas.length === 0 ? (
            <Empty text={`${t("No products need reordering")} 🎉`} />
          ) : (
            <div className="border border-border rounded-3xl overflow-hidden">
              {[...grupos.conVendor, ...(grupos.sinVendor ? [grupos.sinVendor] : [])].map((g) => (
                <button
                  key={g.k}
                  onClick={() => setAbierto(g.k)}
                  className="w-full flex items-center gap-3 px-4 py-3 border-b border-border last:border-b-0 bg-card text-left active:bg-muted"
                >
                  <Avatar k={g.k} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-bold text-card-foreground break-words leading-tight">{vendorNombre(g.k)}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {g.k === SIN_VENDOR
                        ? `${g.lineas.length} ${t(g.lineas.length === 1 ? "product needs a vendor" : "products need a vendor")}`
                        : `${g.lineas.length} ${t(g.lineas.length === 1 ? "product" : "products")} · ${g.unidades} ${t("units")}`}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {g.k === SIN_VENDOR ? (
                      <div className="text-sm font-bold text-destructive">{t("Assign")} ›</div>
                    ) : (
                      <div className="text-sm font-bold text-card-foreground tabular-nums">{fmt0(g.monto)} ›</div>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
          <p className="text-[11px] text-muted-foreground mt-3">
            {t("Order = monthly average × months to cover (at least the product's minimum) − available stock. Amounts at last cost.")}
          </p>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between mb-3 -mt-2">
            <button
              onClick={() => setAbierto(null)}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-card border border-border text-[13px] font-medium text-primary"
            >
              ‹ {t("All vendors")}
            </button>
            <span className="text-[11px] text-muted-foreground">
              {REORDER_PERIODOS.find((x) => x.m === meses)?.label} · {t("cover")} {REORDER_CUBRIR.find((x) => x.m === cubrir)?.label}
            </span>
          </div>
          {vendorAbierto && (vendorAbierto.contacto || vendorAbierto.telefono) && (
            <div className="text-xs text-muted-foreground mb-2">{[vendorAbierto.contacto, vendorAbierto.telefono].filter(Boolean).join(" · ")}</div>
          )}
          <div className="border border-border rounded-3xl overflow-hidden mb-3">
            {grupoAbierto.lineas.map((l, i) => {
              const q = qtyDe(l);
              const otros = l.vendorIds.filter((id) => id !== vendorDe(l));
              return (
                <div key={l.p.id} className={`px-3.5 py-2.5 ${i > 0 ? "border-t border-border" : ""} ${q === 0 ? "opacity-50" : ""}`}>
                  <div className="flex items-start gap-2.5">
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-bold text-card-foreground uppercase break-words leading-tight">{l.p.nom}</div>
                      <div className="text-[10.5px] text-muted-foreground mt-0.5 leading-snug">
                        {l.p.sku && <span className="font-mono">{l.p.sku} · </span>}
                        {t("sold")} {l.vendido}
                        {l.faltante > 0 && <span className="text-amber-700"> + {t("missing")} {l.faltante}</span>} → {Math.round(l.porMes * 10) / 10}
                        {t("/mo")} · {t("available")} {l.disponible}
                      </div>
                    </div>
                    <div className="flex items-center border border-border rounded-lg overflow-hidden shrink-0">
                      <button onClick={() => setQtys((p) => ({ ...p, [l.p.id]: Math.max(0, q - 1) }))} className="w-8 h-8 text-primary font-bold">
                        −
                      </button>
                      <input
                        value={q}
                        inputMode="numeric"
                        onChange={(e) => setQtys((p) => ({ ...p, [l.p.id]: Math.max(0, parseInt(e.target.value.replace(/\D/g, "")) || 0) }))}
                        className="w-11 h-8 text-center text-base font-bold tabular-nums bg-transparent border-x border-border outline-none"
                      />
                      <button onClick={() => setQtys((p) => ({ ...p, [l.p.id]: q + 1 }))} className="w-8 h-8 text-primary font-bold">
                        +
                      </button>
                    </div>
                  </div>
                  {grupoAbierto.k === SIN_VENDOR && !readOnly && (
                    <select
                      value=""
                      onChange={(e) => e.target.value && asignar(l.p.id, e.target.value)}
                      className="mt-2 w-full px-2.5 py-1.5 rounded-lg border border-input bg-card text-base text-card-foreground"
                    >
                      <option value="">{t("Assign vendor…")}</option>
                      {vendors.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.nombre}
                        </option>
                      ))}
                    </select>
                  )}
                  {grupoAbierto.k !== SIN_VENDOR && otros.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {otros.map((id) => (
                        <button
                          key={id}
                          onClick={() => setMovido((p) => ({ ...p, [l.p.id]: id }))}
                          className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-muted text-muted-foreground"
                        >
                          ⇄ {t("Move to")} {vendorNombre(id)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {grupoAbierto.k !== SIN_VENDOR && (
            <>
              <div className="flex justify-between items-center text-sm font-bold px-1 mb-3">
                <span>
                  {grupoAbierto.lineas.filter((l) => qtyDe(l) > 0).length} {t("items")} · {grupoAbierto.unidades} {t("units")}
                </span>
                <span className="tabular-nums">{fmt(grupoAbierto.monto)}</span>
              </div>
              <button
                onClick={compartir}
                disabled={!grupoAbierto.unidades}
                className={`w-full px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
              >
                {t("Share order with")} {vendorNombre(grupoAbierto.k)}
              </button>
            </>
          )}
          {grupoAbierto.k === SIN_VENDOR && (
            <p className="text-[11px] text-muted-foreground">{t("Pick a vendor for each product: it's saved, and the product moves to that vendor's order.")}</p>
          )}
        </>
      )}
    </Modal>
  );
};

// Widget resumen de Reorder para el Home: solo el conteo + acceso al modal
const ReorderCard = ({ onOpen }: { onOpen: () => void }) => {
  const { productos, almacenes } = useData();
  const { t } = useLang();
  const bajos = useMemo(
    () => productos.filter((p) => almacenInfo(almacenes, p.almacen || almacenPrincipal(almacenes)).lleva_stock && Number(p.stock) <= Number(p.min || 5)).length,
    [productos, almacenes]
  );
  return (
    <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
      <button onClick={onOpen} className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-muted transition-colors">
        <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0 ${bajos > 0 ? "bg-red-50" : "bg-secondary"}`}>📦</div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-bold text-card-foreground">{t("Suggested Purchase")}</div>
          <div className={`text-[10px] mt-0.5 ${bajos > 0 ? "text-red-600 font-semibold" : "text-muted-foreground"}`}>
            {bajos > 0 ? `${bajos} ${t(bajos === 1 ? "product below minimum" : "products below minimum")}` : `${t("No products need reordering")} 🎉`}
          </div>
        </div>
        <span className="text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0" style={{ background: "var(--secondary)", color: "var(--primary)" }}>
          {t("Reorder")}
        </span>
      </button>
    </div>
  );
};

// ── Configuracion de widgets del Home (2026-07-27) ──
// Orden y visibilidad por dispositivo (localStorage), editable con el
// "widget editor" del Home. IDs nuevos se agregan a WIDGET_ORDER_DEFAULT y
// aparecen automaticamente al final para usuarios con config guardada vieja.
const WIDGET_ORDER_DEFAULT = [
  "briefing",
  "goal",
  "stats",
  "todos",
  "collections",
  "route",
  "topprod",
  "topcli",
  "reorder",
  "activity",
  "remitos",
];

interface WidgetsCfg {
  order: string[];
  hidden: string[];
}

const loadWidgetsCfg = (): WidgetsCfg => {
  const def: WidgetsCfg = { order: [...WIDGET_ORDER_DEFAULT], hidden: [] };
  if (typeof window === "undefined") return def;
  try {
    const raw = localStorage.getItem("ph_widgets_v1");
    if (!raw) return def;
    const cfg = JSON.parse(raw) as Partial<WidgetsCfg>;
    const order = (cfg.order || []).filter((id) => WIDGET_ORDER_DEFAULT.includes(id));
    for (const id of WIDGET_ORDER_DEFAULT) if (!order.includes(id)) order.push(id);
    const hidden = (cfg.hidden || []).filter((id) => WIDGET_ORDER_DEFAULT.includes(id));
    return { order, hidden };
  } catch {
    return def;
  }
};

const Dashboard = () => {
  const { facturas, clientes, productos, logs, readOnly, remitos, marcarRemitoEnviado, todos, toggleTodo, almacenes } = useData();
  const supabase = useMemo(() => createClient(), []);
  const [meta, setMeta] = useState(() => {
    if (typeof window === "undefined") return 0;
    return Number(localStorage.getItem(`ph_meta_${mesActualKey()}`) || 0);
  });
  const [editMeta, setEditMeta] = useState(false);
  const [metaInp, setMetaInp] = useState("");

  // Correo fijo al que se envian los remitos (tabla config, compartido entre
  // dispositivos). Se ajusta desde la propia tarjeta de remitos pendientes.
  const [remitoEmail, setRemitoEmail] = useState("");
  const [editRemitoEmail, setEditRemitoEmail] = useState(false);
  const [remitoEmailInp, setRemitoEmailInp] = useState("");
  const [savingRemitoEmail, setSavingRemitoEmail] = useState(false);

  useEffect(() => {
    supabase
      .from("config")
      .select("value")
      .eq("key", "remito_email")
      .maybeSingle()
      .then(({ data }) => setRemitoEmail(data?.value || ""), () => {});
    // El sales goal vive en la tabla config (compartido entre dispositivos y
    // sobrevive reinstalar la PWA); localStorage queda solo como cache local.
    supabase
      .from("config")
      .select("value")
      .eq("key", `meta_${mesActualKey()}`)
      .maybeSingle()
      .then(({ data }) => {
        const v = Number(data?.value || 0);
        if (v > 0) {
          setMeta(v);
          localStorage.setItem(`ph_meta_${mesActualKey()}`, String(v));
        }
      }, () => {});
  }, [supabase]);

  const saveRemitoEmail = async () => {
    const v = remitoEmailInp.trim();
    setSavingRemitoEmail(true);
    const { error } = await supabase.from("config").upsert({ key: "remito_email", value: v });
    setSavingRemitoEmail(false);
    if (error) {
      alert("Could not save the email: " + error.message);
      return;
    }
    setRemitoEmail(v);
    setEditRemitoEmail(false);
  };


  const facturasDelMes = useMemo(
    () => facturas.filter((f) => (f.fecha || "").slice(0, 7) === mesActualKey()),
    [facturas]
  );

  const totalVentas = useMemo(
    () => facturasDelMes.reduce((sum, f) => sum + Number(f.total), 0),
    [facturasDelMes]
  );
  const lowStock = useMemo(
    // Solo cuentan los almacenes que trackean stock en vivo (lleva_stock)
    () => productos.filter((p) => almacenInfo(almacenes, p.almacen || almacenPrincipal(almacenes)).lleva_stock && Number(p.stock) <= Number(p.min || 5)).length,
    [productos, almacenes]
  );
  const pct = meta > 0 ? Math.min(100, Math.round((totalVentas / meta) * 100)) : 0;

  // ── Pronostico de ventas del mes (2026-08-01) ──
  // Ritmo = vendido / dias transcurridos; proyeccion = ritmo x dias del mes.
  // Dias NATURALES (no habiles) — criterio elegido explicitamente por el
  // usuario. Los primeros dias del mes el numero es ruido puro (una sola
  // factura grande proyecta el mes entero), asi que hasta el dia 3 se muestra
  // como "estimado temprano" en vez de dar un veredicto de cumplimiento.
  const pronostico = useMemo(() => {
    const hoy = new Date();
    const diasMes = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate();
    const diaActual = hoy.getDate();
    const diasRestantes = diasMes - diaActual;
    const ritmo = totalVentas / diaActual;
    const proyeccion = ritmo * diasMes;
    // Ritmo que haria falta en los dias que quedan para llegar a la meta. El
    // ultimo dia del mes ya no queda margen, ahi deja de tener sentido.
    const ritmoNecesario = diasRestantes > 0 ? Math.max(0, meta - totalVentas) / diasRestantes : 0;
    return {
      diasMes,
      diaActual,
      diasRestantes,
      ritmo,
      proyeccion,
      ritmoNecesario,
      diferencia: proyeccion - meta,
      temprano: diaActual <= 3,
    };
  }, [totalVentas, meta]);

  const statusLabel =
    pct >= 100 ? "Goal reached!" : pct >= 70 ? "Almost there!" : pct >= 40 ? "On track" : "Getting started";

  const saveMeta = async () => {
    const v = Number(metaInp);
    if (!v) return;
    localStorage.setItem(`ph_meta_${mesActualKey()}`, String(v));
    setMeta(v);
    setEditMeta(false);
    const { error } = await supabase
      .from("config")
      .upsert({ key: `meta_${mesActualKey()}`, value: String(v) });
    if (error) console.error("[v0] Error guardando meta en config:", error.message);
  };


  const top15 = useMemo(() => {
    const hace3meses = new Date();
    hace3meses.setMonth(hace3meses.getMonth() - 3);
    return calcTopProductos(facturas, hace3meses.toISOString().slice(0, 10));
  }, [facturas]);

  // ── Widget editor (2026-07-27): el Home es una lista de widgets con orden
  // y visibilidad configurables. `tr` (no `t`) para no chocar con el `t` de
  // todos.map de abajo.
  const { t: tr } = useLang();
  const [widgetsCfg, setWidgetsCfg] = useState<WidgetsCfg>(loadWidgetsCfg);
  const [editWidgets, setEditWidgets] = useState(false);
  const [showReorder, setShowReorder] = useState(false);

  const saveWidgetsCfg = (cfg: WidgetsCfg) => {
    setWidgetsCfg(cfg);
    try {
      localStorage.setItem("ph_widgets_v1", JSON.stringify(cfg));
    } catch { /* storage no disponible */ }
  };
  // Los widgets navegan entre tabs con un evento propio que AppContent escucha
  // (Dashboard no recibe setTab como prop).
  const goTab = (id: string) => window.dispatchEvent(new CustomEvent("ph:goto-tab", { detail: id }));
  const moveWidget = (id: string, dir: -1 | 1) => {
    const visibles = widgetsCfg.order.filter((w) => !widgetsCfg.hidden.includes(w));
    const target = visibles[visibles.indexOf(id) + dir];
    if (!target) return;
    const order = [...widgetsCfg.order];
    const a = order.indexOf(id);
    const b = order.indexOf(target);
    [order[a], order[b]] = [order[b], order[a]];
    saveWidgetsCfg({ ...widgetsCfg, order });
  };
  const toggleWidget = (id: string, hide: boolean) => {
    saveWidgetsCfg({
      ...widgetsCfg,
      hidden: hide ? [...widgetsCfg.hidden, id] : widgetsCfg.hidden.filter((w) => w !== id),
    });
  };

  const goalWidget = (
      <div className="rounded-3xl p-5 mb-3 text-white shadow-sm bg-gradient-to-br from-[#82a175] via-primary to-[#3c5536]">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-white/75">
              {tr("Sales goal")} · {mesActualNombre()}
            </div>
            {meta > 0 && (
              <div className="text-xs text-white/70 mt-0.5">
                {tr(statusLabel)}
              </div>
            )}
          </div>
          {!readOnly && (
            <button
              className="rounded-full px-3 py-1.5 text-xs font-bold bg-white/20 hover:bg-white/30 transition-colors"
              onClick={() => {
                setMetaInp(meta ? String(meta) : "");
                setEditMeta(true);
              }}
            >
              {meta > 0 ? tr("Change") : tr("+ Set goal")}
            </button>
          )}
        </div>
        {meta > 0 ? (
          <>
            <div className="flex justify-between items-baseline mb-2.5">
              <div>
                <span className="text-2xl font-extrabold tracking-tight">{fmt(totalVentas)}</span>
                <span className="text-sm text-white/70 ml-1">{tr("of")} {fmt(meta)}</span>
              </div>
              <span className="text-base font-extrabold bg-white/20 px-2.5 py-1 rounded-full">
                {pct}%
              </span>
            </div>
            <div className="bg-white/25 rounded-full h-2.5 overflow-hidden mb-1.5">
              <div
                className="h-full rounded-full bg-white transition-all duration-500"
                style={{ width: `${pct}%`, minWidth: pct > 0 ? 4 : 0 }}
              />
            </div>
            {pct < 100 && (
              <div className="text-xs text-white/75 text-right">
                {tr("Remaining")} <strong className="text-white">{fmt(meta - totalVentas)}</strong>
              </div>
            )}

            {/* Pronostico: ritmo actual + proyeccion de cierre + veredicto */}
            <div className="mt-4 pt-3.5 border-t border-white/20">
              <div className="flex">
                <div className="flex-1 pr-3.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-white/65 mb-1">
                    {tr("Pace")}
                  </div>
                  <div className="text-[17px] font-extrabold tracking-tight tabular-nums">
                    {fmt0(pronostico.ritmo)}
                    <span className="text-[11px] font-bold text-white/65"> /{tr("day")}</span>
                  </div>
                </div>
                <div className="flex-1 pl-3.5 border-l border-white/20">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-white/65 mb-1">
                    {tr("Forecast")}
                  </div>
                  <div className="text-[17px] font-extrabold tracking-tight tabular-nums">
                    {fmt0(pronostico.proyeccion)}
                  </div>
                </div>
              </div>
              <div className="inline-flex items-center gap-1.5 mt-2 text-[11.5px] font-extrabold px-2.5 py-1 rounded-full bg-white/[0.16]">
                {pronostico.temprano ? (
                  <span className="text-white/85">
                    ◷ {tr("Early estimate")} · {tr("day")} {pronostico.diaActual} {tr("of")} {pronostico.diasMes}
                  </span>
                ) : pronostico.diferencia >= 0 ? (
                  <span className="text-[#d5f5b8]">
                    ✓ {fmt0(pronostico.diferencia)} {tr("over goal")} · {tr("on pace")}
                  </span>
                ) : (
                  <span className="text-[#ffd9a3]">
                    ⚠ {fmt0(-pronostico.diferencia)} {tr("short")}
                    {pronostico.diasRestantes > 0 && (
                      <> · {tr("need")} {fmt0(pronostico.ritmoNecesario)}/{tr("day")}</>
                    )}
                  </span>
                )}
              </div>
            </div>
          </>
        ) : (
          <p className="text-sm text-white/80 text-center py-2">{tr('Tap "+ Set goal" for your target')}</p>
        )}
      </div>
  );

  const statsWidget = (
      <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3.5">
        {[
          { icon: "💵", tint: "bg-primary/15", label: "Sales this month", val: fmt(totalVentas), warn: false },
          { icon: "🧾", tint: "bg-accent/20", label: "Invoices", val: facturas.length, warn: false },
          { icon: "👥", tint: "bg-primary/10", label: "Clients", val: clientes.length, warn: false },
          { icon: "📦", tint: "bg-red-50", label: "Low stock", val: lowStock, warn: lowStock > 0 },
        ].map((row) => (
          <div key={row.label} className="flex items-center gap-3 px-4 py-3 border-b border-border last:border-b-0">
            <div className={`w-9 h-9 rounded-xl ${row.tint} flex items-center justify-center text-base shrink-0`}>{row.icon}</div>
            <div className="flex-1 text-sm font-semibold text-card-foreground">{tr(row.label)}</div>
            <div className={`text-base font-extrabold tabular-nums ${row.warn ? "text-destructive" : "text-card-foreground"}`}>{row.val}</div>
          </div>
        ))}
      </div>
  );

  const todosWidget = todos.length > 0 ? (
        <div className="bg-card rounded-3xl p-3.5 mb-3 border border-border">
          <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
            {tr("To-do")} · {todos.length} {tr("pending")}
          </div>
          {todos.map((t) => (
            <div key={t.id} className="flex items-start gap-3 py-2.5 border-b border-border last:border-b-0">
              <button
                onClick={() => { if (!readOnly) toggleTodo(t.id); }}
                disabled={readOnly}
                className="w-5 h-5 rounded border-2 border-muted-foreground mt-0.5 shrink-0 hover:border-primary transition-colors flex items-center justify-center disabled:opacity-40 disabled:hover:border-muted-foreground"
                title={readOnly ? "View only" : "Mark done"}
              />
              <div className="flex-1 min-w-0">
                <div className="text-sm text-card-foreground">{t.texto}</div>
                {t.cliente_nom && <div className="text-xs text-muted-foreground mt-0.5">{t.cliente_nom}</div>}
              </div>
            </div>
          ))}
        </div>
  ) : null;

  // ── TOP PRODUCTS (tabla zebra tipo documento, 2026-07-27) ──
  const topProductosWidget = (
      <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
        <div className="px-4 pt-4 pb-3 flex items-center justify-between border-b border-border">
          <div>
            <div className="text-sm font-bold text-card-foreground">{tr("Top Products")}</div>
            <div className="text-[10px] text-muted-foreground">{tr("Last 3 months · by revenue")}</div>
          </div>
          <div className="text-xs font-bold px-2.5 py-1 rounded-full" style={{ background: "var(--secondary)", color: "var(--primary)" }}>
            🏆 Top {Math.min(top15.length, 15)}
          </div>
        </div>

        {top15.length === 0 ? (
          <Empty text={tr("No invoices yet")} />
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground">
                <th className="pt-2.5 pb-2 pl-4 border-b-2 border-foreground" />
                <th className="pt-2.5 pb-2 px-2 text-left border-b-2 border-foreground">{tr("Product")}</th>
                <th className="pt-2.5 pb-2 px-2 text-right border-b-2 border-foreground">{tr("Qty")}</th>
                <th className="pt-2.5 pb-2 pl-2 pr-4 text-right border-b-2 border-foreground">{tr("Revenue")}</th>
              </tr>
            </thead>
            <tbody>
              {top15.map((p, i) => {
                // Top 3 con medalla de color del tema: dorado / verde / gris.
                // Se destacan con un lavado del color de su medalla de fondo,
                // foto mas grande con anillo y monto mas grande; la zebra
                // corre solo del 4to en adelante.
                const dot = i < 3 ? ["var(--accent)", "var(--primary)", "var(--muted-foreground)"][i] : null;
                const prod = productos.find((pr) => (p.sku && pr.sku === p.sku) || pr.nom === p.nom);
                return (
                  <tr
                    key={p.sku || p.nom}
                    className={!dot && (i - 3) % 2 === 1 ? "bg-secondary/40" : ""}
                    style={dot ? { background: `color-mix(in srgb, ${dot} 8%, transparent)` } : undefined}
                  >
                    <td className="py-2.5 pl-4 pr-1 align-middle w-9 text-center">
                      {dot ? (
                        <span
                          className="w-5 h-5 rounded-full inline-flex items-center justify-center text-[10px] font-extrabold text-white"
                          style={{ background: dot }}
                        >
                          {i + 1}
                        </span>
                      ) : (
                        <span className="text-[11px] font-extrabold text-muted-foreground tabular-nums">{i + 1}</span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 align-middle">
                      <div className="flex items-center gap-2.5">
                        {/* Marco gris uniforme y mismo tamano para todas las
                            fotos (el anillo de color y el tamano diferenciado
                            del top 3 se probaron y el usuario los quito) */}
                        <div
                          className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-secondary border-2 border-muted-foreground/30 flex items-center justify-center"
                        >
                          {prod?.foto ? (
                            <img src={prod.foto} alt={p.nom} className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-sm">📦</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className={`text-xs ${dot ? "font-bold" : "font-semibold"} text-card-foreground uppercase break-words leading-tight`}>{p.nom}</div>
                          {p.sku && <div className="text-[9px] font-mono text-muted-foreground mt-0.5">{p.sku}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right align-middle text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
                      {p.qty.toLocaleString()}
                    </td>
                    <td className={`py-2.5 pl-2 pr-4 text-right align-middle ${dot ? "text-[13px]" : "text-xs"} font-extrabold text-card-foreground tabular-nums whitespace-nowrap`}>
                      {fmt(p.monto)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
  );

  // Top clientes: volumen + comportamiento de pago (ver calcTopClientes)
  const topClientesWidget = (
      <div className="bg-card rounded-3xl overflow-hidden mb-3 border border-border">
        <div className="px-4 pt-4 pb-3 flex items-center justify-between border-b border-border">
          <div>
            <div className="text-sm font-bold text-card-foreground">{tr("Top Clients")}</div>
            <div className="text-[10px] text-muted-foreground">{tr("Last 6 months · volume + payment (30-day terms)")}</div>
          </div>
          <div className="text-xs font-bold px-2.5 py-1 rounded-full" style={{ background: "var(--secondary)", color: "var(--primary)" }}>
            ⭐ Top 10
          </div>
        </div>
        <TopClientesLista facturas={facturas} />
      </div>
  );

  const activityWidget = (
      <div className="bg-card rounded-3xl p-3.5 mb-3 border border-border">
        <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
          {tr("Recent activity")}
        </div>
        {logs.length ? (
          logs.slice(0, 6).map((l, i) => (
            <div
              key={i}
              className="flex gap-2.5 py-2 border-b border-border last:border-b-0"
            >
              <div className="w-2 h-2 rounded-full bg-primary mt-1.5 shrink-0" />
              <div>
                <div className="text-sm text-card-foreground">{l.msg}</div>
                <div className="text-xs text-muted-foreground">{l.ts}</div>
              </div>
            </div>
          ))
        ) : (
          <Empty text="No activity" />
        )}
      </div>
  );

  // Remitos pendientes por enviar
  const remitosWidget = (
      <div className="bg-card rounded-3xl p-3.5 mb-3 border border-border">
        <div className="mb-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              📦 {tr("Remitos pending to send")}
            </div>
            {!readOnly && !editRemitoEmail && (
              <button
                onClick={() => { setRemitoEmailInp(remitoEmail); setEditRemitoEmail(true); }}
                className="text-[11px] font-semibold text-primary shrink-0"
              >
                {remitoEmail ? `✏️ ${tr("Edit email")}` : `＋ ${tr("Set email")}`}
              </button>
            )}
          </div>
          {editRemitoEmail ? (
            <div className="flex items-center gap-1.5 mt-1.5">
              <input
                type="email"
                value={remitoEmailInp}
                onChange={(e) => setRemitoEmailInp(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && saveRemitoEmail()}
                placeholder="remitos@example.com"
                autoFocus
                autoComplete="off"
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-input bg-card text-card-foreground text-xs outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                onClick={saveRemitoEmail}
                disabled={savingRemitoEmail}
                className="px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold disabled:opacity-50"
              >
                {savingRemitoEmail ? "..." : "Save"}
              </button>
              <button
                onClick={() => setEditRemitoEmail(false)}
                className="text-muted-foreground text-base leading-none px-1"
              >
                ×
              </button>
            </div>
          ) : remitoEmail ? (
            <div className="text-[11px] text-muted-foreground mt-0.5">✉️ {tr("Send to:")} <span className="font-mono">{remitoEmail}</span></div>
          ) : null}
        </div>
        {remitos && remitos.filter((r) => !r.enviado).length > 0 ? (
          remitos
            .filter((r) => !r.enviado)
            .sort((a, b) => b.num - a.num)
            .map((r) => {
              const lineas = [...(r.lineas || [])].sort((a, b) =>
                (a.sku || "").localeCompare(b.sku || "", "en", { numeric: true }) || a.prodNom.localeCompare(b.prodNom, "en")
              );
              return (
                <div key={r.id} className="py-2.5 border-b border-border last:border-b-0">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold truncate text-card-foreground uppercase">{r.cli}</div>
                      <div className="text-xs text-muted-foreground">Remito #{r.num} · Order #{r.orden_num} · {fdate(r.fecha)}</div>
                      {lineas.length > 0 && (
                        <div className="mt-1 text-xs text-muted-foreground font-mono">
                          {lineas.slice(0, 4).map((l, i) => (
                            <span key={i} className="block">{l.sku || "—"} ×{l.qtyEnviada ?? l.qty}</span>
                          ))}
                          {lineas.length > 4 && <span className="not-italic font-sans">+{lineas.length - 4} more</span>}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5 shrink-0">
                      <a
                        href={`/remitos/${r.id}`}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-primary-foreground hover:opacity-90 text-center"
                      >
                        📄 {tr("View Remito")}
                      </a>
                      {remitoEmail && (
                        <a
                          href={`mailto:${remitoEmail}?subject=${encodeURIComponent(`Remito #${r.num} — ${r.cli}`)}&body=${encodeURIComponent(
                            `Remito #${r.num} · Order #${r.orden_num} · ${fdate(r.fecha)}\n\n${typeof window !== "undefined" ? window.location.origin : ""}/remitos/${r.id}`
                          )}`}
                          className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-secondary text-secondary-foreground border border-border hover:opacity-90 text-center"
                        >
                          ✉️ Email
                        </a>
                      )}
                      {!readOnly && (
                        <button
                          onClick={() => { if (confirm(tr("Confirm this remito was sent?"))) marcarRemitoEnviado(r.id); }}
                          className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-secondary text-secondary-foreground border border-border hover:opacity-90"
                        >
                          ✓ {tr("Sent")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
        ) : (
          <Empty text={tr("No pending remitos")} />
        )}
      </div>
  );

  // ── Registry: cada widget del Home con su titulo (para el editor) ──
  const WIDGET_DEFS: { id: string; title: string; node: ReactNode }[] = [
    { id: "briefing", title: tr("Daily Briefing"), node: <BriefingCard onReorder={() => setShowReorder(true)} goTab={goTab} /> },
    { id: "goal", title: tr("Sales goal"), node: goalWidget },
    { id: "stats", title: tr("Key metrics"), node: statsWidget },
    { id: "todos", title: tr("To-do"), node: todosWidget },
    { id: "collections", title: tr("Collections"), node: <CollectionsCard /> },
    { id: "route", title: tr("Today's Route"), node: <RutaHoyCard /> },
    { id: "topprod", title: tr("Top Products"), node: topProductosWidget },
    { id: "topcli", title: tr("Top Clients"), node: topClientesWidget },
    { id: "reorder", title: tr("Suggested Purchase"), node: <ReorderCard onOpen={() => setShowReorder(true)} /> },
    { id: "activity", title: tr("Recent activity"), node: activityWidget },
    { id: "remitos", title: tr("Remitos pending to send"), node: remitosWidget },
  ];
  const defsById = Object.fromEntries(WIDGET_DEFS.map((d) => [d.id, d]));
  const visibles = widgetsCfg.order.filter((id) => !widgetsCfg.hidden.includes(id));
  const hiddenDefs = widgetsCfg.hidden
    .map((id) => defsById[id])
    .filter((d): d is { id: string; title: string; node: ReactNode } => Boolean(d));

  return (
    <div>
      <div className="flex justify-end mb-2">
        <button
          onClick={() => setEditWidgets((v) => !v)}
          className={`text-[11px] font-bold px-3 py-1.5 rounded-full transition-colors ${
            editWidgets ? "bg-primary text-primary-foreground" : "bg-card border border-border text-muted-foreground"
          }`}
        >
          {editWidgets ? `✓ ${tr("Done editing")}` : `⊞ ${tr("Edit widgets")}`}
        </button>
      </div>

      {visibles.map((id, idx) => {
        const def = defsById[id];
        if (!def) return null;
        if (!editWidgets) return <div key={id}>{def.node}</div>;
        return (
          <div key={id} className="mb-3 rounded-3xl border-2 border-dashed border-primary/40 overflow-hidden">
            <div className="flex items-center justify-between px-3.5 py-2 bg-secondary">
              <span className="text-xs font-bold text-secondary-foreground">{def.title}</span>
              <div className="flex gap-1.5">
                <button
                  disabled={idx === 0}
                  onClick={() => moveWidget(id, -1)}
                  aria-label={tr("Move up")}
                  className="w-7 h-7 rounded-lg bg-card border border-border text-sm font-bold text-card-foreground disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  disabled={idx === visibles.length - 1}
                  onClick={() => moveWidget(id, 1)}
                  aria-label={tr("Move down")}
                  className="w-7 h-7 rounded-lg bg-card border border-border text-sm font-bold text-card-foreground disabled:opacity-30"
                >
                  ↓
                </button>
                <button
                  onClick={() => toggleWidget(id, true)}
                  className="h-7 px-2.5 rounded-lg bg-card border border-border text-[11px] font-bold text-red-600"
                >
                  {tr("Hide")}
                </button>
              </div>
            </div>
            <div className="p-2 pb-0 pointer-events-none opacity-90">{def.node}</div>
          </div>
        );
      })}

      {editWidgets && hiddenDefs.length > 0 && (
        <div className="bg-card border border-border rounded-3xl p-3.5 mb-3">
          <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">{tr("Hidden widgets")}</div>
          {hiddenDefs.map((d) => (
            <div key={d.id} className="flex items-center justify-between py-2 border-b border-border last:border-b-0">
              <span className="text-sm font-semibold text-card-foreground">{d.title}</span>
              <button
                onClick={() => toggleWidget(d.id, false)}
                className="h-7 px-3 rounded-lg bg-secondary text-[11px] font-bold"
                style={{ color: "var(--primary)" }}
              >
                ＋ {tr("Show")}
              </button>
            </div>
          ))}
        </div>
      )}

      {showReorder && <ReorderModal onClose={() => setShowReorder(false)} />}

      {editMeta && (
        <Modal title={`Sales goal · ${mesActualNombre()}`} onClose={() => setEditMeta(false)}>
          <Field label="Target amount ($)">
            <MoneyInput
              value={Number(metaInp) || 0}
              onChange={(n) => setMetaInp(String(n))}
              onKeyDown={(e) => e.key === "Enter" && saveMeta()}
              autoFocus
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-lg font-semibold outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <div className="flex gap-2 flex-wrap mb-3.5">
            {[10000, 25000, 50000, 100000, 250000, 500000].map((v) => (
              <button
                key={v}
                onClick={() => setMetaInp(String(v))}
                className={`text-xs px-3 py-1.5 rounded-lg border ${Number(metaInp) === v ? "bg-secondary text-secondary-foreground border-primary" : "bg-muted text-muted-foreground border-border"}`}
              >
                {fmt(v)}
              </button>
            ))}
          </div>
          <div className="flex gap-2.5">
            <button
              onClick={() => setEditMeta(false)}
              className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
            >
              Cancel
            </button>
            <button
              onClick={saveMeta}
              className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY}`}
            >
              Save goal
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
};

// ------------------------------
// Calendario de entregas
// ------------------------------
const MESES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DIAS_CORTOS = ["S", "M", "T", "W", "T", "F", "S"];

const EVENTO_INFO: Record<TipoEvento, { icon: string; label: string }> = {
  delivery: { icon: "🚚", label: "Delivery day" },
  visit: { icon: "📍", label: "Visit" },
  collect_money: { icon: "💰", label: "Collect money" },
  order_request: { icon: "📝", label: "Order request" },
};

const Calendario = () => {
  const { ordenes, clientes, facturas, eventosCalendario, addEvento, updateEvento, deleteEvento, updateOrden, readOnly } = useData();
  const router = useRouter();
  const [mesActual, setMesActual] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const [diaSeleccionado, setDiaSeleccionado] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // El modal sirve tanto para crear como editar. modalTipos permite elegir
  // varios tipos a la vez para un mismo evento (ej. Collect money + Order
  // request) excepto "delivery", que no lleva cliente y se agrega aparte.
  const [modalAbierto, setModalAbierto] = useState<"delivery" | "client" | null>(null);
  const [editingEventoId, setEditingEventoId] = useState<string | null>(null);
  const [modalTipos, setModalTipos] = useState<TipoEvento[]>([]);
  const [formFecha, setFormFecha] = useState(today());
  const [formClienteId, setFormClienteId] = useState("");
  const [formClienteSearch, setFormClienteSearch] = useState("");
  const [formClienteOpen, setFormClienteOpen] = useState(false);
  const [formNota, setFormNota] = useState("");
  const [saving, setSaving] = useState(false);
  // Mover un delivery (orden) a otra fecha desde el calendario
  const [movingOrden, setMovingOrden] = useState<Orden | null>(null);
  const [nuevaFechaOrden, setNuevaFechaOrden] = useState("");
  const [movingSaving, setMovingSaving] = useState(false);

  // Factura generada por cada orden (via completePick): en el calendario se
  // muestra el total facturado final, no el estimado de la orden.
  const facturaPorOrden = useMemo(() => {
    const map = new Map<string, Factura>();
    facturas.forEach((f) => { if (f.orden_id) map.set(f.orden_id, f); });
    return map;
  }, [facturas]);

  const handleMoverOrden = async () => {
    if (!movingOrden || !nuevaFechaOrden || movingSaving) return;
    setMovingSaving(true);
    try {
      await updateOrden(movingOrden.id, { ...movingOrden, fecha: nuevaFechaOrden });
      // Si el dia destino no esta marcado como delivery en el calendario, se
      // marca para que se pinte y aparezca en los selectores de fecha.
      const yaMarcado = eventosCalendario.some((e) => e.fecha === nuevaFechaOrden && e.tipos.includes("delivery"));
      if (!yaMarcado) {
        await addEvento({ fecha: nuevaFechaOrden, tipos: ["delivery"], cliente_id: null });
      }
      setMovingOrden(null);
    } catch (err) {
      alert(`Could not move the delivery: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMovingSaving(false);
    }
  };

  const ordenesPorFecha = useMemo(() => {
    const map: Record<string, Orden[]> = {};
    ordenes.forEach((o) => {
      // Un back order no tiene dia de entrega real (su `fecha` es relleno).
      if (!o.fecha || esBackOrder(o)) return;
      if (!map[o.fecha]) map[o.fecha] = [];
      map[o.fecha].push(o);
    });
    return map;
  }, [ordenes]);

  const eventosPorFecha = useMemo(() => {
    const map: Record<string, EventoCalendario[]> = {};
    eventosCalendario.forEach((e) => {
      if (!map[e.fecha]) map[e.fecha] = [];
      map[e.fecha].push(e);
    });
    return map;
  }, [eventosCalendario]);

  const clienteFor = (cli: string) =>
    clientes.find((c) => c.id === cli) || clientes.find((c) => c.nom === cli);
  // Lo que debe el cliente (facturas no pagadas) — se muestra en cada visita
  // del dia para saber cuanto cobrar antes de entrar a su perfil.
  const saldoCliente = (nom: string) =>
    facturas.filter((f) => f.cli === nom && f.estado !== "Paid").reduce((a, f) => a + saldoDeFactura(f), 0);

  const primerDia = new Date(mesActual.year, mesActual.month, 1);
  const diasEnMes = new Date(mesActual.year, mesActual.month + 1, 0).getDate();
  const offsetInicial = primerDia.getDay();
  const celdas: (string | null)[] = [
    ...Array(offsetInicial).fill(null),
    ...Array.from({ length: diasEnMes }, (_, i) => {
      const d = String(i + 1).padStart(2, "0");
      const m = String(mesActual.month + 1).padStart(2, "0");
      return `${mesActual.year}-${m}-${d}`;
    }),
  ];

  const cambiarMes = (delta: number) => {
    setDiaSeleccionado(null);
    setMesActual((prev) => {
      const d = new Date(prev.year, prev.month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const TIPO_PRIORIDAD: Record<TipoEvento, number> = { delivery: 0, collect_money: 1, order_request: 2, visit: 3 };
  const prioridadEvento = (ev: EventoCalendario) => Math.min(...ev.tipos.map((t) => TIPO_PRIORIDAD[t] ?? 9), 9);
  const ordenesDelDia = diaSeleccionado ? ordenesPorFecha[diaSeleccionado] || [] : [];
  const eventosDelDia = (diaSeleccionado ? eventosPorFecha[diaSeleccionado] || [] : [])
    .slice()
    .sort((a, b) => prioridadEvento(a) - prioridadEvento(b));

  const abrirModalEvento = (modo: "delivery" | "client") => {
    setModalAbierto(modo);
    setEditingEventoId(null);
    setModalTipos(modo === "delivery" ? ["delivery"] : []);
    setFormFecha(diaSeleccionado ?? today());
    setFormClienteId("");
    setFormClienteSearch("");
    setFormClienteOpen(false);
    setFormNota("");
    setMenuOpen(false);
  };

  const abrirEditarEvento = (ev: EventoCalendario) => {
    const cInfo = ev.cliente_id ? clienteFor(ev.cliente_id) : null;
    setModalAbierto(ev.tipos.includes("delivery") ? "delivery" : "client");
    setEditingEventoId(ev.id);
    setModalTipos(ev.tipos);
    setFormFecha(ev.fecha);
    setFormClienteId(ev.cliente_id || "");
    setFormClienteSearch(cInfo?.nom || "");
    setFormClienteOpen(false);
    setFormNota(ev.nota || "");
  };

  const toggleModalTipo = (tipo: TipoEvento) => {
    setModalTipos((prev) => (prev.includes(tipo) ? prev.filter((t) => t !== tipo) : [...prev, tipo]));
  };

  const cerrarModalEvento = () => {
    setModalAbierto(null);
    setEditingEventoId(null);
  };

  const handleGuardarEvento = async () => {
    if (!modalAbierto) return;
    if (modalAbierto === "client" && !modalTipos.length) {
      alert("Select at least one type (Visit, Collect money, Order request)");
      return;
    }
    if (modalAbierto === "client" && !formClienteId) {
      alert("Select a client");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        fecha: formFecha,
        tipos: modalAbierto === "delivery" ? (["delivery"] as TipoEvento[]) : modalTipos,
        cliente_id: modalAbierto === "delivery" ? null : formClienteId,
        ...(formNota.trim() ? { nota: formNota.trim() } : {}),
      };
      if (editingEventoId) await updateEvento(editingEventoId, payload);
      else await addEvento(payload);
      cerrarModalEvento();
    } catch (err) {
      alert(`Could not save this to the calendar: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteEvento = (ev: EventoCalendario) => {
    if (!confirm("Remove this from the calendar?")) return;
    deleteEvento(ev.id)
      .then(() => cerrarModalEvento())
      .catch((err) => alert(`Could not remove it: ${err instanceof Error ? err.message : String(err)}`));
  };

  return (
    <div>
      <div className="bg-card rounded-3xl p-3.5 border border-border mb-3">
        <div className="flex items-center justify-between mb-3.5">
          <div className="inline-flex items-center gap-1 bg-muted rounded-full p-1">
            <button
              onClick={() => cambiarMes(-1)}
              className="w-8 h-8 rounded-full flex items-center justify-center text-card-foreground active:bg-card/70"
            >
              ‹
            </button>
            <span className="text-base font-extrabold text-card-foreground tracking-tight min-w-[112px] text-center px-1">
              {MESES[mesActual.month]} {mesActual.year}
            </span>
            <button
              onClick={() => cambiarMes(1)}
              className="w-8 h-8 rounded-full flex items-center justify-center text-card-foreground active:bg-card/70"
            >
              ›
            </button>
          </div>
        </div>
        {menuOpen && (
          <div className="fixed inset-0 z-[6]" onClick={() => setMenuOpen(false)} aria-hidden="true" />
        )}
        {!readOnly && (
          <div className={`${ADD_PILL_POS} flex flex-col items-end gap-2`}>
            {menuOpen && (
              <div className="flex flex-col gap-2 mb-1">
                <button
                  onClick={() => abrirModalEvento("delivery")}
                  className="flex items-center gap-2 bg-card border border-border text-card-foreground rounded-xl px-4 py-2.5 shadow-lg text-sm font-medium whitespace-nowrap"
                >
                  <span className="text-base" aria-hidden="true">{EVENTO_INFO.delivery.icon}</span>
                  {EVENTO_INFO.delivery.label}
                </button>
                <button
                  onClick={() => abrirModalEvento("client")}
                  className="flex items-center gap-2 bg-card border border-border text-card-foreground rounded-xl px-4 py-2.5 shadow-lg text-sm font-medium whitespace-nowrap"
                >
                  <span className="text-base" aria-hidden="true">📍💰📝</span>
                  Client event
                </button>
              </div>
            )}
            <AddPillButton aria-label="Add to calendar" active={menuOpen} onClick={() => setMenuOpen((o) => !o)} />
          </div>
        )}

        <div className="grid grid-cols-7 gap-1 mb-1">
          {DIAS_CORTOS.map((d, i) => (
            <div key={i} className="text-center text-[10px] font-bold text-muted-foreground py-1">
              {d}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {celdas.map((fecha, i) => {
            if (!fecha) return <div key={i} />;
            const eventosDia = eventosPorFecha[fecha] || [];
            const esEntrega = eventosDia.some((e) => e.tipos.includes("delivery"));
            const tieneAgenda = eventosDia.some((e) => e.tipos.some((t) => t !== "delivery"));
            const ordenesDia = ordenesPorFecha[fecha] || [];
            const numDia = Number(fecha.slice(-2));
            const esHoy = fecha === today();
            const celdaBase = "aspect-square flex flex-col items-center justify-center relative text-xs transition-colors";
            const celdaClase =
              diaSeleccionado === fecha
                ? `${celdaBase} rounded-2xl bg-primary text-primary-foreground font-bold`
                : esHoy
                  ? `${celdaBase} rounded-full bg-primary text-primary-foreground font-extrabold`
                  : esEntrega
                    ? `${celdaBase} rounded-2xl bg-[#22c55e]/30 text-[#15803d] font-bold`
                    : `${celdaBase} rounded-2xl bg-muted text-card-foreground`;
            return (
              <button
                key={fecha}
                onClick={() => setDiaSeleccionado(fecha === diaSeleccionado ? null : fecha)}
                className={celdaClase}
              >
                {numDia}
                <span className="absolute bottom-0.5 flex gap-0.5">
                  {ordenesDia.length > 0 && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        diaSeleccionado === fecha ? "bg-white" : "bg-primary"
                      }`}
                    />
                  )}
                  {tieneAgenda && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        diaSeleccionado === fecha ? "bg-white" : "bg-accent"
                      }`}
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-3 mt-2.5 px-0.5">
          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <span className="w-2 h-2 rounded-full bg-primary shrink-0" /> Today
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" /> Orders that day
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" /> Visit / Collect / Request
          </div>
        </div>
      </div>

      {diaSeleccionado && (
        <div className="bg-card rounded-3xl p-3.5 border border-border mb-3">
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">
            {fdate(diaSeleccionado)}
          </div>
          {eventosDelDia.length > 0 && (
            <div className="mb-2">
              {eventosDelDia.map((ev) => {
                const infos = ev.tipos.map((t) => EVENTO_INFO[t]);
                const cInfo = ev.cliente_id ? clienteFor(ev.cliente_id) : null;
                const saldo = cInfo ? saldoCliente(cInfo.nom) : 0;
                // Con cliente: tocar la fila abre su perfil (lo que debe,
                // facturas, ordenes); editar el evento queda en el lapiz.
                const abrir = () => (cInfo ? router.push(`/clientes/${cInfo.id}`) : abrirEditarEvento(ev));
                return (
                  <div key={ev.id} className="flex items-center gap-2 py-2 border-b border-border last:border-b-0">
                    <button onClick={abrir} className="flex-1 min-w-0 flex items-center gap-2 text-left">
                      <span className="text-base shrink-0" aria-hidden="true">{infos.map((i) => i.icon).join("")}</span>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold uppercase text-card-foreground break-words">
                          {cInfo ? cInfo.nom : infos.map((i) => i.label).join(" + ")}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {infos.map((i) => i.label).join(" + ")}
                          {saldo > 0.005 && <span className="font-bold text-destructive"> · Owes {fmt(saldo)}</span>}
                        </div>
                        {ev.nota && <div className="text-xs text-muted-foreground italic mt-0.5 break-words">"{ev.nota}"</div>}
                      </div>
                      {cInfo && <span className="text-lg leading-none text-muted-foreground shrink-0" aria-hidden="true">›</span>}
                    </button>
                    {!readOnly && cInfo && (
                      <button
                        onClick={() => abrirEditarEvento(ev)}
                        aria-label="Edit"
                        className="w-7 h-7 flex items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-card-foreground text-sm shrink-0"
                      >
                        ✎
                      </button>
                    )}
                    {!readOnly && (
                      <button
                        onClick={() => handleDeleteEvento(ev)}
                        aria-label="Remove"
                        className="w-7 h-7 flex items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-destructive text-sm shrink-0"
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">
            Deliveries for {fdate(diaSeleccionado)}
          </div>
          {ordenesDelDia.length ? (
            ordenesDelDia.map((o) => {
              const cInfo = clienteFor(o.cli);
              const fact = facturaPorOrden.get(o.id);
              return (
                <div key={o.id} className="flex items-center justify-between gap-2 py-2 border-b border-border last:border-b-0">
                  <button
                    onClick={() => cInfo && router.push(`/clientes/${cInfo.id}`)}
                    disabled={!cInfo}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="text-sm font-semibold uppercase text-card-foreground break-words">
                      {cInfo ? cInfo.nom : o.cli}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Order #{o.num}{fact ? ` · Invoice #${fact.num}` : ""}
                    </div>
                  </button>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <div className="text-sm font-bold text-card-foreground">{fmt(fact ? fact.total : o.total)}</div>
                      <Badge e={o.estado} />
                    </div>
                    {!readOnly && (
                      <button
                        onClick={() => { setMovingOrden(o); setNuevaFechaOrden(o.fecha); }}
                        aria-label="Move delivery to another date"
                        className="w-7 h-7 flex items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-card-foreground text-sm"
                      >
                        📅
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <Empty text="No deliveries scheduled for this day." />
          )}
        </div>
      )}

      {movingOrden && !readOnly && (
        <Modal title={`Move delivery — Order #${movingOrden.num}`} onClose={() => setMovingOrden(null)}>
          <div className="text-xs text-muted-foreground mb-2 uppercase font-semibold">
            {clienteFor(movingOrden.cli)?.nom || movingOrden.cli}
          </div>
          {(() => {
            const proximas = Array.from(
              new Set(
                eventosCalendario
                  .filter((e) => e.tipos.includes("delivery") && e.fecha >= today() && e.fecha !== movingOrden.fecha)
                  .map((e) => e.fecha)
              )
            ).sort().slice(0, 8);
            return proximas.length > 0 ? (
              <div className="mb-3">
                <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground mb-1.5">Upcoming delivery days</div>
                <div className="flex flex-wrap gap-1.5">
                  {proximas.map((f) => (
                    <button
                      key={f}
                      onClick={() => setNuevaFechaOrden(f)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border ${
                        nuevaFechaOrden === f ? "bg-primary text-primary-foreground border-primary" : "bg-card text-card-foreground border-border"
                      }`}
                    >
                      🚚 {fdate(f)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null;
          })()}
          <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground mb-1.5">Or pick any date</div>
          <input
            type="date"
            value={nuevaFechaOrden}
            onChange={(e) => setNuevaFechaOrden(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring mb-3"
          />
          <button
            onClick={handleMoverOrden}
            disabled={movingSaving || !nuevaFechaOrden || nuevaFechaOrden === movingOrden.fecha}
            className={`w-full py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
          >
            {movingSaving ? "Moving..." : `Move to ${nuevaFechaOrden ? fdate(nuevaFechaOrden) : "..."}`}
          </button>
        </Modal>
      )}

      {modalAbierto && (
        <Modal
          title={editingEventoId ? "Edit calendar event" : modalAbierto === "delivery" ? EVENTO_INFO.delivery.label : "Client event"}
          onClose={cerrarModalEvento}
        >
          <Field label="Date">
            <input
              type="date"
              value={formFecha}
              onChange={(e) => setFormFecha(e.target.value)}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          {modalAbierto === "client" && (
            <Field label="Type (select one or more)">
              <div className="flex flex-wrap gap-1.5">
                {(["visit", "collect_money", "order_request"] as TipoEvento[]).map((tipo) => (
                  <button
                    key={tipo}
                    type="button"
                    onClick={() => toggleModalTipo(tipo)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold border flex items-center gap-1.5 ${
                      modalTipos.includes(tipo) ? "bg-primary text-primary-foreground border-primary" : "bg-muted text-muted-foreground border-transparent"
                    }`}
                  >
                    <span aria-hidden="true">{EVENTO_INFO[tipo].icon}</span>
                    {EVENTO_INFO[tipo].label}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {modalAbierto !== "delivery" && (
            <Field label="Client">
              <div className="relative">
                <input
                  type="text"
                  value={formClienteSearch}
                  onChange={(e) => {
                    setFormClienteSearch(e.target.value);
                    setFormClienteId("");
                    setFormClienteOpen(true);
                  }}
                  onFocus={() => setFormClienteOpen(true)}
                  placeholder="Search client by name..."
                  autoComplete="off"
                  className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                />
                {formClienteId ? (
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-primary text-xs font-bold">✓</span>
                ) : formClienteSearch ? (
                  <button onClick={() => { setFormClienteSearch(""); setFormClienteId(""); }} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button>
                ) : null}
                {formClienteOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setFormClienteOpen(false)} />
                    <div className="absolute left-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg overflow-hidden max-h-52 overflow-y-auto w-full">
                      {clientes
                        .filter((c) => !formClienteSearch.trim() || c.nom.toLowerCase().includes(formClienteSearch.toLowerCase()) || (c.codigo_cliente || "").toLowerCase().includes(formClienteSearch.toLowerCase()))
                        .map((c) => (
                          <button
                            key={c.id}
                            onClick={() => {
                              setFormClienteId(c.id);
                              setFormClienteSearch(c.nom);
                              setFormClienteOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 hover:bg-muted ${formClienteId === c.id ? "bg-muted/50" : ""}`}
                          >
                            {c.codigo_cliente && <span className="block text-[11px] font-black font-mono text-primary leading-tight">{c.codigo_cliente}</span>}
                            <span className={`text-sm ${formClienteId === c.id ? "font-bold text-primary" : "text-card-foreground"}`}>{c.nom}</span>
                          </button>
                        ))}
                      {clientes.filter((c) => !formClienteSearch.trim() || c.nom.toLowerCase().includes(formClienteSearch.toLowerCase()) || (c.codigo_cliente || "").toLowerCase().includes(formClienteSearch.toLowerCase())).length === 0 && (
                        <div className="px-3 py-2.5 text-xs text-muted-foreground">No clients found</div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </Field>
          )}
          <Field label="Note (optional)">
            <textarea
              value={formNota}
              onChange={(e) => setFormNota(e.target.value)}
              placeholder={modalTipos.includes("visit") ? "e.g. Before noon, ask for Rafael…" : "Add a note…"}
              rows={4}
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <div className="flex gap-2.5 mt-2">
            {editingEventoId && !readOnly && (
              <button
                onClick={() => handleDeleteEvento({ id: editingEventoId, fecha: formFecha, tipos: modalTipos, cliente_id: formClienteId || null, nota: formNota })}
                className={`px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_DESTRUCTIVE}`}
              >
                Delete
              </button>
            )}
            <button
              onClick={handleGuardarEvento}
              disabled={saving}
              className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
            >
              {saving ? "Saving..." : editingEventoId ? "Save Changes" : "Add"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
};

// ------------------------------
// Facturas
// ------------------------------
const Facturas = () => {
  const { facturas, clientes, productos, proximasFechasEntrega, addFactura, deleteFactura, notasCredito, addNotaCredito, deleteNotaCredito, remitos, recibos, deleteRecibo, readOnly, listasPrecios, almacenes } =
    useData();
  const router = useRouter();
  // Prefetch del codigo de la pagina de detalle: sin esto, el primer tap a una
  // factura tiene que descargar el chunk JS de la ruta y se percibe lento.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (facturas[0]) router.prefetch(`/facturas/${facturas[0].id}`);
  }, [facturas.length > 0]);
  const [subTab, setSubTab] = useState<"invoices" | "creditos" | "recibos" | "remitos">("invoices");
  const [q, setQ] = useState("");
  const [show, setShow] = useState(false);
  const [lineas, setLineas] = useState([{ prodId: "", qty: 1 }]);
  const [clienteSeleccionado, setClienteSeleccionado] = useState("");
  const [fecha, setFecha] = useState("");
  const [estado, setEstado] = useState("Pending");
  const [invAlmacen, setInvAlmacen] = useState<string>("all");
  const [invSearches, setInvSearches] = useState<string[]>([""]);
  const [invFocus, setInvFocus] = useState<number | null>(null);
  // Credit notes form
  const [showNcForm, setShowNcForm] = useState(false);
  const [ncTipo, setNcTipo] = useState<"amount" | "product">("amount");
  const [ncForm, setNcForm] = useState({ cli: "", fecha: today(), monto: "", motivo: "" });
  const [ncCliSearch, setNcCliSearch] = useState("");
  const [ncCliOpen, setNcCliOpen] = useState(false);
  const [ncSaving, setNcSaving] = useState(false);
  const [ncLineas, setNcLineas] = useState<{ prodSearch: string; prodId: string; qty: number; precio: string }[]>([{ prodSearch: "", prodId: "", qty: 1, precio: "" }]);
  const [ncProdOpen, setNcProdOpen] = useState<number | null>(null);
  const [ncQ, setNcQ] = useState("");
  const [recQ, setRecQ] = useState("");
  const [saving, setSaving] = useState(false);

  const clienteCodigo = (nom: string) =>
    clientes.find((c) => c.nom === nom)?.codigo_cliente || "—";

  const productosPorSku = useMemo(
    () =>
      [...productos].sort((a, b) => {
        const skuA = (a.sku || "").trim();
        const skuB = (b.sku || "").trim();
        if (!skuA && skuB) return 1;
        if (skuA && !skuB) return -1;
        return skuA.localeCompare(skuB, "en", { numeric: true }) || a.nom.localeCompare(b.nom, "en");
      }),
    [productos]
  );

  const productosInvAlmacen = useMemo(
    () =>
      productosPorSku.filter((p) => {
        if (invAlmacen === "all") return true;
        const alm = p.almacen || almacenPrincipal(almacenes);
        return alm === invAlmacen;
      }),
    [productosPorSku, invAlmacen, almacenes]
  );

  const getInvSugeridos = (search: string) => {
    if (!search.trim()) return productosInvAlmacen.slice(0, 30);
    return flexibleSearch(
      productosInvAlmacen,
      search,
      (p) => [p.nom, p.sku, p.barcode, ...(p.etiquetas || [])].filter(Boolean).join(" "),
      (p) => p.nom
    ).slice(0, 50);
  };

  // Busqueda por monto (2026-12-16): "245", "$245.30", "1,245.3". Sin
  // decimales compara la parte entera ($245 = 245.00 a 245.99); con decimales,
  // el monto formateado a 2 decimales empieza con lo escrito ("245.3" = 245.30
  // a 245.39). Compara el total y tambien el saldo pendiente.
  const montoQ = q.trim().replace(/[$,\s]/g, "");
  const esMonto = /^\d+(\.\d{0,2})?$/.test(montoQ);
  const coincideMonto = (n: number) => {
    if (!(n > 0)) return false;
    if (!montoQ.includes(".")) return String(Math.floor(n + 0.0001)) === String(Number(montoQ));
    return n.toFixed(2).startsWith(montoQ.replace(/^0+(?=\d)/, ""));
  };
  const filtered = q
    ? facturas.filter(
        (f) =>
          f.cli.toLowerCase().includes(q.toLowerCase()) ||
          String(f.num).includes(q) ||
          (esMonto && (coincideMonto(Number(f.total)) || coincideMonto(saldoDeFactura(f))))
      )
    : facturas;

  const { visible: visibleFacturas, hasMore, remaining, loadMore } = usePagedList(filtered, [q]);

  // Lista de precios del cliente seleccionado (facturas.cli guarda el NOMBRE)
  const listaCliente = useMemo(() => {
    const c = clientes.find((x) => x.nom === clienteSeleccionado);
    if (!c?.lista_precio_id) return null;
    return listasPrecios.find((lp) => lp.id === c.lista_precio_id) || null;
  }, [clienteSeleccionado, clientes, listasPrecios]);
  const precioCliente = (p: Producto) => listaCliente?.precios?.[p.id] ?? Number(p.precio);

  // Sin impuestos: el total es la suma directa de las lineas.
  const total = lineas.reduce((acc, l) => {
    const p = productos.find((x) => x.id === l.prodId);
    return acc + (p ? precioCliente(p) * Number(l.qty || 1) : 0);
  }, 0);

  const handleSave = async () => {
    if (saving) return;
    if (!clienteSeleccionado) {
      alert("Select a client");
      return;
    }
    if (!fecha) {
      alert("Select a delivery date");
      return;
    }
    const items = lineas.filter((l) => l.prodId);
    if (items.length === 0) {
      alert("Add at least one product");
      return;
    }
    const lineasDetalle: LineaFactura[] = items.map((l) => {
      const p = productos.find((x) => x.id === l.prodId)!;
      return {
        prodId: p.id,
        prodNom: p.nom,
        sku: p.sku || "",
        barcode: p.barcode || "",
        qty: Number(l.qty),
        precio: precioCliente(p),
        precioOriginal: precioCliente(p),
        precioCatalogo: Number(p.precio),
        almacen: p.almacen || almacenPrincipal(almacenes),
      };
    });
    setSaving(true);
    try {
      await addFactura({
        cli: clienteSeleccionado,
        fecha,
        estado,
        total: +total.toFixed(2),
        lineas: lineasDetalle,
      });
      setShow(false);
      setLineas([{ prodId: "", qty: 1 }]);
      setClienteSeleccionado("");
      setFecha("");
      setEstado("Pending");
      setInvSearches([""]);
      setInvFocus(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      {/* Sub-tab toggle */}
      {/* 4 sub-tabs no caben como pildoras sueltas a 390px: la fila pasa a
          ancho completo con botones iguales (flex-1), que ademas queda parejo. */}
      <div className="flex w-full backdrop-blur-md bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5 mb-4">
        <button onClick={() => setSubTab("invoices")} className={`flex-1 px-2 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap transition-all ${subTab === "invoices" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          🧾 Invoices
        </button>
        <button onClick={() => setSubTab("creditos")} className={`flex-1 px-2 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap transition-all ${subTab === "creditos" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          📋 Credits
        </button>
        <button onClick={() => setSubTab("recibos")} className={`flex-1 px-2 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap transition-all ${subTab === "recibos" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          💵 Receipts
        </button>
        <button onClick={() => setSubTab("remitos")} className={`flex-1 px-2 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap transition-all ${subTab === "remitos" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          📦 Remitos
        </button>
      </div>

      {subTab === "creditos" ? (
        <div>
          <div className="flex items-center gap-2 mb-3">
            <div className="relative flex-1">
              <input value={ncQ} onChange={(e) => setNcQ(e.target.value)} placeholder="Search by client..." className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
              {ncQ && <button onClick={() => setNcQ("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button>}
            </div>
          </div>
          {!readOnly && (
            <AddPillButton
              className={ADD_PILL_POS}
              aria-label="New credit note"
              onClick={() => { setNcForm({ cli: "", fecha: today(), monto: "", motivo: "" }); setNcCliSearch(""); setNcTipo("amount"); setNcLineas([{ prodSearch: "", prodId: "", qty: 1, precio: "" }]); setShowNcForm(true); }}
            />
          )}
          {(() => {
            const ncs = notasCredito.filter(n => !ncQ || n.cli.toLowerCase().includes(ncQ.toLowerCase())).sort((a,b) => b.num - a.num);
            return ncs.length ? (
              <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
                {ncs.map((n, i) => (
                  <div
                    key={n.id}
                    onClick={() => router.push(`/notas-credito/${n.id}`)}
                    className={`grid grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-secondary/30 group ${i > 0 ? "border-t border-border" : ""}`}
                  >
                    <div className="shrink-0">
                      <div className="text-xs font-mono font-semibold text-[#a3814e] whitespace-nowrap">CN #{String(n.num).padStart(3, "0")}</div>
                      <div className="text-[11px] text-muted-foreground whitespace-nowrap">{fdate(n.fecha)}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-card-foreground truncate tracking-tight">{n.cli}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {n.aplicada ? `Applied${n.aplicada_en ? ` · ${n.aplicada_en}` : ""}` : n.motivo || ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <div className="flex flex-col items-end gap-0.5">
                        <span className={`text-sm font-bold tabular-nums ${n.aplicada ? "text-muted-foreground line-through" : "text-card-foreground"}`}>{fmt(n.monto)}</span>
                        {n.aplicada ? (
                          <span className="pl-2 pr-2.5 py-0.5 rounded-full text-xs font-bold inline-flex items-center gap-1.5 bg-secondary text-secondary-foreground">
                            <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70" aria-hidden="true" />Applied
                          </span>
                        ) : (
                          <Badge e="Active" />
                        )}
                      </div>
                      {!readOnly && <button onClick={(e) => { e.stopPropagation(); if (confirm(n.aplicada && n.aplicada_factura_id ? `Delete credit note #${n.num}? The ${fmt(n.monto)} credit payment will also be removed from ${n.aplicada_en || "its invoice"}, and that invoice will go back to owing it.` : "Delete this credit note?")) deleteNotaCredito(n.id); }} className="opacity-0 group-hover:opacity-100 text-destructive text-sm px-1">×</button>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="bg-card rounded-3xl p-3.5 border border-border mb-3"><p className="text-sm text-muted-foreground text-center">No credit notes.</p></div>
            );
          })()}
          {showNcForm && !readOnly && (
            <Modal title="New Credit Note" onClose={() => setShowNcForm(false)}>
              {/* Tipo selector */}
              <div className="flex gap-1.5 p-1 bg-muted rounded-xl mb-1">
                {(["amount", "product"] as const).map(t => (
                  <button key={t} onClick={() => setNcTipo(t)} className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${ncTipo === t ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}>
                    {t === "amount" ? "By Amount" : "By Product"}
                  </button>
                ))}
              </div>

              {/* Client */}
              <Field label="Client">
                <div className="relative">
                  <input type="text" value={ncCliSearch} onChange={(e) => { setNcCliSearch(e.target.value); setNcForm(f => ({ ...f, cli: "" })); setNcCliOpen(true); }} onFocus={() => setNcCliOpen(true)} placeholder="Search client..." autoComplete="off" className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
                  {ncForm.cli ? <span className="absolute right-3 top-1/2 -translate-y-1/2 text-primary text-xs font-bold">✓</span> : ncCliSearch ? <button onClick={() => { setNcCliSearch(""); setNcForm(f => ({ ...f, cli: "" })); }} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button> : null}
                  {ncCliOpen && (
                    <>
                      <div className="fixed inset-0 z-10" onClick={() => setNcCliOpen(false)} />
                      <div className="absolute left-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg overflow-hidden max-h-52 overflow-y-auto w-full">
                        {clientes.filter(c => !ncCliSearch || c.nom.toLowerCase().includes(ncCliSearch.toLowerCase()) || (c.codigo_cliente || "").toLowerCase().includes(ncCliSearch.toLowerCase())).map(c => (
                          <button key={c.id} onClick={() => { setNcForm(f => ({ ...f, cli: c.nom })); setNcCliSearch(c.nom); setNcCliOpen(false); }} className={`w-full text-left px-3 py-2.5 hover:bg-muted ${ncForm.cli === c.nom ? "bg-muted/50" : ""}`}>
                            {c.codigo_cliente && <span className="block text-[11px] font-black font-mono text-primary leading-tight">{c.codigo_cliente}</span>}
                            <span className={`text-sm ${ncForm.cli === c.nom ? "font-bold text-primary" : "text-card-foreground"}`}>{c.nom}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </Field>

              {/* Date */}
              <Field label="Date">
                <input type="date" value={ncForm.fecha} onChange={(e) => setNcForm(f => ({ ...f, fecha: e.target.value }))} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
              </Field>

              {ncTipo === "amount" ? (
                <>
                  <Field label="Amount ($)">
                    <MoneyInput value={Number(ncForm.monto) || 0} onChange={(n) => setNcForm(f => ({ ...f, monto: String(n) }))} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
                  </Field>
                  <Field label="Reason / Notes">
                    <input type="text" value={ncForm.motivo} onChange={(e) => setNcForm(f => ({ ...f, motivo: e.target.value }))} placeholder="Reason for credit..." className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
                  </Field>
                </>
              ) : (
                <>
                  {/* Product lines */}
                  <div className="space-y-2">
                    {ncLineas.map((ln, idx) => {
                      const prod = productos.find(p => p.id === ln.prodId);
                      const lineTotal = prod ? (parseFloat(ln.precio) || 0) * ln.qty : 0;
                      return (
                        <div key={idx} className="bg-muted rounded-xl p-3 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Product {idx + 1}</span>
                            {ncLineas.length > 1 && (
                              <button onClick={() => setNcLineas(prev => prev.filter((_, i) => i !== idx))} className="text-muted-foreground hover:text-destructive text-lg leading-none">×</button>
                            )}
                          </div>
                          {/* Product search */}
                          <div className="relative">
                            <input
                              type="text"
                              value={ln.prodSearch}
                              onChange={(e) => {
                                const v = e.target.value;
                                setNcLineas(prev => prev.map((l, i) => i === idx ? { ...l, prodSearch: v, prodId: "", precio: "" } : l));
                                setNcProdOpen(idx);
                              }}
                              onFocus={() => setNcProdOpen(idx)}
                              placeholder="Search product..."
                              autoComplete="off"
                              className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
                            />
                            {ln.prodId && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-primary text-xs font-bold">✓</span>}
                            {ncProdOpen === idx && (
                              <>
                                <div className="fixed inset-0 z-10" onClick={() => setNcProdOpen(null)} />
                                <div className="absolute left-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg overflow-hidden max-h-48 overflow-y-auto w-full">
                                  {productos.filter(p => !ln.prodSearch || p.nom.toLowerCase().includes(ln.prodSearch.toLowerCase()) || (p.sku || "").toLowerCase().includes(ln.prodSearch.toLowerCase())).slice(0, 30).map(p => (
                                    <button key={p.id} onClick={() => {
                                      setNcLineas(prev => prev.map((l, i) => i === idx ? { ...l, prodId: p.id, prodSearch: p.nom, precio: String(p.precio) } : l));
                                      setNcProdOpen(null);
                                    }} className="w-full text-left px-3 py-2 hover:bg-muted border-b border-border last:border-0">
                                      <div className="text-sm font-medium text-card-foreground uppercase">{p.nom}</div>
                                      <div className="text-xs text-muted-foreground">{p.sku ? `SKU: ${p.sku} · ` : ""}${fmt(p.precio)}</div>
                                    </button>
                                  ))}
                                </div>
                              </>
                            )}
                          </div>
                          {/* Qty + Price */}
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Qty</label>
                              <QtyInput value={ln.qty} onChange={(n) => setNcLineas(prev => prev.map((l, i) => i === idx ? { ...l, qty: n } : l))} className="w-full mt-0.5 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
                            </div>
                            <div>
                              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Unit Price ($)</label>
                              <MoneyInput value={Number(ln.precio) || 0} onChange={(n) => setNcLineas(prev => prev.map((l, i) => i === idx ? { ...l, precio: String(n) } : l))} className="w-full mt-0.5 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
                            </div>
                          </div>
                          {ln.prodId && <div className="text-right text-xs font-bold text-primary">Line total: {fmt(lineTotal)}</div>}
                        </div>
                      );
                    })}
                  </div>
                  <button onClick={() => setNcLineas(prev => [...prev, { prodSearch: "", prodId: "", qty: 1, precio: "" }])} className={`w-full py-2 rounded-xl text-sm font-bold mt-1 ${GLASS_BTN}`}>
                    + Add Product
                  </button>
                  {/* Total preview */}
                  {ncLineas.some(l => l.prodId) && (
                    <div className="flex items-center justify-between bg-primary/10 rounded-xl px-4 py-2.5 mt-1">
                      <span className="text-sm font-bold text-card-foreground">Credit Total</span>
                      <span className="text-base font-black text-primary">{fmt(ncLineas.reduce((s, l) => s + (parseFloat(l.precio) || 0) * l.qty, 0))}</span>
                    </div>
                  )}
                  <Field label="Reason / Notes">
                    <input type="text" value={ncForm.motivo} onChange={(e) => setNcForm(f => ({ ...f, motivo: e.target.value }))} placeholder="Reason for credit..." className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
                  </Field>
                </>
              )}

              <button
                disabled={ncSaving || !ncForm.cli || (ncTipo === "amount" ? !ncForm.monto : !ncLineas.some(l => l.prodId && parseFloat(l.precio) > 0))}
                onClick={async () => {
                  if (!ncForm.cli) { alert("Select a client"); return; }
                  setNcSaving(true);
                  try {
                    if (ncTipo === "amount") {
                      const m = parseFloat(ncForm.monto);
                      if (!m || m <= 0) { alert("Enter a valid amount"); return; }
                      await addNotaCredito({ cli: ncForm.cli, fecha: ncForm.fecha, monto: m, motivo: ncForm.motivo, tipo: "amount" });
                    } else {
                      const validLines = ncLineas.filter(l => l.prodId && parseFloat(l.precio) > 0);
                      if (!validLines.length) { alert("Add at least one product with a price"); return; }
                      const lineasNC: LineaNC[] = validLines.map(l => {
                        const p = productos.find(pr => pr.id === l.prodId)!;
                        return { prodNom: p.nom, sku: p.sku, qty: l.qty, precio: parseFloat(l.precio) };
                      });
                      const total = lineasNC.reduce((s, l) => s + l.precio * l.qty, 0);
                      await addNotaCredito({ cli: ncForm.cli, fecha: ncForm.fecha, monto: total, motivo: ncForm.motivo, tipo: "product", lineas: lineasNC });
                    }
                    setShowNcForm(false);
                  } catch (err) { alert(`Error: ${err instanceof Error ? err.message : String(err)}`); }
                  finally { setNcSaving(false); }
                }}
                className={`w-full mt-2 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
              >
                {ncSaving ? "Saving..." : "Create Credit Note"}
              </button>
            </Modal>
          )}
        </div>
      ) : subTab === "recibos" ? (
        <div>
          {/* Los recibos no se crean aqui: se emiten desde el pago de la
              factura. Esta lista es para buscar y reimprimir uno. */}
          <div className="flex items-center gap-2 mb-3">
            <div className="relative flex-1">
              <input value={recQ} onChange={(e) => setRecQ(e.target.value)} placeholder="Search by client..." className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
              {recQ && <button onClick={() => setRecQ("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button>}
            </div>
          </div>
          {(() => {
            const recs = recibos
              .filter((r) => !recQ || r.cli.toLowerCase().includes(recQ.toLowerCase()) || String(r.num).includes(recQ))
              .sort((a, b) => b.num - a.num);
            return recs.length ? (
              <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
                {recs.map((r, i) => (
                  <div
                    key={r.id}
                    onClick={() => router.push(`/recibos/${r.id}`)}
                    className={`grid grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-secondary/30 group ${i > 0 ? "border-t border-border" : ""}`}
                  >
                    <div className="shrink-0">
                      <div className="text-xs font-mono font-semibold text-[#a3814e] whitespace-nowrap">RC #{String(r.num).padStart(4, "0")}</div>
                      <div className="text-[11px] text-muted-foreground whitespace-nowrap">{fdate(r.fecha)}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-card-foreground truncate tracking-tight">{r.cli}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {(r.lineas || []).map((l) => `#${String(l.factura_num).padStart(4, "0")}`).join(", ") || "—"}
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <div className="flex flex-col items-end gap-0.5">
                        <span className="text-sm font-bold tabular-nums text-card-foreground">{fmt(r.monto)}</span>
                        {r.metodo && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-secondary text-secondary-foreground">{r.metodo}</span>
                        )}
                      </div>
                      {!readOnly && (
                        <button
                          onClick={(e) => { e.stopPropagation(); if (confirm("Delete this receipt? The payment stays recorded on its invoice.")) deleteRecibo(r.id); }}
                          className="opacity-0 group-hover:opacity-100 text-destructive text-sm px-1"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="bg-card rounded-3xl p-3.5 border border-border mb-3">
                <p className="text-sm text-muted-foreground text-center">No receipts yet.</p>
                <p className="text-xs text-muted-foreground/70 text-center mt-1">Open a paid invoice and tap “Receipt” next to a payment.</p>
              </div>
            );
          })()}
        </div>
      ) : subTab === "remitos" ? (
        <div>
          {(() => {
            const sent = [...remitos].filter(r => r.enviado).sort((a, b) => b.num - a.num);
            return sent.length ? (
              <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
                {sent.map((r, i) => (
                  <button
                    key={r.id}
                    onClick={() => router.push(`/remitos/${r.id}`)}
                    className={`w-full grid grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2.5 hover:bg-secondary/30 text-left ${i > 0 ? "border-t border-border" : ""}`}
                  >
                    <div className="shrink-0">
                      <div className="text-xs font-mono font-semibold text-[#a3814e] whitespace-nowrap">R #{String(r.num).padStart(4, "0")}</div>
                      <div className="text-[11px] text-muted-foreground whitespace-nowrap">{fdate(r.fecha)}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-card-foreground truncate tracking-tight">{r.cli}</div>
                      <div className="text-[11px] text-muted-foreground truncate">Order #{r.orden_num}</div>
                    </div>
                    <div className="flex flex-col items-end gap-0.5 shrink-0">
                      <Badge e="Delivered" />
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="bg-card rounded-3xl p-3.5 border border-border mb-3"><p className="text-sm text-muted-foreground text-center">No sent remitos yet.</p></div>
            );
          })()}
        </div>
      ) : (
      <div>
      <div className="flex items-center gap-2 mb-3">
        <div className="relative flex-1">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Client, invoice # or amount..."
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
          />
          {q && <button onClick={() => setQ("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button>}
        </div>
        <button
          onClick={() => router.push("/reportes/facturas-pendientes")}
          title="Aging report"
          className="shrink-0 w-10 h-10 rounded-xl bg-card border border-border flex items-center justify-center text-[#4a6741]"
        >
          <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 3v18h18" />
            <path d="M18.7 8l-5.1 5.2-3-3L7 14" />
          </svg>
        </button>
      </div>
      {!readOnly && <AddPillButton className={ADD_PILL_POS} aria-label="New invoice" onClick={() => setShow(true)} />}
      {filtered.length ? (
        <div className="bg-card border border-border rounded-3xl overflow-hidden">
          {visibleFacturas.map((f, i) => (
            <div
              key={f.id}
              onClick={() => router.push(`/facturas/${f.id}`)}
              className={`grid grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-secondary/30 ${i > 0 ? "border-t border-border" : ""}`}
            >
              {/* Columna 1: numero de factura sobre la fecha */}
              <div className="shrink-0">
                <div className="text-xs font-mono font-semibold text-[#a3814e] whitespace-nowrap">#{String(f.num).padStart(4, "0")}</div>
                <div className="text-[11px] text-muted-foreground whitespace-nowrap">{fdate(f.fecha)}</div>
              </div>
              {/* Columna 2: codigo de cliente sobre el nombre */}
              <div className="min-w-0">
                <div className="text-[11px] font-mono text-muted-foreground">{clienteCodigo(f.cli) !== "—" ? clienteCodigo(f.cli) : ""}</div>
                <div className="text-sm font-semibold text-card-foreground truncate tracking-tight">{f.cli}</div>
              </div>
              {/* Columna 3: monto sobre el estado */}
              <div className="flex flex-col items-end gap-0.5 shrink-0">
                <span className="text-sm font-bold text-card-foreground tabular-nums">{fmt(f.total)}</span>
                <Badge e={f.estado} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-card rounded-3xl p-3.5 border border-border">
          <Empty text="No invoices. Tap + to create one." />
        </div>
      )}
      <LoadMoreButton hasMore={hasMore} remaining={remaining} onClick={loadMore} />

      {show && !readOnly && (
        <Modal title="New Invoice" onClose={() => setShow(false)}>
          <Field label="Client">
            <select
              value={clienteSeleccionado}
              onChange={(e) => setClienteSeleccionado(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">Select...</option>
              {clientes.map((c) => (
                <option key={c.id} value={c.nom}>
                  {c.nom}
                </option>
              ))}
            </select>
          </Field>
          <Row2>
            <Field label="Delivery date">
              {proximasFechasEntrega.length ? (
                <select
                  value={fecha}
                  onChange={(e) => setFecha(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="">Select...</option>
                  {proximasFechasEntrega.map((f) => (
                    <option key={f} value={f}>
                      {fdate(f)}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No delivery days marked — add one from the Calendar.
                </p>
              )}
            </Field>
            <Field label="Status">
              <select
                value={estado}
                onChange={(e) => setEstado(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              >
                <option>Pending</option>
                <option>Paid</option>
                <option>In Review</option>
              </select>
            </Field>
          </Row2>
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-muted-foreground">Products</div>
            <div className="flex gap-1">
              {["all", ...almacenes.filter((a) => a.activo).map((a) => a.id)].map((a) => (
                <button
                  key={a}
                  onClick={() => { setInvAlmacen(a); setInvSearches(lineas.map(() => "")); }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${invAlmacen === a ? "bg-primary text-primary-foreground border-primary" : "bg-card text-card-foreground border-border"}`}
                >
                  {a === "all" ? "All" : almacenInfo(almacenes, a).nombre}
                </button>
              ))}
            </div>
          </div>
          {lineas.map((l, i) => {
            const selectedProd = productos.find((p) => p.id === l.prodId);
            const srch = invSearches[i] ?? "";
            const sugeridos = getInvSugeridos(srch);
            const isFocused = invFocus === i;
            return (
              <div key={i} className="mb-2 bg-muted rounded-lg p-2">
                <div className="flex gap-1.5 items-center">
                  <div className="flex-[2] relative">
                    {selectedProd ? (
                      <div className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-primary bg-card text-card-foreground text-sm">
                        <span className="flex-1 truncate">
                          {selectedProd.sku ? `${selectedProd.sku} — ` : ""}{selectedProd.nom}
                        </span>
                        <button
                          onClick={() => {
                            setLineas((ls) => ls.map((x, j) => j === i ? { ...x, prodId: "" } : x));
                            setInvSearches((ss) => ss.map((s, j) => j === i ? "" : s));
                          }}
                          className="text-muted-foreground text-xs ml-1"
                        >
                          X
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="relative">
                          <input
                            type="text"
                            placeholder="Search product..."
                            value={srch}
                            onChange={(e) => setInvSearches((ss) => ss.map((s, j) => j === i ? e.target.value : s))}
                            onFocus={() => setInvFocus(i)}
                            onBlur={() => setTimeout(() => setInvFocus(null), 200)}
                            className="w-full px-2.5 py-2 pr-7 rounded-lg border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
                          />
                          {srch && <button onMouseDown={(e) => { e.preventDefault(); setInvSearches((ss) => ss.map((s, j) => j === i ? "" : s)); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-lg leading-none">×</button>}
                        </div>
                        {isFocused && sugeridos.length > 0 && (
                          <div className="absolute left-0 right-0 top-full mt-1 bg-card border border-border rounded-lg shadow-lg z-50 max-h-48 overflow-y-auto">
                            {sugeridos.map((p) => (
                              <button
                                key={p.id}
                                onMouseDown={() => {
                                  setLineas((ls) => ls.map((x, j) => j === i ? { ...x, prodId: p.id } : x));
                                  setInvSearches((ss) => ss.map((s, j) => j === i ? "" : s));
                                  setInvFocus(null);
                                }}
                                className="w-full text-left px-3 py-2 text-sm hover:bg-muted border-b border-border last:border-0 text-card-foreground"
                              >
                                <span className="font-medium uppercase">{p.sku ? `${p.sku} — ` : ""}{p.nom}</span>
                                <span className={listaCliente?.precios?.[p.id] !== undefined ? "text-[#b09060] font-semibold ml-1" : "text-muted-foreground ml-1"}>{fmt(precioCliente(p))}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={l.qty}
                    onChange={(e) =>
                      setLineas((ls) =>
                        ls.map((x, j) =>
                          j === i ? { ...x, qty: Math.max(1, Number(e.target.value)) } : x
                        )
                      )
                    }
                    autoComplete="off"
                    className="w-14 px-1.5 py-2 rounded-lg border border-input bg-card text-card-foreground text-sm text-center outline-none"
                  />
                  <button
                    onClick={() => {
                      setLineas((ls) => ls.filter((_, j) => j !== i));
                      setInvSearches((ss) => ss.filter((_, j) => j !== i));
                    }}
                    className="bg-transparent border-none text-lg cursor-pointer text-muted-foreground"
                  >
                    X
                  </button>
                </div>
              </div>
            );
          })}
          <button
            onClick={() => {
              setLineas((l) => [...l, { prodId: "", qty: 1 }]);
              setInvSearches((ss) => [...ss, ""]);
            }}
            className="w-full px-4 py-2.5 rounded-xl bg-card border border-border text-card-foreground font-medium text-sm mb-3"
          >
            + Add product
          </button>
          <div className="border-t border-border pt-2.5 text-right mb-3">
            <strong className="text-lg text-card-foreground">Total: {fmt(total)}</strong>
          </div>
          <div className="flex gap-2.5">
            <button
              onClick={() => setShow(false)}
              className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
            >
              {saving ? "Saving..." : "Save Invoice"}
            </button>
          </div>
        </Modal>
      )}
      </div>
      )}
    </div>
  );
};

// ------------------------------
// Clientes
const Clientes = () => {
  const router = useRouter();
  const { clientes, addCliente, addClientesBulk, deleteCliente, updateCliente, facturas, notasCredito, vendedores, readOnly } = useData();
  const [showVendedores, setShowVendedores] = useState(false);
  const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<"codigo_cliente" | "nom">("codigo_cliente");
  const [cliColumnas, setCliColumnas] = useState<1 | 3>(1);
  const [showTopClientes, setShowTopClientes] = useState(false);
  const [show, setShow] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [fotoLocal, setFotoLocal] = useState("");
  const [showCropModal, setShowCropModal] = useState(false);
  const [cropImage, setCropImage] = useState("");
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [bulkRows, setBulkRows] = useState<ClienteBulkRow[]>([]);
  const [bulkErr, setBulkErr] = useState("");
  const [bulkSaving, setBulkSaving] = useState(false);
  const [form, setForm] = useState({
    nom: "",
    codigo_cliente: "",
    tel: "",
    email: "",
    dir: "",
    ciudad: "",
    estado_dir: "",
    contacto: "",
    estado: "Active",
    abierto_sabados: false,
    foto_local: "",
    telefonos: [] as TelefonoContacto[],
    fax: "",
    vendedor_id: "" as string,
  });

  // Siguiente numero de cliente DENTRO del prefijo de un vendedor especifico
  // (cada vendedor numera sus clientes por separado, ej. 02-0001 aunque el
  // vendedor 01 ya tenga cientos de clientes).
  const nextCodigoClienteFor = (prefijo: string) => {
    let maxNum = 0;
    let width = 4;
    clientes.forEach((c) => {
      const m = (c.codigo_cliente || "").match(/^(\d+)-(\d+)$/);
      if (m && m[1] === prefijo) {
        const num = parseInt(m[2], 10);
        if (num > maxNum) { maxNum = num; width = m[2].length; }
      }
    });
    return `${prefijo}-${String(maxNum + 1).padStart(width, "0")}`;
  };

  const balanceCliente = (nom: string) => {
    const deuda = facturas
      .filter(f => f.cli === nom && !["Paid", "Completed", "Cancelled"].includes(f.estado))
      .reduce((acc, f) => {
        const pagado = (f.pagos || []).reduce((s, p) => s + p.monto, 0);
        return acc + Math.max(0, f.total - pagado);
      }, 0);
    const credito = notasCredito
      .filter(nc => nc.cli === nom && !nc.aplicada)
      .reduce((acc, nc) => acc + nc.monto, 0);
    return deuda - credito;
  };

  const filtered = useMemo(() => {
    const nq = normTag(q);
    const base = nq
      ? clientes.filter((c) =>
          normTag(
            `${c.nom} ${c.codigo_cliente || ""} ${c.dir || ""} ${c.ciudad || ""} ${c.estado_dir || ""}`
          ).includes(nq)
        )
      : clientes;
    const sorted = [...base];
    if (sortBy === "codigo_cliente") {
      sorted.sort((a, b) =>
        (a.codigo_cliente || "").localeCompare(b.codigo_cliente || "", "en", { numeric: true })
      );
    } else {
      sorted.sort((a, b) => a.nom.localeCompare(b.nom, "en"));
    }
    return sorted;
  }, [clientes, q, sortBy]);

  const { visible: visibleClientes, hasMore, remaining, loadMore } = usePagedList(filtered, [q, sortBy]);

  const handleFotoUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      setCropImage(e.target?.result as string);
      setShowCropModal(true);
      setZoom(1);
    };
    reader.readAsDataURL(file);
  };

  const handleCropComplete = (_: unknown, pixels: { x: number; y: number; width: number; height: number }) => {
    setCroppedAreaPixels(pixels);
  };

  const processCroppedImage = async () => {
    if (!cropImage) {
      alert("Please upload an image first");
      return;
    }

    try {
      // Convertir data URL a Blob sin usar fetch
      const byteString = atob(cropImage.split(",")[1]);
      const mimeType = cropImage.split(",")[0].split(":")[1].split(";")[0];
      const ab = new ArrayBuffer(byteString.length);
      const ia = new Uint8Array(ab);
      for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
      const blob = new Blob([ab], { type: mimeType });

      const bitmap = await createImageBitmap(blob);

      const sx = croppedAreaPixels?.x ?? 0;
      const sy = croppedAreaPixels?.y ?? 0;
      const sw = croppedAreaPixels?.width && croppedAreaPixels.width > 0 ? croppedAreaPixels.width : bitmap.width;
      const sh = croppedAreaPixels?.height && croppedAreaPixels.height > 0 ? croppedAreaPixels.height : bitmap.height;

      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 512;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 1024, 512);
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, 1024, 512);
      bitmap.close();

      let optimized = canvas.toDataURL("image/jpeg", 0.7);
      if (optimized.length > 500000) {
        const small = document.createElement("canvas");
        small.width = 800; small.height = 400;
        small.getContext("2d")?.drawImage(canvas, 0, 0, 800, 400);
        optimized = small.toDataURL("image/jpeg", 0.6);
      }

      setFotoLocal(optimized);
      setForm({ ...form, foto_local: optimized });
      setShowCropModal(false);
      setCropImage("");
    } catch (err) {
      console.error("[v0] Error:", err);
      alert("Error processing image. Please try again.");
    }
  };

  const reset = () => {
    setForm({ nom: "", codigo_cliente: "", tel: "", email: "", dir: "", ciudad: "", estado_dir: "", contacto: "", estado: "Active", abierto_sabados: false, foto_local: "", telefonos: [], fax: "", vendedor_id: "" });
    setFotoLocal("");
    setEditId(null);
    setShowCropModal(false);
    setCropImage("");
  };

  // Cerrar dropdown al tocar fuera
  useEffect(() => {
    if (!showAddMenu) return;
    const handler = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setShowAddMenu(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showAddMenu]);

  // Al cambiar el vendedor de un cliente NUEVO (nunca uno existente, para no
  // renumerar su codigo ya asignado), el numero de cliente se recalcula con
  // el prefijo del vendedor seleccionado.
  useEffect(() => {
    if (editId || !show) return;
    const v = vendedores.find((x) => x.id === form.vendedor_id);
    setForm((f) => ({ ...f, codigo_cliente: nextCodigoClienteFor(v?.prefijo || "01") }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.vendedor_id]);

  const openEdit = (c: Cliente) => {
    setEditId(c.id);
    setForm({
      nom: c.nom,
      codigo_cliente: c.codigo_cliente || "",
      tel: c.tel || "",
      email: c.email || "",
      dir: c.dir || "",
      ciudad: c.ciudad || "",
      estado_dir: c.estado_dir || "",
      contacto: c.contacto || "",
      estado: c.estado,
      abierto_sabados: c.abierto_sabados || false,
      foto_local: c.foto_local || "",
      telefonos: c.telefonos || [],
      fax: c.fax || "",
      vendedor_id: c.vendedor_id || "",
    });
    setFotoLocal(c.foto_local || "");
    setShow(true);
  };

  const handleSave = async () => {
    if (!form.nom.trim()) {
      alert("Enter the name");
      return;
    }
    if (!form.codigo_cliente.trim()) {
      alert("Enter the client number");
      return;
    }
    try {
      const payload = { ...form, vendedor_id: form.vendedor_id || null };
      if (editId) {
        await updateCliente(editId, payload);
      } else {
        await addCliente(payload);
      }
      reset();
      setShow(false);
    } catch (err) {
      alert(`Could not save the client: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div>
      {/* Header: buscador + botón + dropdown */}
      <div className="flex gap-2 mb-3">
        <div className="relative flex-1">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search clients..."
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
          />
          {q && <button onClick={() => setQ("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button>}
        </div>
        {!readOnly && (
          <div className="relative shrink-0" ref={addMenuRef}>
            <button
              onClick={() => setShowAddMenu((v) => !v)}
              className="w-10 h-10 flex items-center justify-center rounded-xl bg-primary text-primary-foreground text-xl font-light"
              aria-label="Add client"
            >
              +
            </button>
            {showAddMenu && (
              <div className="absolute right-0 top-12 z-20 bg-card border border-border rounded-3xl shadow-lg overflow-hidden min-w-[180px]"
                onBlur={() => setShowAddMenu(false)}
              >
                <button
                  className="w-full flex items-center gap-2.5 px-4 py-3 text-sm text-card-foreground hover:bg-muted text-left"
                  onClick={() => {
                    setShowAddMenu(false);
                    reset();
                    const defaultVendedor = vendedores.find((v) => v.activo) || null;
                    setForm((f) => ({
                      ...f,
                      vendedor_id: defaultVendedor?.id || "",
                      codigo_cliente: nextCodigoClienteFor(defaultVendedor?.prefijo || "01"),
                    }));
                    setShow(true);
                  }}
                >
                  <span className="text-base">+</span>
                  Add manually
                </button>
                <div className="h-px bg-border mx-3" />
                <button
                  className="w-full flex items-center gap-2.5 px-4 py-3 text-sm text-card-foreground hover:bg-muted text-left"
                  onClick={() => { setShowAddMenu(false); setBulkRows([]); setBulkErr(""); setShowBulk(true); }}
                >
                  <span className="text-base">↑</span>
                  Bulk Upload
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 mb-3">
        <label htmlFor="sortByCliente" className="text-xs text-muted-foreground shrink-0">
          Sort by
        </label>
        <select
          id="sortByCliente"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as "codigo_cliente" | "nom")}
          className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="nom">Name A-Z</option>
          <option value="codigo_cliente">Client Number A-Z</option>
        </select>
        <div className="inline-flex backdrop-blur-md bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5 shrink-0">
          <button
            onClick={() => setCliColumnas(1)}
            aria-label="1 column"
            className={`px-2.5 py-1 rounded-full text-xs font-bold transition-all ${cliColumnas === 1 ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}
          >
            ▤ 1
          </button>
          <button
            onClick={() => setCliColumnas(3)}
            aria-label="3 columns"
            className={`px-2.5 py-1 rounded-full text-xs font-bold transition-all ${cliColumnas === 3 ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}
          >
            ▦ 3
          </button>
        </div>
        <span className="text-xs text-muted-foreground shrink-0">{filtered.length} cli.</span>
      </div>
      <div className="flex gap-2 mb-3">
        <button
          onClick={() => setShowTopClientes(true)}
          className="flex-1 py-2.5 rounded-xl border border-border bg-card text-sm font-bold text-primary flex items-center justify-center gap-1.5"
        >
          ⭐ Top 10 Clients
        </button>
        <button
          onClick={() => setShowVendedores(true)}
          className="flex-1 py-2.5 rounded-xl border border-border bg-card text-sm font-bold text-primary flex items-center justify-center gap-1.5"
        >
          🧑‍💼 Salespeople
        </button>
      </div>
      {showVendedores && <VendedoresModal onClose={() => setShowVendedores(false)} />}
      {showTopClientes && (
        <Modal title="Top 10 Clients" onClose={() => setShowTopClientes(false)}>
          <div className="text-[11px] text-muted-foreground mb-2 -mt-1">
            Last 6 months · 60% volume + 40% payment — COD is best, under 30 days is good, over 30 days hurts the score
          </div>
          <div className="border border-border rounded-3xl overflow-hidden -mx-1">
            <TopClientesLista facturas={facturas} />
          </div>
        </Modal>
      )}
      {filtered.length ? (
        cliColumnas === 3 ? (
          <div className="grid grid-cols-3 gap-2 mb-3">
            {visibleClientes.map((c) => (
              <div
                key={c.id}
                onClick={() => router.push(`/clientes/${c.id}`)}
                className="bg-card border border-border rounded-3xl overflow-hidden cursor-pointer hover:border-primary transition-colors"
              >
                <div className="w-full aspect-square bg-gradient-to-b from-secondary to-secondary-foreground flex items-center justify-center overflow-hidden">
                  {c.foto_local ? (
                    <img src={c.foto_local} alt={c.nom} loading="lazy" className="w-full h-full object-cover" />
                  ) : (
                    <div className="text-3xl">🏪</div>
                  )}
                </div>
                <div className="p-2">
                  <div className="text-[11px] font-bold uppercase text-card-foreground truncate leading-tight">{c.nom}</div>
                  {c.codigo_cliente && (
                    <div className="text-[10px] font-mono text-muted-foreground">#{c.codigo_cliente}</div>
                  )}
                  <Badge e={c.estado} />
                  {(() => { const b = balanceCliente(c.nom); return b > 0 ? <div className="text-[10px] font-bold text-amber-700 mt-0.5">{fmt(b)}</div> : null; })()}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-2.5">
            {visibleClientes.map((c) => (
              <div key={c.id} className="bg-card rounded-3xl border border-border overflow-hidden">
                {/* Banner - clickeable */}
                <div
                  onClick={() => router.push(`/clientes/${c.id}`)}
                  className="w-full h-32 bg-gradient-to-r from-secondary to-secondary-foreground flex items-center justify-center relative overflow-hidden cursor-pointer hover:opacity-90 transition-opacity"
                >
                  {c.foto_local ? (
                    <img src={c.foto_local} alt={c.nom} loading="lazy" className="w-full h-full object-cover" />
                  ) : (
                    <div className="text-4xl">🏪</div>
                  )}
                </div>
                {/* Content */}
                <div className="p-3.5">
                  <div
                    onClick={() => router.push(`/clientes/${c.id}`)}
                    className="flex items-start justify-between gap-2.5 mb-2 cursor-pointer hover:opacity-80 transition-opacity"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-bold uppercase tracking-wide text-card-foreground">{c.nom}</div>
                      {c.codigo_cliente && (
                        <div className="text-xs font-mono text-muted-foreground">#{c.codigo_cliente}</div>
                      )}
                      <div className="text-xs text-muted-foreground">
                        {c.email || c.tel || "No contact"}
                      </div>
                    </div>
                    <Badge e={c.estado} />
                  </div>
                  {(c.dir || c.ciudad) && (
                    <div className="text-xs text-muted-foreground mb-1">
                      📍 {[c.dir, c.ciudad, c.estado_dir].filter(Boolean).join(", ")}
                    </div>
                  )}
                  {c.contacto && (
                    <div className="text-xs text-muted-foreground mb-2.5">👤 {c.contacto}</div>
                  )}
                  {c.abierto_sabados && (
                    <div className="inline-block text-xs font-medium text-primary bg-secondary px-2 py-0.5 rounded-full mb-2.5">
                      Open on Saturdays
                    </div>
                  )}
                  {(() => {
                    const bal = balanceCliente(c.nom);
                    return bal !== 0 ? (
                      <div className={`flex items-center justify-between px-3 py-2 rounded-xl mb-2.5 ${bal > 0 ? "bg-amber-50 border border-amber-200" : "bg-green-50 border border-green-200"}`}>
                        <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Pending Balance</span>
                        <span className={`text-sm font-bold ${bal > 0 ? "text-amber-700" : "text-green-700"}`}>{bal < 0 ? "-" : ""}{fmt(Math.abs(bal))}</span>
                      </div>
                    ) : null;
                  })()}
                  {!readOnly && (
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => openEdit(c)}
                        className="flex-1 px-2.5 py-1.5 rounded-full backdrop-blur-md bg-primary/85 border border-white/30 shadow-sm hover:bg-primary/95 active:scale-[0.97] transition-all text-primary-foreground text-xs font-bold"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => {
                          if (confirm("Delete client?")) {
                            deleteCliente(c.id).catch((err) =>
                              alert(`Could not delete the client: ${err instanceof Error ? err.message : String(err)}`)
                            );
                          }
                        }}
                        className="flex-1 px-2.5 py-1.5 rounded-full backdrop-blur-md bg-red-50/80 border border-red-200/60 shadow-sm hover:bg-red-100/80 active:scale-[0.97] transition-all text-destructive text-xs font-bold"
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="bg-card rounded-3xl p-3.5 border border-border">
          <Empty text="No clients. Tap + to add one." />
        </div>
      )}
      <LoadMoreButton hasMore={hasMore} remaining={remaining} onClick={loadMore} />

      {show && (
        <Modal title={editId ? "Edit Client" : "New Client"} onClose={() => { reset(); setShow(false); }}>
          <Field label="Store photo">
            <div
              onClick={() => document.getElementById("fotoClienteInput")?.click()}
              className="w-full h-24 rounded-xl border-2 border-dashed border-border flex items-center justify-center cursor-pointer bg-white mb-1"
            >
              {fotoLocal ? (
                <img
                  src={fotoLocal}
                  alt="Preview"
                  className="w-full h-full object-cover rounded-lg"
                  onError={() => {
                    console.log("[v0] Photo failed to load - may be corrupted or too large");
                    // Don't clear it, just leave it as is and let user replace it
                  }}
                />
              ) : (
                <div className="text-center">
                  <div className="text-2xl">📸</div>
                  <div className="text-xs text-muted-foreground mt-1">Tap to add photo</div>
                </div>
              )}
            </div>
            <input
              id="fotoClienteInput"
              type="file"
              accept="image/*"
              onChange={(e) => handleFotoUpload(e.target.files?.[0])}
              className="hidden"
            />
          </Field>
          <Field label="Name *">
            <input
              value={form.nom}
              onChange={(e) => setForm({ ...form, nom: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          {!editId && vendedores.length > 0 && (
            <Field label="Salesperson">
              <select
                value={form.vendedor_id}
                onChange={(e) => setForm({ ...form, vendedor_id: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              >
                {vendedores.filter((v) => v.activo).map((v) => (
                  <option key={v.id} value={v.id}>{v.nombre} ({v.prefijo})</option>
                ))}
              </select>
            </Field>
          )}
          <Row2>
            <Field label="Client Number *">
              <input
                value={form.codigo_cliente}
                onChange={(e) => setForm({ ...form, codigo_cliente: e.target.value })}
                readOnly={!editId}
                placeholder="E.g. 01-0001"
                autoComplete="off"
                className={`w-full px-3 py-2.5 rounded-xl border border-input text-base font-mono outline-none focus:ring-2 focus:ring-ring ${
                  !editId ? "bg-muted text-muted-foreground cursor-not-allowed" : "bg-card text-card-foreground"
                }`}
              />
              {!editId && (
                <p className="text-[11px] text-muted-foreground mt-1">Assigned automatically</p>
              )}
            </Field>
            <Field label="Phone">
              <input
                value={form.tel}
                onChange={(e) => setForm({ ...form, tel: formatPhone(e.target.value) })}
                placeholder="(xxx) xxx-xxxx"
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
          </Row2>
          {/* Additional phone numbers */}
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Contact Numbers</div>
            {(form.telefonos || []).map((t, i) => (
              <div key={i} className="flex flex-col gap-1.5 mb-2.5 p-2.5 rounded-xl border border-border bg-background">
                <div className="flex gap-1.5 items-center">
                  <select
                    value={t.rol}
                    onChange={(e) => setForm({ ...form, telefonos: (form.telefonos || []).map((x, j) => j === i ? { ...x, rol: e.target.value } : x) })}
                    className="px-2 py-2 rounded-lg border border-input bg-card text-card-foreground text-xs outline-none focus:ring-2 focus:ring-ring shrink-0"
                  >
                    <option>Store</option>
                    <option>Manager</option>
                    <option>Owner</option>
                    <option>Payments</option>
                    <option>Places orders</option>
                  </select>
                  <input
                    value={t.num}
                    onChange={(e) => setForm({ ...form, telefonos: (form.telefonos || []).map((x, j) => j === i ? { ...x, num: formatPhone(e.target.value) } : x) })}
                    placeholder="(xxx) xxx-xxxx"
                    autoComplete="off"
                    className="flex-1 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
                  />
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, telefonos: (form.telefonos || []).filter((_, j) => j !== i) })}
                    className="text-muted-foreground text-lg px-1 leading-none hover:text-card-foreground"
                  >
                    ×
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <input
                    value={t.nombre || ""}
                    onChange={(e) => setForm({ ...form, telefonos: (form.telefonos || []).map((x, j) => j === i ? { ...x, nombre: e.target.value } : x) })}
                    placeholder="Name (Pete, Rafael…)"
                    autoComplete="off"
                    className="flex-1 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
                  />
                  <input
                    value={t.establecimiento || ""}
                    onChange={(e) => setForm({ ...form, telefonos: (form.telefonos || []).map((x, j) => j === i ? { ...x, establecimiento: e.target.value } : x) })}
                    placeholder="Establishment / location"
                    autoComplete="off"
                    className="flex-1 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setForm({ ...form, telefonos: [...(form.telefonos || []), { rol: "Manager", num: "" }] })}
              className="text-xs text-primary font-semibold mt-0.5"
            >
              + Add contact number
            </button>
          </div>
          <Field label="Fax">
            <input
              value={form.fax || ""}
              onChange={(e) => setForm({ ...form, fax: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Email">
            <input
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Address">
            <input
              value={form.dir}
              onChange={(e) => setForm({ ...form, dir: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Row2>
            <Field label="City">
              <input
                value={form.ciudad}
                onChange={(e) => setForm({ ...form, ciudad: e.target.value })}
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
            <Field label="State">
              <input
                value={form.estado_dir}
                onChange={(e) => setForm({ ...form, estado_dir: e.target.value })}
                placeholder="E.g. New York"
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
          </Row2>
          <Field label="Contact">
            <input
              value={form.contacto}
              onChange={(e) => setForm({ ...form, contacto: e.target.value })}
              placeholder="Contact person's name"
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Client Status">
            <select
              value={form.estado}
              onChange={(e) => setForm({ ...form, estado: e.target.value })}
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            >
              <option>Active</option>
              <option>Inactive</option>
              <option>Waiting</option>
            </select>
          </Field>
          <div className="mt-1 p-3 bg-muted rounded-xl flex items-center justify-between">
            <span className="text-sm font-medium text-card-foreground">Open on Saturdays</span>
            <button
              type="button"
              onClick={() => setForm({ ...form, abierto_sabados: !form.abierto_sabados })}
              className={`relative w-12 h-7 rounded-full transition-all ${
                form.abierto_sabados ? "bg-primary" : "bg-gray-300"
              }`}
            >
              <div
                className={`absolute top-1 w-5 h-5 bg-white rounded-full transition-all ${
                  form.abierto_sabados ? "right-1" : "left-1"
                }`}
              />
            </button>
          </div>
          <div className="flex gap-2.5 mt-3.5">
            <button
              onClick={() => { reset(); setShow(false); }}
              className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY}`}
            >
              {editId ? "Save Changes" : "Save Client"}
            </button>
          </div>
        </Modal>
      )}
      {showCropModal && cropImage && (
        <Modal onClose={() => setShowCropModal(false)}>
          <div className="p-4 bg-card rounded-xl max-w-md w-full">
            <h2 className="text-xl font-bold mb-4">Adjust your photo</h2>
            <div style={{ position: "relative", width: "100%", height: "300px" }} className="mb-4 rounded-lg overflow-hidden bg-black">
              <Cropper
                image={cropImage}
                crop={crop}
                zoom={zoom}
                aspect={1024 / 512}
                onCropChange={setCrop}
                onCropComplete={handleCropComplete}
                onZoomChange={setZoom}
                objectFit="contain"
              />
            </div>
            <div className="mb-4">
              <label className="text-sm font-medium mb-2 block">Zoom: {(zoom * 100).toFixed(0)}%</label>
              <input
                type="range"
                min={1}
                max={3}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(parseFloat(e.target.value))}
                className="w-full"
              />
            </div>
            <div className="flex gap-2.5">
              <button
                onClick={() => setShowCropModal(false)}
                className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
              >
                Cancel
              </button>
              <button
                onClick={processCroppedImage}
                className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY}`}
              >
                Save photo
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal Subir Clientes A Granel */}
      {showBulk && (
        <Modal title="Bulk Upload Clients" onClose={() => setShowBulk(false)}>
          <div className="text-sm text-muted-foreground mb-3 leading-relaxed">
            Upload an Excel file (.xlsx) with these columns:{" "}
            <span className="font-medium text-card-foreground">
              Client Number, Name, Address, City, State, Contact, Phone, Email, Open Saturdays
            </span>. (State = the address state/province, e.g. "NY").
          </div>
          <button
            onClick={async () => {
              const XLSX = await import("xlsx");
              const ws = XLSX.utils.aoa_to_sheet([
                ["Client Number", "Name", "Address", "City", "State", "Contact", "Phone", "Email", "Open Saturdays"],
                ["CLI-0001", "Hamilton Meat Market", "123 St Nicholas Ave", "New York", "NY", "Hamilton Diaz", "2125550199", "hamilton@example.com", "Yes"],
              ]);
              const wb = XLSX.utils.book_new();
              XLSX.utils.book_append_sheet(wb, ws, "Clients");
              XLSX.writeFile(wb, "clients_template.xlsx");
            }}
            className="w-full px-4 py-2.5 rounded-xl bg-secondary text-secondary-foreground font-medium text-sm mb-3"
          >
            Download sample template
          </button>
          <div
            onClick={() => document.getElementById("clienteExcelInput")?.click()}
            className="w-full h-28 rounded-xl border-2 border-dashed border-border flex flex-col items-center justify-center cursor-pointer bg-muted mb-3"
          >
            <div className="text-2xl">📊</div>
            <div className="text-sm text-muted-foreground mt-1">Tap to select Excel file</div>
          </div>
          <input
            id="clienteExcelInput"
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setBulkErr("");
              try {
                const XLSX = await import("xlsx");
                const buf = await file.arrayBuffer();
                const wb = XLSX.read(buf, { type: "array" });
                const ws = wb.Sheets[wb.SheetNames[0]];
                const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });
                if (!json.length) { setBulkErr("The file is empty."); return; }
                const normH = (s: string) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
                const headers = Object.keys(json[0]);
                const find = (aliases: string[]) => headers.find(h => aliases.includes(normH(h))) ?? null;
                const kNom = find(["nombre", "nom", "name", "cliente", "client", "razon"]);
                if (!kNom) { setBulkErr("Couldn't find the 'Name' column. Check the headers or download the template."); return; }
                const kCod = find(["numerodecliente", "numerocliente", "codigodecliente", "codigocliente", "codigo", "numero", "rfc", "clientnumber", "clientno", "number"]);
                if (!kCod) { setBulkErr("Couldn't find the 'Client Number' column. Check the headers or download the template."); return; }
                const kTel = find(["telefono", "tel", "phone"]);
                const kEmail = find(["email", "correo"]);
                const kDir = find(["direccion", "dir", "address"]);
                const kCiudad = find(["ciudad", "city"]);
                const kEstDir = find(["estado", "state", "provincia"]);
                const kContacto = find(["contacto", "persona", "personadecontacto", "contact"]);
                const kSab = find(["abiertosabados", "abiertolossabados", "sabados", "sabado", "opensaturdays", "saturdays"]);
                const rows: ClienteBulkRow[] = json.map((r) => {
                  const nom = String(kNom ? r[kNom] : "").trim();
                  const codigo_cliente = String(kCod ? r[kCod] : "").trim();
                  const sabVal = normH(String(kSab ? r[kSab] : ""));
                  let err: string | undefined;
                  if (!nom) err = "Missing name";
                  else if (!codigo_cliente) err = "Missing client number";
                  return {
                    nom,
                    codigo_cliente,
                    tel: String(kTel ? r[kTel] : "").trim(),
                    email: String(kEmail ? r[kEmail] : "").trim(),
                    dir: String(kDir ? r[kDir] : "").trim(),
                    ciudad: String(kCiudad ? r[kCiudad] : "").trim(),
                    estado_dir: String(kEstDir ? r[kEstDir] : "").trim(),
                    contacto: String(kContacto ? r[kContacto] : "").trim(),
                    estado: "Active",
                    abierto_sabados: ["si", "s", "yes", "y", "true", "1", "x"].includes(sabVal),
                    foto_local: "",
                    _error: err,
                  };
                });
                setBulkRows(rows);
              } catch {
                setBulkErr("Couldn't read the file. Make sure it's a valid Excel file (.xlsx).");
              }
            }}
          />
          {bulkErr && (
            <div className="text-sm text-destructive mb-3 bg-red-50 rounded-lg px-3 py-2">{bulkErr}</div>
          )}
          {bulkRows.length > 0 && (
            <>
              <div className="text-sm font-semibold text-card-foreground mb-2">
                Preview ({bulkRows.filter(r => !r._error).length} of {bulkRows.length} valid)
              </div>
              <div className="max-h-60 overflow-auto rounded-xl border border-border mb-3">
                <table className="w-full text-xs">
                  <thead className="bg-muted sticky top-0">
                    <tr className="text-left text-muted-foreground">
                      <th className="px-2 py-1.5 font-medium">Status</th>
                      <th className="px-2 py-1.5 font-medium">Name</th>
                      <th className="px-2 py-1.5 font-medium">Client No.</th>
                      <th className="px-2 py-1.5 font-medium">Phone</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkRows.map((r, i) => (
                      <tr key={i} className={`border-t border-border ${r._error ? "bg-red-50" : "bg-green-50"}`}>
                        <td className="px-2 py-1.5">
                          {r._error ? <span className="text-destructive">✕</span> : <span className="text-green-600">✓</span>}
                        </td>
                        <td className="px-2 py-1.5 text-card-foreground max-w-[120px] truncate">
                          {r.nom || <span className="text-destructive italic">No name</span>}
                          {r._error && <div className="text-xs text-destructive">{r._error}</div>}
                        </td>
                        <td className="px-2 py-1.5 text-muted-foreground font-mono">{r.codigo_cliente || "—"}</td>
                        <td className="px-2 py-1.5 text-muted-foreground">{r.tel || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                disabled={bulkSaving || !bulkRows.some(r => !r._error)}
                onClick={async () => {
                  const valid = bulkRows.filter(r => !r._error);
                  setBulkSaving(true);
                  try {
                    const n = await addClientesBulk(valid.map(({ _error, ...rest }) => rest));
                    alert(`${n} clients imported successfully.`);
                    setShowBulk(false);
                    setBulkRows([]);
                  } catch (err) {
                    setBulkErr(`Error saving: ${err instanceof Error ? err.message : "Unknown error"}`);
                  } finally {
                    setBulkSaving(false);
                  }
                }}
                className="w-full px-4 py-3 rounded-xl bg-primary text-primary-foreground font-bold text-sm disabled:opacity-50"
              >
                {bulkSaving ? "Importing..." : `Import ${bulkRows.filter(r => !r._error).length} clients`}
              </button>
            </>
          )}
        </Modal>
      )}
    </div>
  );
};

// ------------------------------
// Listas de precios por cliente
// ------------------------------
const ListasPreciosModal = ({ onClose }: { onClose: () => void }) => {
  const { listasPrecios, addListaPrecio, updateListaPrecio, deleteListaPrecio, asignarListaAClientes, clientes, productos, readOnly } = useData();
  const [selId, setSelId] = useState<string | null>(null);
  const [nuevoNombre, setNuevoNombre] = useState("");
  const [seccion, setSeccion] = useState<"productos" | "clientes">("productos");
  const [prodSearch, setProdSearch] = useState("");
  const [cliSearch, setCliSearch] = useState("");
  const [saving, setSaving] = useState(false);

  const lista = listasPrecios.find((l) => l.id === selId) || null;
  const clientesAsignados = (id: string) => clientes.filter((c) => c.lista_precio_id === id);

  const crearLista = async () => {
    const nombre = nuevoNombre.trim();
    if (!nombre || saving) return;
    setSaving(true);
    try {
      const l = await addListaPrecio({ nombre, precios: {} });
      setNuevoNombre("");
      setSelId(l.id);
      setSeccion("productos");
    } catch (err) {
      alert("Error creating list: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  // Guarda el precio especial de un producto en la lista (vacio o 0 = quitarlo)
  const setPrecioLista = async (prodId: string, valor: string) => {
    if (!lista) return;
    const num = Number(String(valor).replace(",", "."));
    const precios = { ...lista.precios };
    const actual = precios[prodId];
    const nuevo = !valor.trim() || !num || num <= 0 ? undefined : Math.round(num * 100) / 100;
    if (nuevo === actual) return;
    if (nuevo === undefined) delete precios[prodId];
    else precios[prodId] = nuevo;
    try {
      await updateListaPrecio(lista.id, { nombre: lista.nombre, precios });
    } catch (err) {
      alert("Error saving price: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const borrarLista = async () => {
    if (!lista) return;
    const n = clientesAsignados(lista.id).length;
    if (!confirm(`Delete list "${lista.nombre}"?${n ? ` ${n} client(s) will go back to base prices.` : ""}`)) return;
    try {
      await deleteListaPrecio(lista.id);
      setSelId(null);
    } catch (err) {
      alert("Error deleting list: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const toggleCliente = async (c: Cliente) => {
    if (!lista) return;
    try {
      await asignarListaAClientes(c.lista_precio_id === lista.id ? null : lista.id, [c.id]);
    } catch (err) {
      alert("Error assigning list: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  // Productos: los que ya tienen precio especial primero; busqueda flexible
  const prodResultadosTodos = useMemo(() => {
    if (!lista) return [];
    return prodSearch.trim()
      ? flexibleSearch(productos, prodSearch, (p) => [p.nom, p.sku, p.barcode, p.fabricante].filter(Boolean).join(" "), (p) => p.nom)
      : [...productos].sort((a, b) => {
          const aIn = lista.precios[a.id] !== undefined ? 0 : 1;
          const bIn = lista.precios[b.id] !== undefined ? 0 : 1;
          if (aIn !== bIn) return aIn - bIn;
          return (a.sku || "").localeCompare(b.sku || "", "en", { numeric: true }) || a.nom.localeCompare(b.nom, "en");
        });
  }, [lista, prodSearch, productos]);
  const { visible: prodResultados, hasMore: prodHasMore, remaining: prodRemaining, loadMore: prodLoadMore } = usePagedList(
    prodResultadosTodos,
    [lista?.id, prodSearch]
  );

  // Clientes: los asignados a ESTA lista primero
  const cliResultadosTodos = useMemo(() => {
    return cliSearch.trim()
      ? clientes.filter((c) => normTag(`${c.nom} ${c.codigo_cliente || ""} ${c.ciudad || ""}`).includes(normTag(cliSearch)))
      : lista
        ? [...clientes].sort((a, b) => {
            const aIn = a.lista_precio_id === lista.id ? 0 : 1;
            const bIn = b.lista_precio_id === lista.id ? 0 : 1;
            if (aIn !== bIn) return aIn - bIn;
            return a.nom.localeCompare(b.nom, "en");
          })
        : clientes;
  }, [clientes, cliSearch, lista]);
  const { visible: cliResultados, hasMore: cliHasMore, remaining: cliRemaining, loadMore: cliLoadMore } = usePagedList(
    cliResultadosTodos,
    [lista?.id, cliSearch]
  );

  return (
    <Modal title={lista ? lista.nombre : "Price Lists"} onClose={onClose}>
      {!lista ? (
        <>
          <p className="text-xs text-muted-foreground mb-3">
            Special prices per client. Assign a list to one or many clients; their orders and invoices use these prices automatically.
          </p>
          {listasPrecios.length > 0 && (
            <div className="border border-border rounded-3xl overflow-hidden mb-3">
              {listasPrecios.map((l) => (
                <button
                  key={l.id}
                  onClick={() => { setSelId(l.id); setSeccion("productos"); setProdSearch(""); setCliSearch(""); }}
                  className="w-full flex items-center gap-2.5 px-4 py-3 border-b border-border last:border-b-0 bg-card text-left"
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold text-card-foreground truncate">{l.nombre}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {Object.keys(l.precios).length} product{Object.keys(l.precios).length === 1 ? "" : "s"} · {clientesAsignados(l.id).length} client{clientesAsignados(l.id).length === 1 ? "" : "s"}
                    </div>
                  </div>
                  <span className="text-muted-foreground text-lg">›</span>
                </button>
              ))}
            </div>
          )}
          {listasPrecios.length === 0 && <Empty text="No price lists yet." />}
          {!readOnly && (
            <div className="flex gap-2 mt-2">
              <input
                value={nuevoNombre}
                onChange={(e) => setNuevoNombre(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") crearLista(); }}
                placeholder="New list name (e.g. Yonkers)…"
                autoComplete="off"
                className="flex-1 px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                onClick={crearLista}
                disabled={!nuevoNombre.trim() || saving}
                className={`shrink-0 px-4 py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
              >
                {saving ? "..." : "Create"}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between mb-3">
            <button
              onClick={() => { setSelId(null); setProdSearch(""); setCliSearch(""); }}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-card border border-border text-[13px] font-medium text-primary"
            >
              ‹ Lists
            </button>
            {!readOnly && (
              <button onClick={borrarLista} className="text-xs font-medium text-destructive underline">
                Delete list
              </button>
            )}
          </div>
          <div className="flex gap-1.5 p-1 bg-muted rounded-xl mb-3">
            {(["productos", "clientes"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setSeccion(s)}
                className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${seccion === s ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
              >
                {s === "productos" ? `Prices (${Object.keys(lista.precios).length})` : `Clients (${clientesAsignados(lista.id).length})`}
              </button>
            ))}
          </div>

          {seccion === "productos" ? (
            <>
              <input
                value={prodSearch}
                onChange={(e) => setProdSearch(e.target.value)}
                placeholder="Search product by name, SKU…"
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring mb-2"
              />
              <div className="border border-border rounded-3xl overflow-hidden">
                {prodResultados.map((p) => {
                  const especial = lista.precios[p.id];
                  return (
                    <div key={p.id} className="flex items-center gap-2 px-3 py-2.5 border-b border-border last:border-b-0 bg-card">
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-semibold text-card-foreground leading-tight break-words uppercase">{p.nom}</div>
                        <div className="text-[10px] font-mono text-muted-foreground">
                          {p.sku ? `${p.sku} · ` : ""}base {fmt(p.precio)}
                        </div>
                      </div>
                      <input
                        key={`${p.id}-${especial ?? ""}`}
                        type="text"
                        inputMode="decimal"
                        pattern="[0-9]*[.,]?[0-9]*"
                        autoComplete="off"
                        disabled={readOnly}
                        defaultValue={especial !== undefined ? String(especial) : ""}
                        placeholder={String(p.precio)}
                        onBlur={(e) => setPrecioLista(p.id, e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        className={`w-20 shrink-0 px-2 py-1.5 rounded-lg border text-sm text-center font-bold outline-none focus:ring-2 focus:ring-ring ${
                          especial !== undefined ? "border-[#e9dcc4] bg-[#f5eee2] text-[#a3814e]" : "border-input bg-background text-card-foreground"
                        }`}
                      />
                    </div>
                  );
                })}
                {prodResultados.length === 0 && (
                  <div className="px-3 py-3 text-xs text-muted-foreground">No products found</div>
                )}
              </div>
              <LoadMoreButton hasMore={prodHasMore} remaining={prodRemaining} onClick={prodLoadMore} />
              <p className="text-[11px] text-muted-foreground mt-2">
                Leave a price empty to use the base price. Prices in gold are on this list.
              </p>
            </>
          ) : (
            <>
              <input
                value={cliSearch}
                onChange={(e) => setCliSearch(e.target.value)}
                placeholder="Search client by name, code, city…"
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring mb-2"
              />
              <div className="border border-border rounded-3xl overflow-hidden">
                {cliResultados.map((c) => {
                  const enEsta = c.lista_precio_id === lista.id;
                  const otraLista = !enEsta && c.lista_precio_id ? listasPrecios.find((l) => l.id === c.lista_precio_id) : null;
                  return (
                    <button
                      key={c.id}
                      onClick={() => !readOnly && toggleCliente(c)}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0 bg-card text-left"
                    >
                      <span
                        className={`w-5 h-5 shrink-0 rounded-md border flex items-center justify-center text-[11px] font-bold ${
                          enEsta ? "bg-primary border-primary text-primary-foreground" : "border-border bg-background text-transparent"
                        }`}
                      >
                        ✓
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-semibold text-card-foreground truncate leading-tight">{c.nom}</div>
                        <div className="text-[10px] text-muted-foreground truncate">
                          {c.codigo_cliente ? `${c.codigo_cliente}` : ""}{c.ciudad ? ` · ${c.ciudad}` : ""}
                          {otraLista && <span className="text-[#b09060]"> · on “{otraLista.nombre}”</span>}
                        </div>
                      </div>
                    </button>
                  );
                })}
                {cliResultados.length === 0 && (
                  <div className="px-3 py-3 text-xs text-muted-foreground">No clients found</div>
                )}
              </div>
              <LoadMoreButton hasMore={cliHasMore} remaining={cliRemaining} onClick={cliLoadMore} />
              <p className="text-[11px] text-muted-foreground mt-2">
                Tap to assign or remove clients. A client can be on one list at a time.
              </p>
            </>
          )}
        </>
      )}
    </Modal>
  );
};

// ------------------------------
// Inventario
// ------------------------------
type BulkRow = {
  sku: string;
  nom: string;
  fabricante: string;
  stock: number;
  cajas: number;
  barcode: string;
  precio: number;
  costo: number;
  min: number;
  _error?: string;
  _warning?: string;
};

type SortKey = "nom" | "precio" | "stock" | "fabricante" | "barcode" | "sku" | "ubicacion";

type ClienteBulkRow = {
  nom: string;
  codigo_cliente: string;
  tel: string;
  email: string;
  dir: string;
  ciudad: string;
  estado_dir: string;
  contacto: string;
  estado: string;
  abierto_sabados: boolean;
  foto_local: string;
  _error?: string;
};

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "nom", label: "A-Z Description" },
  { key: "precio", label: "Price" },
  { key: "stock", label: "Current Stock" },
  { key: "fabricante", label: "Brand" },
  { key: "barcode", label: "Barcode" },
  { key: "sku", label: "SKU" },
  { key: "ubicacion", label: "Location" },
];

// Miniatura chica para el catalogo (no la foto completa que se guarda en
// productos.foto): @react-pdf embeda los bytes de la imagen tal cual, sin
// recomprimir, asi que con miles de productos un catalogo con las fotos a
// tamaño completo pesaria cientos de MB. Se reduce aqui, en el navegador
// (mismo patron que otros compresores de foto de la app), para no depender
// de una libreria de imagenes nueva en el servidor.
// 320px/0.72 (antes 160px/0.55, se veia borroso al imprimir — la tarjeta del
// grid mide ~2.3in de ancho, a 150-200dpi de impresion eso son ~340-460px
// reales, asi que 160px quedaba muy por debajo de la resolucion visible).
const compressCatalogPhoto = (dataUrl: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const MAX = 320;
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("no ctx"));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/jpeg", 0.72));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });

const CatalogoModal = ({ onClose }: { onClose: () => void }) => {
  const { productos, almacenes } = useData();
  const [conPrecio, setConPrecio] = useState(true);
  const [conFotos, setConFotos] = useState(true);
  const [almacenCat, setAlmacenCat] = useState<string>("all");
  const [generando, setGenerando] = useState(false);
  const [progreso, setProgreso] = useState({ hecho: 0, total: 0 });

  const productosFiltrados = useMemo(
    () =>
      productos.filter((p) => {
        if (almacenCat === "all") return true;
        return (p.almacen || almacenPrincipal(almacenes)) === almacenCat;
      }),
    [productos, almacenCat, almacenes]
  );

  const generar = async () => {
    if (generando) return;
    setGenerando(true);
    setProgreso({ hecho: 0, total: productosFiltrados.length });
    try {
      const ordenados = [...productosFiltrados].sort((a, b) => {
        const sa = (a.sku || "").trim();
        const sb = (b.sku || "").trim();
        if (!sa && sb) return 1;
        if (sa && !sb) return -1;
        return sa.localeCompare(sb, "en", { numeric: true }) || a.nom.localeCompare(b.nom, "en");
      });

      const items: { nom: string; sku?: string; precio: number; fabricante: string; foto?: string }[] = [];
      for (const p of ordenados) {
        let foto: string | undefined;
        if (conFotos && p.foto) {
          try {
            foto = await compressCatalogPhoto(p.foto);
          } catch {
            foto = undefined;
          }
        }
        items.push({ nom: p.nom, sku: p.sku, precio: Number(p.precio), fabricante: (p.fabricante || "").trim(), foto });
        setProgreso((s) => ({ ...s, hecho: s.hecho + 1 }));
      }

      // Agrupar por marca (fabricante) — pedido explicito del usuario en vez
      // de una lista plana. Sin marca cae en "Other Products", siempre al final.
      const porMarca = new Map<string, typeof items>();
      for (const it of items) {
        const marca = it.fabricante || "Other Products";
        if (!porMarca.has(marca)) porMarca.set(marca, []);
        porMarca.get(marca)!.push(it);
      }
      const marcasOrdenadas = Array.from(porMarca.keys()).sort((a, b) => {
        if (a === "Other Products") return b === "Other Products" ? 0 : 1;
        if (b === "Other Products") return -1;
        return a.localeCompare(b, "en");
      });
      const grupos = marcasOrdenadas.map((marca) => ({
        marca,
        productos: porMarca.get(marca)!.map(({ fabricante: _f, ...resto }) => resto),
      }));

      const almacenLabel = almacenCat === "all" ? "All Warehouses" : almacenInfo(almacenes, almacenCat).nombre;
      const res = await fetch("/api/reportes/catalogo/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conPrecio, conFotos, almacenLabel, grupos }),
      });
      if (!res.ok) throw new Error(`Error ${res.status}`);
      const blob = await res.blob();
      const file = new File([blob], "Product-Catalog.pdf", { type: "application/pdf" });
      // Comprimir 100+ fotos puede tardar varios segundos — para cuando el PDF
      // esta listo, iOS ya pudo haber revocado el "user activation" que
      // navigator.share() necesita, y falla con NotAllowedError aunque el
      // usuario nunca haya cancelado nada. Si eso pasa, se abre el PDF directo
      // en vez de mostrarle un error al usuario (el archivo SI se genero bien).
      let compartido = false;
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          compartido = true;
        } catch (shareErr) {
          if (shareErr instanceof DOMException && shareErr.name === "AbortError") compartido = true; // cancelado a proposito
        }
      }
      if (!compartido) window.open(URL.createObjectURL(blob), "_blank");
      onClose();
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        alert("Could not generate the catalog: " + (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      setGenerando(false);
    }
  };

  return (
    <Modal title="Generate Catalog" onClose={onClose}>
      <Field label="Warehouse">
        <div className="flex gap-1.5 p-1 bg-muted rounded-xl">
          {[{ id: "all", label: "All" }, ...almacenes.filter((a) => a.activo).map((a) => ({ id: a.id, label: `${a.icono} ${a.nombre}` }))].map((o) => (
            <button
              key={o.id}
              onClick={() => setAlmacenCat(o.id)}
              className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${almacenCat === o.id ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="text-[11px] text-muted-foreground mt-1.5">{productosFiltrados.length} product(s) match this filter</div>
      </Field>

      <div className="flex items-center justify-between bg-muted rounded-xl px-3.5 py-2.5 mb-3">
        <div className="text-sm font-semibold text-card-foreground">Show prices</div>
        <Switch checked={conPrecio} onCheckedChange={setConPrecio} />
      </div>

      <div className="flex items-center justify-between bg-muted rounded-xl px-3.5 py-2.5 mb-4">
        <div>
          <div className="text-sm font-semibold text-card-foreground">Include photos</div>
          <div className="text-[11px] text-muted-foreground">Bigger file, takes longer to generate</div>
        </div>
        <Switch checked={conFotos} onCheckedChange={setConFotos} />
      </div>

      <button
        disabled={generando || !productosFiltrados.length}
        onClick={generar}
        className={`w-full px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
      >
        {generando ? `Preparing photos... ${progreso.hecho}/${progreso.total}` : "Generate PDF"}
      </button>
    </Modal>
  );
};

// Hoja de conteo fisico (2026-07-29). Solo aplica a almacenes que llevan stock
// —un almacen de consignacion no tiene nada que contar—. Agrupa por ubicacion
// para contar caminando los estantes; mientras las ubicaciones esten vacias
// (arrancan asi para todo el catalogo) se puede agrupar por marca o A-Z y la
// hoja trae la casilla de ubicacion en blanco para ir anotandolas.
const ConteoModal = ({ onClose }: { onClose: () => void }) => {
  const { productos, almacenes } = useData();
  const almacenesConStock = useMemo(
    () => almacenes.filter((a) => a.activo && a.lleva_stock),
    [almacenes]
  );
  const [almacenSel, setAlmacenSel] = useState<string>(() => almacenesConStock[0]?.id || almacenPrincipal(almacenes));
  const [alcance, setAlcance] = useState<"con_stock" | "todos" | "bajo">("con_stock");
  const [agrupar, setAgrupar] = useState<"ubicacion" | "marca" | "nom">("ubicacion");
  const [ubicacionSel, setUbicacionSel] = useState<string>("todas");
  const [conSistema, setConSistema] = useState(false);
  const [generando, setGenerando] = useState(false);

  const delAlmacen = useMemo(
    () => productos.filter((p) => (p.almacen || almacenPrincipal(almacenes)) === almacenSel),
    [productos, almacenSel, almacenes]
  );

  const ubicaciones = useMemo(() => {
    const set = new Set<string>();
    delAlmacen.forEach((p) => {
      const u = (p.ubicacion || "").trim();
      if (u) set.add(u);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  }, [delAlmacen]);

  // Sin ninguna ubicacion cargada, agrupar por ubicacion no dice nada: se
  // arranca por marca y la hoja igual trae la casilla para anotarlas.
  useEffect(() => {
    setAgrupar(ubicaciones.length ? "ubicacion" : "marca");
    setUbicacionSel("todas");
  }, [ubicaciones.length, almacenSel]);

  const filtrados = useMemo(
    () =>
      delAlmacen.filter((p) => {
        const stock = Number(p.stock || 0);
        if (alcance === "con_stock" && stock <= 0) return false;
        if (alcance === "bajo" && stock > Number(p.min || 5)) return false;
        if (ubicacionSel !== "todas" && (p.ubicacion || "").trim() !== ubicacionSel) return false;
        return true;
      }),
    [delAlmacen, alcance, ubicacionSel]
  );

  const generar = async () => {
    if (generando) return;
    setGenerando(true);
    try {
      const porNombre = (a: Producto, b: Producto) => a.nom.localeCompare(b.nom, "en", { sensitivity: "base" });
      const items = [...filtrados].sort(porNombre);

      // Un grupo por ubicacion/marca; "Unassigned"/"Other Products" siempre al
      // final. Sin agrupacion se manda un unico grupo sin titulo.
      const SIN_UBIC = "Unassigned";
      const SIN_MARCA = "Other Products";
      let grupos: { titulo: string; productos: Producto[] }[];
      if (agrupar === "nom") {
        grupos = [{ titulo: "", productos: items }];
      } else {
        const sinTitulo = agrupar === "ubicacion" ? SIN_UBIC : SIN_MARCA;
        const mapa = new Map<string, Producto[]>();
        for (const p of items) {
          const clave =
            (agrupar === "ubicacion" ? (p.ubicacion || "").trim() : (p.fabricante || "").trim()) || sinTitulo;
          if (!mapa.has(clave)) mapa.set(clave, []);
          mapa.get(clave)!.push(p);
        }
        grupos = Array.from(mapa.keys())
          .sort((a, b) => {
            if (a === sinTitulo) return b === sinTitulo ? 0 : 1;
            if (b === sinTitulo) return -1;
            return a.localeCompare(b, "en", { numeric: true });
          })
          .map((titulo) => ({ titulo, productos: mapa.get(titulo)! }));
      }

      const payload = {
        almacenLabel: almacenInfo(almacenes, almacenSel).nombre,
        conSistema,
        grupos: grupos.map((g) => ({
          titulo: g.titulo,
          productos: g.productos.map((p) => ({
            nom: p.nom,
            sku: p.sku || "",
            ubicacion: (p.ubicacion || "").trim(),
            cajas: Number(p.cajas || 0),
            stock: Number(p.stock || 0),
          })),
        })),
      };

      const res = await fetch("/api/reportes/conteo/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`Error ${res.status}`);
      const blob = await res.blob();
      const file = new File([blob], "Physical-Count.pdf", { type: "application/pdf" });
      // Mismo fallback que el resto de los PDF: si iOS ya revoco el gesto que
      // habilita navigator.share(), el archivo se abre en vez de dar error.
      let compartido = false;
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          compartido = true;
        } catch (shareErr) {
          if (shareErr instanceof DOMException && shareErr.name === "AbortError") compartido = true;
        }
      }
      if (!compartido) window.open(URL.createObjectURL(blob), "_blank");
      onClose();
    } catch (err) {
      alert("Could not generate the count sheet: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setGenerando(false);
    }
  };

  const seg = (activo: boolean) =>
    `flex-1 py-2 rounded-lg text-sm font-bold transition-all ${
      activo ? "bg-card text-primary shadow-sm" : "text-muted-foreground"
    }`;
  // ~20 filas por hoja con el alto de fila y las bandas de seccion del PDF.
  const hojas = Math.max(1, Math.ceil(filtrados.length / 20));
  const sinCajas = filtrados.filter((p) => !Number(p.cajas || 0)).length;

  return (
    <Modal title="Count Sheet" onClose={onClose}>
      {almacenesConStock.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No warehouse tracks stock right now. Turn on "Tracks stock" for a warehouse in Warehouses.
        </p>
      ) : (
        <>
          {almacenesConStock.length > 1 && (
            <Field label="Warehouse">
              <div className="flex gap-1.5 p-1 bg-muted rounded-xl">
                {almacenesConStock.map((a) => (
                  <button key={a.id} onClick={() => setAlmacenSel(a.id)} className={seg(almacenSel === a.id)}>
                    {a.icono} {a.nombre}
                  </button>
                ))}
              </div>
            </Field>
          )}

          <Field label="What to count">
            <div className="flex gap-1.5 p-1 bg-muted rounded-xl">
              <button onClick={() => setAlcance("con_stock")} className={seg(alcance === "con_stock")}>With stock</button>
              <button onClick={() => setAlcance("todos")} className={seg(alcance === "todos")}>Everything</button>
              <button onClick={() => setAlcance("bajo")} className={seg(alcance === "bajo")}>Low stock</button>
            </div>
          </Field>

          <Field label="Group by">
            <div className="flex gap-1.5 p-1 bg-muted rounded-xl">
              <button
                onClick={() => ubicaciones.length && setAgrupar("ubicacion")}
                disabled={!ubicaciones.length}
                className={`${seg(agrupar === "ubicacion")} disabled:opacity-40`}
              >
                📍 Location
              </button>
              <button onClick={() => setAgrupar("marca")} className={seg(agrupar === "marca")}>🏭 Brand</button>
              <button onClick={() => setAgrupar("nom")} className={seg(agrupar === "nom")}>A–Z</button>
            </div>
            {!ubicaciones.length && (
              <div className="text-[11px] text-muted-foreground mt-1.5">
                No locations set yet — the sheet has a blank box in every row so you can write them
                down while you count, then load them from the product screen.
              </div>
            )}
          </Field>

          {ubicaciones.length > 0 && (
            <Field label="Location">
              <select
                value={ubicacionSel}
                onChange={(e) => setUbicacionSel(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="todas">All locations</option>
                {ubicaciones.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </Field>
          )}

          <div className="flex items-center justify-between bg-muted rounded-xl px-3.5 py-2.5 mb-3">
            <div>
              <div className="text-sm font-semibold text-card-foreground">Show system stock</div>
              <div className="text-[11px] text-muted-foreground">
                Off = blind count: you write what you find, not what the app expects
              </div>
            </div>
            <Switch checked={conSistema} onCheckedChange={setConSistema} />
          </div>

          <div className="rounded-xl border border-border bg-card px-3.5 py-2.5 mb-4">
            <div className="text-sm font-bold text-card-foreground">
              {filtrados.length} product{filtrados.length === 1 ? "" : "s"} · ~{hojas} sheet{hojas === 1 ? "" : "s"}
            </div>
            {sinCajas > 0 && (
              <div className="text-[11px] text-muted-foreground mt-1">
                {sinCajas} without units per box — those rows print a blank box to write it in.
              </div>
            )}
          </div>

          <button
            disabled={generando || !filtrados.length}
            onClick={generar}
            className={`w-full px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
          >
            {generando ? "Generating..." : "Generate PDF"}
          </button>
        </>
      )}
    </Modal>
  );
};

const CategoriasModal = ({ onClose }: { onClose: () => void }) => {
  const { categorias, addCategoria, updateCategoria, deleteCategoria, setProductoCategoriaValor, productos, almacenes, readOnly } = useData();
  const [selId, setSelId] = useState<string | null>(null);
  const [nuevoNombre, setNuevoNombre] = useState("");
  const [valorInput, setValorInput] = useState("");
  const [valorSel, setValorSel] = useState<string | null>(null);
  const [prodSearch, setProdSearch] = useState("");
  const [almacenFiltro, setAlmacenFiltro] = useState<string>("todos");
  const [saving, setSaving] = useState(false);

  const categoria = categorias.find((c) => c.id === selId) || null;

  const productosConValor = (categoriaId: string, valor: string) =>
    productos.filter((p) => (p.categorias?.[categoriaId] || []).includes(valor));

  const crearCategoria = async () => {
    const nombre = nuevoNombre.trim();
    if (!nombre || saving) return;
    setSaving(true);
    try {
      const c = await addCategoria({ nombre, valores: [] });
      setNuevoNombre("");
      setSelId(c.id);
    } catch (err) {
      alert("Error creating category: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const agregarValor = async () => {
    if (!categoria) return;
    const valor = valorInput.trim();
    if (!valor || categoria.valores.some((v) => v.toLowerCase() === valor.toLowerCase())) { setValorInput(""); return; }
    try {
      await updateCategoria(categoria.id, { nombre: categoria.nombre, valores: [...categoria.valores, valor] });
      setValorInput("");
      setValorSel(valor);
    } catch (err) {
      alert("Error adding value: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const quitarValor = async (valor: string) => {
    if (!categoria) return;
    const n = productosConValor(categoria.id, valor).length;
    if (!confirm(`Remove "${valor}"?${n ? ` ${n} product(s) will lose this tag.` : ""}`)) return;
    try {
      await updateCategoria(categoria.id, { nombre: categoria.nombre, valores: categoria.valores.filter((v) => v !== valor) });
      if (valorSel === valor) setValorSel(null);
    } catch (err) {
      alert("Error removing value: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const borrarCategoria = async () => {
    if (!categoria) return;
    if (!confirm(`Delete category "${categoria.nombre}"? Products will lose all its tags.`)) return;
    try {
      await deleteCategoria(categoria.id);
      setSelId(null);
    } catch (err) {
      alert("Error deleting category: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const toggleProducto = async (prodId: string, tiene: boolean) => {
    if (!categoria || !valorSel) return;
    try {
      await setProductoCategoriaValor(prodId, categoria.id, valorSel, !tiene);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const prodResultadosTodos = useMemo(() => {
    if (!categoria || !valorSel) return [];
    const porAlmacen = almacenFiltro === "todos" ? productos : productos.filter((p) => (p.almacen || almacenPrincipal(almacenes)) === almacenFiltro);
    return prodSearch.trim()
      ? flexibleSearch(porAlmacen, prodSearch, (p) => [p.nom, p.sku, p.barcode, p.fabricante].filter(Boolean).join(" "), (p) => p.nom)
      : [...porAlmacen].sort((a, b) => {
          const aIn = (a.categorias?.[categoria.id] || []).includes(valorSel) ? 0 : 1;
          const bIn = (b.categorias?.[categoria.id] || []).includes(valorSel) ? 0 : 1;
          if (aIn !== bIn) return aIn - bIn;
          return (a.sku || "").localeCompare(b.sku || "", "en", { numeric: true }) || a.nom.localeCompare(b.nom, "en");
        });
  }, [categoria, valorSel, prodSearch, productos, almacenFiltro, almacenes]);
  const { visible: prodResultados, hasMore: prodHasMore, remaining: prodRemaining, loadMore: prodLoadMore } = usePagedList(
    prodResultadosTodos,
    [categoria?.id, valorSel, prodSearch, almacenFiltro]
  );

  return (
    <Modal title={categoria ? categoria.nombre : "Categories"} onClose={onClose}>
      {!categoria ? (
        <>
          <p className="text-xs text-muted-foreground mb-3">
            Group products by business type, product type, or anything else — like "Tipo de Negocio" with values Farmacias, Supermercados, Beauty Supply...
          </p>
          {categorias.length > 0 && (
            <div className="border border-border rounded-3xl overflow-hidden mb-3">
              {categorias.map((c) => (
                <button
                  key={c.id}
                  onClick={() => { setSelId(c.id); setValorSel(null); setProdSearch(""); }}
                  className="w-full flex items-center gap-2.5 px-4 py-3 border-b border-border last:border-b-0 bg-card text-left"
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold text-card-foreground truncate">{c.nombre}</div>
                    <div className="text-[11px] text-muted-foreground">{c.valores.length} value{c.valores.length === 1 ? "" : "s"}</div>
                  </div>
                  <span className="text-muted-foreground text-lg">›</span>
                </button>
              ))}
            </div>
          )}
          {categorias.length === 0 && <Empty text="No categories yet." />}
          {!readOnly && (
            <div className="flex gap-2 mt-2">
              <input
                value={nuevoNombre}
                onChange={(e) => setNuevoNombre(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") crearCategoria(); }}
                placeholder="New category name (e.g. Tipo de Negocio)…"
                autoComplete="off"
                className="flex-1 px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                onClick={crearCategoria}
                disabled={!nuevoNombre.trim() || saving}
                className={`shrink-0 px-4 py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
              >
                {saving ? "..." : "Create"}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between mb-3">
            <button
              onClick={() => { setSelId(null); setValorSel(null); setProdSearch(""); }}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-card border border-border text-[13px] font-medium text-primary"
            >
              ‹ Categories
            </button>
            {!readOnly && (
              <button onClick={borrarCategoria} className="text-xs font-medium text-destructive underline">
                Delete category
              </button>
            )}
          </div>

          <Field label="Values">
            <div className="flex flex-wrap gap-1.5 mb-2">
              {categoria.valores.map((v) => (
                <button
                  key={v}
                  onClick={() => setValorSel(v === valorSel ? null : v)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold border flex items-center gap-1.5 ${
                    valorSel === v ? "bg-primary text-primary-foreground border-primary" : "bg-muted text-muted-foreground border-transparent"
                  }`}
                >
                  {v}
                  {!readOnly && (
                    <span onClick={(e) => { e.stopPropagation(); quitarValor(v); }} className="opacity-70 hover:opacity-100">×</span>
                  )}
                </button>
              ))}
              {categoria.valores.length === 0 && <span className="text-xs text-muted-foreground">No values yet — add one below.</span>}
            </div>
            {!readOnly && (
              <div className="flex gap-2">
                <input
                  value={valorInput}
                  onChange={(e) => setValorInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") agregarValor(); }}
                  placeholder="Add value (e.g. Farmacias)…"
                  autoComplete="off"
                  className="flex-1 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
                />
                <button onClick={agregarValor} disabled={!valorInput.trim()} className={`shrink-0 px-3 py-2 rounded-xl font-bold text-xs ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
                  Add
                </button>
              </div>
            )}
          </Field>

          {valorSel ? (
            <>
              <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                Products in "{valorSel}"
              </div>
              <div className="inline-flex bg-muted rounded-full p-1 shadow-sm gap-0.5 mb-2">
                {[{ id: "todos", label: "All" }, ...almacenes.filter((x) => x.activo).map((x) => ({ id: x.id, label: `${x.icono} ${x.nombre}` }))].map((a) => (
                  <button
                    key={a.id}
                    onClick={() => setAlmacenFiltro(a.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${almacenFiltro === a.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
              <input
                value={prodSearch}
                onChange={(e) => setProdSearch(e.target.value)}
                placeholder="Search product by name, SKU or brand…"
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring mb-2"
              />
              <div className="border border-border rounded-3xl overflow-hidden">
                {prodResultados.map((p) => {
                  const tiene = (p.categorias?.[categoria.id] || []).includes(valorSel);
                  return (
                    <button
                      key={p.id}
                      onClick={() => !readOnly && toggleProducto(p.id, tiene)}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0 bg-card text-left"
                    >
                      <span
                        className={`w-5 h-5 shrink-0 rounded-md border flex items-center justify-center text-[11px] font-bold ${
                          tiene ? "bg-primary border-primary text-primary-foreground" : "border-border bg-background text-transparent"
                        }`}
                      >
                        ✓
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-semibold text-card-foreground truncate uppercase leading-tight">{p.nom}</div>
                        <div className="text-[10px] font-mono text-muted-foreground">{p.sku}</div>
                      </div>
                    </button>
                  );
                })}
                {prodResultados.length === 0 && <div className="px-3 py-3 text-xs text-muted-foreground">No products found</div>}
              </div>
              <LoadMoreButton hasMore={prodHasMore} remaining={prodRemaining} onClick={prodLoadMore} />
              <p className="text-[11px] text-muted-foreground mt-2">Tap a product to add or remove this tag.</p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground text-center py-4">Pick a value above to see/assign its products.</p>
          )}
        </>
      )}
    </Modal>
  );
};

const slugify = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 24);

// Comprime el logo a PNG (preserva transparencia, a diferencia de los
// compresores de foto que rellenan blanco) — un logo cabe sobrado en 400px.
const compressLogo = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const MAX = 400;
        const scale = Math.min(1, MAX / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("no ctx"));
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/png"));
      };
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

// Company Profile: nombre/logo/direccion/contacto editables — reemplaza lo
// que antes estaba escrito directo en el codigo ("Palm Hills", telefono,
// correo) en el header de la app y en todos los documentos (factura,
// estimate, remito, nota de credito, estado de cuenta). Fila unica en la
// tabla `empresa`, ya sembrada con los datos que estaban hardcodeados —
// mientras no se edite nada, todo se ve exactamente igual que antes.
const EmpresaModal = ({ onClose }: { onClose: () => void }) => {
  const { empresa, updateEmpresa, readOnly } = useData();
  const [form, setForm] = useState({
    nombre: empresa.nombre,
    eslogan: empresa.eslogan || "",
    logo: empresa.logo || "",
    dir: empresa.dir || "",
    ciudad: empresa.ciudad || "",
    estado_dir: empresa.estado_dir || "",
    zip: empresa.zip || "",
    telefono: empresa.telefono || "",
    email: empresa.email || "",
  });
  const [saving, setSaving] = useState(false);
  const [subiendoLogo, setSubiendoLogo] = useState(false);

  const handleLogo = async (file?: File) => {
    if (!file) return;
    setSubiendoLogo(true);
    try {
      const logo = await compressLogo(file);
      setForm((f) => ({ ...f, logo }));
    } catch {
      alert("Could not read that image");
    } finally {
      setSubiendoLogo(false);
    }
  };

  const handleSave = async () => {
    if (!form.nombre.trim()) { alert("Enter the company name"); return; }
    setSaving(true);
    try {
      await updateEmpresa({
        nombre: form.nombre.trim(),
        eslogan: form.eslogan.trim() || null,
        logo: form.logo || null,
        dir: form.dir.trim() || null,
        ciudad: form.ciudad.trim() || null,
        estado_dir: form.estado_dir.trim() || null,
        zip: form.zip.trim() || null,
        telefono: form.telefono.trim() || null,
        email: form.email.trim() || null,
      });
      onClose();
    } catch (err) {
      alert(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Company Profile" onClose={onClose}>
      <p className="text-xs text-muted-foreground mb-3">
        Shown on your app header and on every document your clients see (invoices, estimates, packing slips, credit notes).
      </p>
      <Field label="Logo">
        <div className="flex items-center gap-3">
          <div className="w-16 h-16 rounded-2xl bg-muted border border-border flex items-center justify-center overflow-hidden shrink-0">
            {form.logo ? (
              <img src={form.logo} alt="Logo" className="w-full h-full object-contain" />
            ) : (
              <span className="text-2xl" aria-hidden="true">🏢</span>
            )}
          </div>
          {!readOnly && (
            <div className="flex gap-2">
              <label className={`px-3 py-2 rounded-xl font-bold text-xs cursor-pointer ${GLASS_BTN}`}>
                {subiendoLogo ? "..." : form.logo ? "Change" : "Upload"}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => handleLogo(e.target.files?.[0])} />
              </label>
              {form.logo && (
                <button onClick={() => setForm((f) => ({ ...f, logo: "" }))} className={`px-3 py-2 rounded-xl font-bold text-xs ${GLASS_BTN_DESTRUCTIVE}`}>
                  Remove
                </button>
              )}
            </div>
          )}
        </div>
      </Field>
      <Field label="Company name *">
        <input
          value={form.nombre}
          onChange={(e) => setForm({ ...form, nombre: e.target.value })}
          autoComplete="off"
          className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
        />
      </Field>
      <Field label="Slogan">
        <input
          value={form.eslogan}
          onChange={(e) => setForm({ ...form, eslogan: e.target.value })}
          placeholder="e.g. Beauty & Health"
          autoComplete="off"
          className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
        />
      </Field>
      <Field label="Address">
        <input
          value={form.dir}
          onChange={(e) => setForm({ ...form, dir: e.target.value })}
          placeholder="Street address"
          autoComplete="off"
          className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
        />
      </Field>
      <Row2>
        <Field label="City">
          <input
            value={form.ciudad}
            onChange={(e) => setForm({ ...form, ciudad: e.target.value })}
            autoComplete="off"
            className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
          />
        </Field>
        <Field label="State">
          <input
            value={form.estado_dir}
            onChange={(e) => setForm({ ...form, estado_dir: e.target.value })}
            autoComplete="off"
            className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
          />
        </Field>
      </Row2>
      <Row2>
        <Field label="ZIP">
          <input
            value={form.zip}
            onChange={(e) => setForm({ ...form, zip: e.target.value })}
            autoComplete="off"
            className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
          />
        </Field>
        <Field label="Phone">
          <input
            value={form.telefono}
            onChange={(e) => setForm({ ...form, telefono: formatPhone(e.target.value) })}
            placeholder="(xxx) xxx-xxxx"
            autoComplete="off"
            className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
          />
        </Field>
      </Row2>
      <Field label="Email">
        <input
          type="email"
          value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
          autoComplete="off"
          className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
        />
      </Field>
      {!readOnly && (
        <button onClick={handleSave} disabled={saving} className={`w-full mt-2 py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
          {saving ? "Saving..." : "Save"}
        </button>
      )}
    </Modal>
  );
};

// Appearance (2026-07-24): preferencia de tema por dispositivo (ver
// hooks/use-theme.ts) — NO vive en `empresa` (no es un dato de la empresa,
// es local a este navegador/PWA). El modo oscuro ya existia en globals.css
// (.dark) sin usarse; esto solo expone el toggle.
const AppearanceModal = ({ theme, setTheme, onClose }: { theme: Theme; setTheme: (t: Theme) => void; onClose: () => void }) => {
  // Idioma (2026-07-27): misma pantalla que el tema — ambas son preferencias
  // de ESTE dispositivo (localStorage), no datos de empresa.
  const { lang, setLang, t } = useLang();
  return (
    <Modal title={t("Appearance")} onClose={onClose}>
      <p className="text-xs text-muted-foreground mb-3">{t("Choose how the app looks on this device.")}</p>
      <div className="grid grid-cols-2 gap-3">
        {(["light", "dark"] as const).map((tm) => (
          <button
            key={tm}
            onClick={() => setTheme(tm)}
            className={`rounded-2xl border-2 p-3 text-left transition-all ${theme === tm ? "border-primary" : "border-border"}`}
          >
            <div
              className="w-full h-16 rounded-xl mb-2.5 flex items-center overflow-hidden"
              style={{ background: tm === "dark" ? "#1a1a18" : "#f2f4ee" }}
            >
              <div className="w-1/3 h-full" style={{ background: tm === "dark" ? "#252520" : "#ffffff" }} />
              <div className="flex-1 flex items-center justify-center">
                <div className="w-7 h-7 rounded-lg" style={{ background: tm === "dark" ? "#6aaa2a" : "#4a6741" }} />
              </div>
            </div>
            <div className="text-sm font-bold text-card-foreground">{t(tm === "dark" ? "Dark" : "Light")}</div>
            <div className="text-[10px] text-muted-foreground">{t(tm === "dark" ? "Dark background, neon green accent" : "The current look")}</div>
          </button>
        ))}
      </div>
      <div className="mt-4">
        <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">{t("Language")}</div>
        <div className="grid grid-cols-2 gap-3">
          {([
            { id: "en" as const, label: "English", sub: "EN" },
            { id: "es" as const, label: "Español", sub: "ES" },
          ]).map((l) => (
            <button
              key={l.id}
              onClick={() => setLang(l.id)}
              className={`rounded-2xl border-2 p-3 text-left transition-all ${lang === l.id ? "border-primary" : "border-border"}`}
            >
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-secondary flex items-center justify-center text-[11px] font-extrabold" style={{ color: "var(--primary)" }}>
                  {l.sub}
                </div>
                <div className="text-sm font-bold text-card-foreground">{l.label}</div>
              </div>
            </button>
          ))}
        </div>
        <p className="text-[10px] text-muted-foreground mt-2">{t("Applies to the app on this device only.")}</p>
      </div>
    </Modal>
  );
};

// Settings (2026-07-24): la ruedita del header abre este grid de "cuadros"
// tipo catalogo (mismo lenguaje visual que las tarjetas de producto en
// Inventario) en vez de una lista de texto — pedido explicito del usuario.
// Solo lleva configuracion de la empresa/app (Appearance, Company Profile,
// Document Templates, Manage Users); Improvements/Salespeople/Warehouses son
// "tablas del app" y se quedan en el menu "More" (⋯) de siempre.
const SettingsModal = ({
  items,
  onSelect,
  onClose,
}: {
  items: { id: string; label: string; icon: string }[];
  onSelect: (id: string) => void;
  onClose: () => void;
}) => (
  <Modal title="Settings" onClose={onClose}>
    <div className="grid grid-cols-2 gap-3">
      {items.map((it) => (
        <button
          key={it.id}
          onClick={() => onSelect(it.id)}
          className="flex flex-col items-center justify-center gap-2.5 py-6 px-3 rounded-3xl border border-border bg-card active:scale-[0.97] transition-all"
        >
          <div className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0" style={{ background: "var(--secondary)", color: "var(--primary)" }}>
            <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              {it.icon.split("|").map((d, i) => <path key={i} d={d} />)}
            </svg>
          </div>
          <span className="text-xs font-bold text-card-foreground text-center leading-tight">{it.label}</span>
        </button>
      ))}
    </div>
  </Modal>
);

// Inventory Tools (2026-07-24): Top/Lists/Catalog/Categories/Brands eran 5
// pildoras sueltas que se cortaban a dos filas en pantallas angostas — el
// usuario vio 5 mockups y eligio la opcion "grid tipo catalogo" (mismo
// componente que SettingsModal, pero con emoji en vez de iconos SVG porque
// estos 5 accesos siempre usaron emoji) disparada desde un boton chico al
// lado del contador de productos, no una fila propia.
const INV_TOOL_ITEMS = [
  { id: "top", label: "Top", emoji: "🏆" },
  { id: "lists", label: "Lists", emoji: "🏷️" },
  { id: "catalog", label: "Catalog", emoji: "📖" },
  { id: "categories", label: "Categories", emoji: "🗂️" },
  { id: "brands", label: "Brands", emoji: "🏭" },
  { id: "count", label: "Count", emoji: "📋" },
] as const;

const InventoryToolsModal = ({ onSelect, onClose }: { onSelect: (id: string) => void; onClose: () => void }) => (
  <Modal title="Inventory Tools" onClose={onClose}>
    <div className="grid grid-cols-3 gap-3">
      {INV_TOOL_ITEMS.map((it) => (
        <button
          key={it.id}
          onClick={() => onSelect(it.id)}
          className="flex flex-col items-center justify-center gap-2 py-5 px-2 rounded-3xl border border-border bg-card active:scale-[0.97] transition-all"
        >
          <div className="w-11 h-11 rounded-2xl flex items-center justify-center text-xl shrink-0" style={{ background: "var(--secondary)" }}>
            {it.emoji}
          </div>
          <span className="text-xs font-bold text-card-foreground text-center leading-tight">{it.label}</span>
        </button>
      ))}
    </div>
  </Modal>
);

// Document Templates (fase B, 2026-07-24): mensaje libre por tipo de
// documento, mostrado ademas del contenido estructural fijo (firma de
// entrega en factura, disclaimer de estimate, etc). Vive en la misma tabla
// `empresa` (una fila) que Company Profile, pero como pantalla separada
// porque conceptualmente es otra cosa (mensajeria al cliente, no datos de
// contacto).
const PLANTILLA_DOCS = [
  { key: "mensaje_factura", label: "Invoice" },
  { key: "mensaje_estimate", label: "Estimate" },
  { key: "mensaje_cotizacion", label: "Quotation" },
  { key: "mensaje_remito", label: "Packing Slip" },
  { key: "mensaje_nota_credito", label: "Credit Note" },
  { key: "mensaje_recibo", label: "Receipt" },
] as const;

const PlantillasModal = ({ onClose }: { onClose: () => void }) => {
  const { empresa, updateEmpresa, readOnly } = useData();
  const [form, setForm] = useState<Record<string, string>>(() =>
    Object.fromEntries(PLANTILLA_DOCS.map((d) => [d.key, empresa[d.key] || ""]))
  );
  // Opciones de layout (fase B2) — presets, no un editor visual libre.
  const [logoPos, setLogoPos] = useState(empresa.doc_logo_pos || "left");
  const [fontScale, setFontScale] = useState(empresa.doc_font_scale || "normal");
  const [accentColor, setAccentColor] = useState(empresa.doc_accent_color || "#4a6741");
  const [showSignature, setShowSignature] = useState(empresa.doc_show_signature ?? true);
  const [showDisclaimer, setShowDisclaimer] = useState(empresa.doc_show_disclaimer ?? true);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const { id: _id, ...resto } = empresa;
      await updateEmpresa({
        ...resto,
        ...Object.fromEntries(PLANTILLA_DOCS.map((d) => [d.key, form[d.key].trim() || null])),
        doc_logo_pos: logoPos,
        doc_font_scale: fontScale,
        doc_accent_color: accentColor,
        doc_show_signature: showSignature,
        doc_show_disclaimer: showDisclaimer,
      });
      onClose();
    } catch (err) {
      alert(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Document Templates" onClose={onClose}>
      <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">Layout — Invoice, Estimate & Quotation</div>
      <Field label="Logo position">
        <div className="flex gap-1.5 p-1 bg-muted rounded-xl">
          {(["left", "center", "right"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setLogoPos(p)}
              className={`flex-1 py-2 rounded-lg text-sm font-bold capitalize transition-all ${logoPos === p ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
            >
              {p}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Font size">
        <div className="flex gap-1.5 p-1 bg-muted rounded-xl">
          {(["compact", "normal", "large"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setFontScale(p)}
              className={`flex-1 py-2 rounded-lg text-sm font-bold capitalize transition-all ${fontScale === p ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
            >
              {p}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Accent color">
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={accentColor}
            onChange={(e) => setAccentColor(e.target.value)}
            className="w-11 h-11 rounded-xl border border-input bg-card cursor-pointer shrink-0"
          />
          <input
            value={accentColor}
            onChange={(e) => setAccentColor(e.target.value)}
            autoComplete="off"
            className="flex-1 px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base font-mono outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      </Field>
      <label className="flex items-center justify-between gap-2.5 py-2 cursor-pointer">
        <span className="text-sm text-card-foreground">Show delivery signature block (Invoice)</span>
        <Switch checked={showSignature} onCheckedChange={setShowSignature} />
      </label>
      <label className="flex items-center justify-between gap-2.5 py-2 mb-2 cursor-pointer">
        <span className="text-sm text-card-foreground">Show disclaimer (Estimate & Quotation)</span>
        <Switch checked={showDisclaimer} onCheckedChange={setShowDisclaimer} />
      </label>

      <div className="h-px bg-border my-3" />

      <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1">Client Messages</div>
      <p className="text-xs text-muted-foreground mb-3">
        An optional message shown to clients on each document type — a policy note, a thank-you, payment instructions, anything you want. Leave blank for none.
      </p>
      {PLANTILLA_DOCS.map((d) => (
        <Field key={d.key} label={`${d.label} message`}>
          <textarea
            value={form[d.key]}
            onChange={(e) => setForm({ ...form, [d.key]: e.target.value })}
            rows={2}
            placeholder="No message"
            className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring resize-none"
          />
        </Field>
      ))}
      {!readOnly && (
        <button onClick={handleSave} disabled={saving} className={`w-full mt-2 py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
          {saving ? "Saving..." : "Save"}
        </button>
      )}
    </Modal>
  );
};

// Almacenes: reemplaza el enum fijo palmhills/castillo por una lista
// configurable — asi cualquier negocio define cuantos almacenes tiene, como
// se llaman, y si cada uno trackea stock en vivo o es de paso/consignacion
// (genera remito al pickear en vez de descontar stock, como Castillo hoy).
const AlmacenesModal = ({ onClose }: { onClose: () => void }) => {
  const { almacenes, addAlmacen, updateAlmacen, deleteAlmacen, readOnly } = useData();
  const [editId, setEditId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ id: "", nombre: "", icono: "🏬", lleva_stock: true, orden: 0, activo: true });
  const [saving, setSaving] = useState(false);

  const openNew = () => {
    setEditId(null);
    setForm({ id: "", nombre: "", icono: "🏬", lleva_stock: true, orden: (almacenes.length ? Math.max(...almacenes.map((a) => a.orden)) : 0) + 1, activo: true });
    setShowForm(true);
  };

  const openEdit = (a: Almacen) => {
    setEditId(a.id);
    setForm({ id: a.id, nombre: a.nombre, icono: a.icono, lleva_stock: a.lleva_stock, orden: a.orden, activo: a.activo });
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!form.nombre.trim()) { alert("Enter the warehouse name"); return; }
    setSaving(true);
    try {
      if (editId) {
        await updateAlmacen(editId, { nombre: form.nombre.trim(), icono: form.icono.trim() || "🏬", lleva_stock: form.lleva_stock, orden: form.orden, activo: form.activo });
      } else {
        const id = slugify(form.nombre);
        if (!id) { alert("Enter a valid name"); setSaving(false); return; }
        if (almacenes.some((a) => a.id === id)) { alert("A warehouse with a similar name already exists"); setSaving(false); return; }
        await addAlmacen({ id, nombre: form.nombre.trim(), icono: form.icono.trim() || "🏬", lleva_stock: form.lleva_stock, orden: form.orden, activo: form.activo });
      }
      setShowForm(false);
    } catch (err) {
      alert(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editId) return;
    if (!confirm("Delete this warehouse? Products already assigned to it keep the reference, but it won't show up as an option anymore.")) return;
    try {
      await deleteAlmacen(editId);
      setShowForm(false);
    } catch (err) {
      alert(`Could not delete: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <Modal title="Warehouses" onClose={onClose}>
      <p className="text-xs text-muted-foreground mb-3">
        Define your warehouses. "Tracks live stock" means inventory counts update automatically here (like a main warehouse); turn it off for a pass-through/consignment location — those generate a packing slip when you pick an order instead of discounting stock.
      </p>
      {almacenes.length === 0 ? (
        <Empty text="No warehouses yet." />
      ) : (
        <div className="border border-border rounded-3xl overflow-hidden divide-y divide-border mb-3">
          {[...almacenes].sort((a, b) => a.orden - b.orden).map((a) => (
            <button
              key={a.id}
              onClick={() => openEdit(a)}
              className="w-full flex items-center justify-between gap-2 px-4 py-3 bg-card text-left hover:bg-muted"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-xl shrink-0" aria-hidden="true">{a.icono}</span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-card-foreground truncate">{a.nombre}{!a.activo ? " · Inactive" : ""}</div>
                  <div className="text-[11px] text-muted-foreground">{a.lleva_stock ? "Tracks live stock" : "Pass-through · generates packing slip"}</div>
                </div>
              </div>
              <span className="text-xs font-bold text-primary shrink-0">Edit</span>
            </button>
          ))}
        </div>
      )}
      {!readOnly && (
        <button onClick={openNew} className={`w-full py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY}`}>
          + Add warehouse
        </button>
      )}

      {showForm && (
        <Modal title={editId ? "Edit Warehouse" : "New Warehouse"} onClose={() => setShowForm(false)}>
          <Row2>
            <Field label="Icon (emoji)">
              <input
                value={form.icono}
                onChange={(e) => setForm({ ...form, icono: e.target.value })}
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-lg text-center outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
            <Field label="Name *">
              <input
                value={form.nombre}
                onChange={(e) => setForm({ ...form, nombre: e.target.value })}
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
          </Row2>
          <label className="flex items-center justify-between gap-2.5 py-2.5 px-1 cursor-pointer">
            <span className="text-sm text-card-foreground">Tracks live stock</span>
            <Switch checked={form.lleva_stock} onCheckedChange={(v) => setForm({ ...form, lleva_stock: v })} />
          </label>
          <label className="flex items-center justify-between gap-2.5 py-2.5 px-1 cursor-pointer">
            <span className="text-sm text-card-foreground">Active (selectable)</span>
            <Switch checked={form.activo} onCheckedChange={(v) => setForm({ ...form, activo: v })} />
          </label>
          <div className="flex gap-2.5 mt-2">
            {editId && (
              <button onClick={handleDelete} className={`px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_DESTRUCTIVE}`}>
                Delete
              </button>
            )}
            <button onClick={() => setShowForm(false)} className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}>
              Cancel
            </button>
            <button onClick={handleSave} disabled={saving} className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
};

// Vendedores: alta de vendedores con comision por venta facturada y/o por
// cobro real (dos porcentajes independientes, pedido explicito del usuario),
// y el reporte de comision ganada en un periodo. El prefijo de 2 digitos es
// el mismo que usa codigo_cliente — cada vendedor numera sus clientes por
// separado dentro de su propio prefijo (ver nextCodigoClienteFor en Clientes).
const primerDiaMesVend = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;

const VendedoresModal = ({ onClose }: { onClose: () => void }) => {
  const { vendedores, clientes, facturas, addVendedor, updateVendedor, deleteVendedor, readOnly } = useData();
  const [editId, setEditId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    nombre: "",
    prefijo: "",
    comision_venta_pct: "",
    comision_cobro_pct: "",
    base_comision: "ambas" as "venta" | "cobros" | "ambas",
    activo: true,
  });
  const [saving, setSaving] = useState(false);
  const [desde, setDesde] = useState(primerDiaMesVend());
  const [hasta, setHasta] = useState(today());

  const aplicarPreset = (p: "month" | "lastMonth" | "quarter" | "year") => {
    const now = new Date();
    if (p === "month") { setDesde(primerDiaMesVend(now)); setHasta(today()); }
    else if (p === "lastMonth") {
      const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const lastDay = new Date(now.getFullYear(), now.getMonth(), 0);
      setDesde(primerDiaMesVend(lm));
      setHasta(`${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, "0")}-${String(lastDay.getDate()).padStart(2, "0")}`);
    } else if (p === "quarter") {
      const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
      setDesde(primerDiaMesVend(new Date(now.getFullYear(), qStartMonth, 1)));
      setHasta(today());
    } else {
      setDesde(`${now.getFullYear()}-01-01`);
      setHasta(today());
    }
  };

  const nextPrefijo = useMemo(() => {
    let max = 0;
    vendedores.forEach((v) => { const n = parseInt(v.prefijo, 10); if (!isNaN(n) && n > max) max = n; });
    return String(max + 1).padStart(2, "0");
  }, [vendedores]);

  // Clientes (por nombre, asi es como se guardan en facturas.cli) de cada vendedor
  const nombresPorVendedor = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const c of clientes) {
      if (!c.vendedor_id) continue;
      if (!m.has(c.vendedor_id)) m.set(c.vendedor_id, new Set());
      m.get(c.vendedor_id)!.add(c.nom);
    }
    return m;
  }, [clientes]);

  const comisionDe = (vendedorId: string) => {
    const nombres = nombresPorVendedor.get(vendedorId) || new Set<string>();
    let venta = 0, cobro = 0;
    for (const f of facturas) {
      if (!nombres.has(f.cli)) continue;
      if (f.fecha >= desde && f.fecha <= hasta) venta += Number(f.total) || 0;
      for (const p of f.pagos || []) {
        if (p.fecha >= desde && p.fecha <= hasta) cobro += Number(p.monto) || 0;
      }
    }
    return { venta, cobro, nClientes: nombres.size };
  };

  const openNew = () => {
    setEditId(null);
    setForm({ nombre: "", prefijo: nextPrefijo, comision_venta_pct: "", comision_cobro_pct: "", base_comision: "ambas", activo: true });
    setShowForm(true);
  };

  const openEdit = (v: Vendedor) => {
    setEditId(v.id);
    setForm({
      nombre: v.nombre,
      prefijo: v.prefijo,
      comision_venta_pct: String(v.comision_venta_pct),
      comision_cobro_pct: String(v.comision_cobro_pct),
      base_comision: v.base_comision,
      activo: v.activo,
    });
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!form.nombre.trim()) { alert("Enter the salesperson's name"); return; }
    if (!/^\d{2}$/.test(form.prefijo.trim())) { alert("The prefix must be 2 digits (e.g. 02)"); return; }
    setSaving(true);
    try {
      const payload = {
        nombre: form.nombre.trim(),
        prefijo: form.prefijo.trim(),
        comision_venta_pct: Number(form.comision_venta_pct) || 0,
        comision_cobro_pct: Number(form.comision_cobro_pct) || 0,
        base_comision: form.base_comision,
        activo: form.activo,
      };
      if (editId) await updateVendedor(editId, payload);
      else await addVendedor(payload);
      setShowForm(false);
    } catch (err) {
      alert(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editId) return;
    if (!confirm("Delete this salesperson? Their clients keep their client number but stay unassigned.")) return;
    try {
      await deleteVendedor(editId);
      setShowForm(false);
    } catch (err) {
      alert(`Could not delete: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <Modal title="Salespeople" onClose={onClose}>
      <div className="flex gap-1.5 mb-3 flex-wrap">
        {[
          { id: "month", label: "This Month" },
          { id: "lastMonth", label: "Last Month" },
          { id: "quarter", label: "This Quarter" },
          { id: "year", label: "This Year" },
        ].map((p) => (
          <button key={p.id} onClick={() => aplicarPreset(p.id as "month" | "lastMonth" | "quarter" | "year")} className="px-3 py-1.5 rounded-full text-xs font-bold bg-muted text-muted-foreground">
            {p.label}
          </button>
        ))}
      </div>
      <Row2>
        <Field label="From">
          <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
        </Field>
        <Field label="To">
          <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
        </Field>
      </Row2>

      {vendedores.length === 0 ? (
        <Empty text="No salespeople yet." />
      ) : (
        <div className="space-y-2.5 mt-3">
          {vendedores.map((v) => {
            const { venta, cobro, nClientes } = comisionDe(v.id);
            const comVenta = venta * (v.comision_venta_pct / 100);
            const comCobro = cobro * (v.comision_cobro_pct / 100);
            return (
              <div key={v.id} className="bg-background border border-border rounded-2xl p-3">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-card-foreground truncate">{v.nombre}</div>
                    <div className="text-[11px] font-mono text-muted-foreground">Prefix {v.prefijo} · {nClientes} client(s){!v.activo ? " · Inactive" : ""}</div>
                  </div>
                  {!readOnly && (
                    <button onClick={() => openEdit(v)} className="shrink-0 px-2.5 py-1 rounded-lg bg-card border border-border text-xs font-bold text-primary">
                      Edit
                    </button>
                  )}
                </div>
                <div className="h-px bg-border my-2" />
                {(v.base_comision === "venta" || v.base_comision === "ambas") && (
                  <div className="flex items-center justify-between text-xs py-0.5">
                    <span className="text-muted-foreground">Sales ({v.comision_venta_pct}%) · {fmt(venta)}</span>
                    <span className="font-bold text-primary">{fmt(comVenta)}</span>
                  </div>
                )}
                {(v.base_comision === "cobros" || v.base_comision === "ambas") && (
                  <div className="flex items-center justify-between text-xs py-0.5">
                    <span className="text-muted-foreground">Collected ({v.comision_cobro_pct}%) · {fmt(cobro)}</span>
                    <span className="font-bold text-primary">{fmt(comCobro)}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!readOnly && (
        <button onClick={openNew} className={`w-full mt-3 py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY}`}>
          + Add salesperson
        </button>
      )}

      {showForm && (
        <Modal title={editId ? "Edit Salesperson" : "New Salesperson"} onClose={() => setShowForm(false)}>
          <Field label="Name *">
            <input
              value={form.nombre}
              onChange={(e) => setForm({ ...form, nombre: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Prefix (2 digits) *">
            <input
              value={form.prefijo}
              onChange={(e) => setForm({ ...form, prefijo: e.target.value.replace(/\D/g, "").slice(0, 2) })}
              placeholder="E.g. 02"
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base font-mono outline-none focus:ring-2 focus:ring-ring"
            />
            <p className="text-[11px] text-muted-foreground mt-1">Used as the client number prefix (e.g. {form.prefijo || "02"}-0001) for clients assigned to this salesperson.</p>
          </Field>
          <Row2>
            <Field label="Commission on sales (%)">
              <MoneyInput
                value={Number(form.comision_venta_pct) || 0}
                onChange={(n) => setForm({ ...form, comision_venta_pct: String(n) })}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
            <Field label="Commission on collections (%)">
              <MoneyInput
                value={Number(form.comision_cobro_pct) || 0}
                onChange={(n) => setForm({ ...form, comision_cobro_pct: String(n) })}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
          </Row2>
          <Field label="What counts as commission">
            <div className="flex gap-1.5">
              {(["venta", "cobros", "ambas"] as const).map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setForm({ ...form, base_comision: b })}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold border ${form.base_comision === b ? "bg-primary text-primary-foreground border-primary" : "bg-muted text-muted-foreground border-transparent"}`}
                >
                  {b === "venta" ? "Sales" : b === "cobros" ? "Collections" : "Both"}
                </button>
              ))}
            </div>
          </Field>
          <label className="flex items-center gap-2.5 py-2 cursor-pointer">
            <input type="checkbox" checked={form.activo} onChange={(e) => setForm({ ...form, activo: e.target.checked })} className="w-4 h-4 accent-primary" />
            <span className="text-sm text-card-foreground">Active (selectable for new clients)</span>
          </label>
          <div className="flex gap-2.5 mt-2">
            {editId && (
              <button onClick={handleDelete} className={`px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_DESTRUCTIVE}`}>
                Delete
              </button>
            )}
            <button onClick={() => setShowForm(false)} className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}>
              Cancel
            </button>
            <button onClick={handleSave} disabled={saving} className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
};

// Brands: mismo esquema bidireccional que Categories (escribir el nombre una
// vez, despues marcar productos) pero opera directo sobre productos.fabricante
// (string simple, un solo valor por producto) en vez del jsonb de categorias
// multi-valor — asi no hay que abrir el "edit" de cada producto para
// asignarle una marca.
const MarcasModal = ({ onClose }: { onClose: () => void }) => {
  const { productos, setProductoFabricante, almacenes, readOnly } = useData();
  const [marcaSel, setMarcaSel] = useState<string | null>(null);
  const [nuevaMarca, setNuevaMarca] = useState("");
  const [prodSearch, setProdSearch] = useState("");
  const [almacenFiltro, setAlmacenFiltro] = useState<string>("todos");
  const [renombrando, setRenombrando] = useState(false);
  const [nombreEditado, setNombreEditado] = useState("");
  const [saving, setSaving] = useState(false);

  const marcas = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of productos) {
      const m = (p.fabricante || "").trim();
      if (!m) continue;
      map.set(m, (map.get(m) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], "en"));
  }, [productos]);

  const seleccionarOCrear = () => {
    const nombre = nuevaMarca.trim();
    if (!nombre) return;
    setMarcaSel(nombre);
    setNuevaMarca("");
    setProdSearch("");
  };

  const toggleProducto = async (prodId: string, tiene: boolean) => {
    if (!marcaSel) return;
    try {
      await setProductoFabricante(prodId, tiene ? "" : marcaSel);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const eliminarMarca = async () => {
    if (!marcaSel) return;
    if (!confirm(`Remove "${marcaSel}" from all its products? This cannot be undone.`)) return;
    try {
      await Promise.all(
        productos.filter((p) => p.fabricante === marcaSel).map((p) => setProductoFabricante(p.id, ""))
      );
      setMarcaSel(null);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const abrirRenombrar = () => {
    setNombreEditado(marcaSel || "");
    setRenombrando(true);
  };

  const guardarRenombre = async () => {
    const nuevo = nombreEditado.trim();
    if (!marcaSel || !nuevo || nuevo === marcaSel || saving) { setRenombrando(false); return; }
    setSaving(true);
    try {
      await Promise.all(
        productos.filter((p) => p.fabricante === marcaSel).map((p) => setProductoFabricante(p.id, nuevo))
      );
      setMarcaSel(nuevo);
      setRenombrando(false);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const prodResultadosTodos = useMemo(() => {
    if (!marcaSel) return [];
    const porAlmacen = almacenFiltro === "todos" ? productos : productos.filter((p) => (p.almacen || almacenPrincipal(almacenes)) === almacenFiltro);
    return prodSearch.trim()
      ? flexibleSearch(porAlmacen, prodSearch, (p) => [p.nom, p.sku, p.barcode, p.fabricante].filter(Boolean).join(" "), (p) => p.nom)
      : [...porAlmacen].sort((a, b) => {
          const aIn = a.fabricante === marcaSel ? 0 : 1;
          const bIn = b.fabricante === marcaSel ? 0 : 1;
          if (aIn !== bIn) return aIn - bIn;
          return (a.sku || "").localeCompare(b.sku || "", "en", { numeric: true }) || a.nom.localeCompare(b.nom, "en");
        });
  }, [marcaSel, prodSearch, productos, almacenFiltro, almacenes]);
  const { visible: prodResultados, hasMore: prodHasMore, remaining: prodRemaining, loadMore: prodLoadMore } = usePagedList(
    prodResultadosTodos,
    [marcaSel, prodSearch, almacenFiltro]
  );

  return (
    <Modal title={marcaSel || "Brands"} onClose={onClose}>
      {!marcaSel ? (
        <>
          <p className="text-xs text-muted-foreground mb-3">
            Type a brand name once, then mark which products belong to it — no need to open each product's edit form.
          </p>
          {marcas.length > 0 && (
            <div className="border border-border rounded-3xl overflow-hidden mb-3">
              {marcas.map(([nombre, count]) => (
                <button
                  key={nombre}
                  onClick={() => { setMarcaSel(nombre); setProdSearch(""); }}
                  className="w-full flex items-center justify-between px-4 py-3 border-b border-border last:border-b-0 bg-card text-left hover:bg-muted"
                >
                  <span className="text-sm font-semibold text-card-foreground">{nombre}</span>
                  <span className="text-xs text-muted-foreground">{count} product{count === 1 ? "" : "s"}</span>
                </button>
              ))}
            </div>
          )}
          {marcas.length === 0 && <Empty text="No brands assigned yet." />}
          {!readOnly && (
            <div className="flex gap-2">
              <input
                value={nuevaMarca}
                onChange={(e) => setNuevaMarca(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") seleccionarOCrear(); }}
                placeholder="New brand name (e.g. Karseell)…"
                autoComplete="off"
                className="flex-1 px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                onClick={seleccionarOCrear}
                disabled={!nuevaMarca.trim()}
                className={`shrink-0 px-4 py-2.5 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
              >
                Add
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between mb-3">
            <button
              onClick={() => setMarcaSel(null)}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-card border border-border text-[13px] font-medium text-primary"
            >
              ‹ Brands
            </button>
            {!readOnly && (
              <div className="flex items-center gap-3">
                <button onClick={abrirRenombrar} className="text-xs font-bold text-primary underline">
                  Rename
                </button>
                <button onClick={eliminarMarca} className="text-xs font-bold text-destructive underline">
                  Delete brand
                </button>
              </div>
            )}
          </div>
          {renombrando ? (
            <div className="flex gap-2 mb-3">
              <input
                value={nombreEditado}
                onChange={(e) => setNombreEditado(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") guardarRenombre(); if (e.key === "Escape") setRenombrando(false); }}
                autoFocus
                autoComplete="off"
                className="flex-1 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
              <button onClick={() => setRenombrando(false)} className={`shrink-0 px-3 py-2 rounded-xl font-bold text-sm ${GLASS_BTN}`}>
                Cancel
              </button>
              <button onClick={guardarRenombre} disabled={saving || !nombreEditado.trim()} className={`shrink-0 px-4 py-2 rounded-xl font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
                {saving ? "..." : "Save"}
              </button>
            </div>
          ) : (
            <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
              Products in "{marcaSel}"
            </div>
          )}
          <div className="inline-flex bg-muted rounded-full p-1 shadow-sm gap-0.5 mb-2">
            {[{ id: "todos", label: "All" }, ...almacenes.filter((x) => x.activo).map((x) => ({ id: x.id, label: `${x.icono} ${x.nombre}` }))].map((a) => (
              <button
                key={a.id}
                onClick={() => setAlmacenFiltro(a.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${almacenFiltro === a.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}
              >
                {a.label}
              </button>
            ))}
          </div>
          <input
            value={prodSearch}
            onChange={(e) => setProdSearch(e.target.value)}
            placeholder="Search product by name, SKU or brand…"
            autoComplete="off"
            className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring mb-2"
          />
          <div className="border border-border rounded-3xl overflow-hidden">
            {prodResultados.map((p) => {
              const tiene = p.fabricante === marcaSel;
              return (
                <button
                  key={p.id}
                  onClick={() => !readOnly && toggleProducto(p.id, tiene)}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0 bg-card text-left"
                >
                  <span
                    className={`w-5 h-5 shrink-0 rounded-md border flex items-center justify-center text-[11px] font-bold ${
                      tiene ? "bg-primary border-primary text-primary-foreground" : "border-border bg-background text-transparent"
                    }`}
                  >
                    ✓
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-card-foreground truncate uppercase leading-tight">{p.nom}</div>
                    <div className="text-[10px] font-mono text-muted-foreground">
                      {p.sku}
                      {p.fabricante && p.fabricante !== marcaSel ? ` · currently "${p.fabricante}"` : ""}
                    </div>
                  </div>
                </button>
              );
            })}
            {prodResultados.length === 0 && <div className="px-3 py-3 text-xs text-muted-foreground">No products found</div>}
          </div>
          <LoadMoreButton hasMore={prodHasMore} remaining={prodRemaining} onClick={prodLoadMore} />
          <p className="text-[11px] text-muted-foreground mt-2">Tap a product to assign or remove this brand. A product can only have one brand.</p>
        </>
      )}
    </Modal>
  );
};

const Inventario = () => {
  const { productos, facturas, addProducto, addProductosBulk, updateProducto, updateProductoFoto, deleteProducto, categorias, setProductoCategoriaValor, almacenes, readOnly } = useData();
  const [showTopProductos, setShowTopProductos] = useState(false);
  const [showListasPrecios, setShowListasPrecios] = useState(false);
  const [showCatalogo, setShowCatalogo] = useState(false);
  const [showCategorias, setShowCategorias] = useState(false);
  const [showMarcas, setShowMarcas] = useState(false);
  const [showConteo, setShowConteo] = useState(false);
  const [showInvTools, setShowInvTools] = useState(false);
  const [q, setQ] = useState("");
  const [show, setShow] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [foto, setFoto] = useState<string | null>(null);
  const [fotoAmpliada, setFotoAmpliada] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [bulkRows, setBulkRows] = useState<BulkRow[]>([]);
  const [bulkErr, setBulkErr] = useState("");
  const [bulkSaving, setBulkSaving] = useState(false);
  const [showBulkFotos, setShowBulkFotos] = useState(false);
  const [bulkFotosMatches, setBulkFotosMatches] = useState<{ sku: string; prodId: string; nom: string; dataUrl: string }[]>([]);
  const [bulkFotosNoMatch, setBulkFotosNoMatch] = useState<string[]>([]);
  const [bulkFotosSaving, setBulkFotosSaving] = useState(false);
  const [bulkFotosProgress, setBulkFotosProgress] = useState(0);
  const [etqInput, setEtqInput] = useState("");
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<SortKey>("sku");
  const [invColumnas, setInvColumnas] = useState<2 | 3>(3);
  const [almacen, setAlmacen] = useState<string>(() => almacenPrincipal(almacenes));
  const [formAlmacen, setFormAlmacen] = useState<string>(() => almacenPrincipal(almacenes));
  const [form, setForm] = useState({
    nom: "",
    sku: "",
    fabricante: "",
    etiquetas: [] as string[],
    precio: "",
    costo: "",
    cajas: "",
    stock: "",
    min: "5",
    barcode: "",
    liquidacion: false,
    precioLiq: "",
    ubicacion: "",
  });

  const productosAlmacen = useMemo(
    () =>
      productos.filter((p) => (p.almacen || almacenPrincipal(almacenes)) === almacen),
    [productos, almacen, almacenes]
  );

  // All unique tags across products, for the filter row
  const allTags = useMemo(() => {
    const set = new Set<string>();
    productosAlmacen.forEach((p) => (p.etiquetas || []).forEach((t) => set.add(t)));
    return Array.from(set).sort((a, b) => a.localeCompare(b, "en"));
  }, [productosAlmacen]);

  // Ubicaciones ya usadas en el almacen del formulario, para ofrecerlas como
  // pastillas al editar un producto (evita variantes del mismo estante).
  const ubicacionesDelAlmacen = useMemo(() => {
    const set = new Set<string>();
    productos.forEach((p) => {
      if ((p.almacen || almacenPrincipal(almacenes)) !== formAlmacen) return;
      const u = (p.ubicacion || "").trim();
      if (u) set.add(u);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  }, [productos, formAlmacen, almacenes]);

  // Texto buscable por producto: nombre, sku, barcode y tags. flexibleSearch
  // tokeniza el query y matchea cada palabra sin importar el orden, con
  // tolerancia a typos y variantes foneticas (ver lib/search.ts).
  const filtered = useMemo(() => {
    let list = productosAlmacen;

    if (q.trim()) {
      list = flexibleSearch(
        productosAlmacen,
        q,
        (p) => [p.nom, p.sku, p.barcode, ...(p.etiquetas || [])].filter(Boolean).join(" "),
        (p) => p.nom
      );
    }

    // Tag filter (product must contain ALL selected tags)
    if (tagFilter.length) {
      list = list.filter((p) => {
        const pNorm = (p.etiquetas || []).map(normTag);
        return tagFilter.every((t) => pNorm.includes(normTag(t)));
      });
    }

    // Sorting. When there's an active search query AND no explicit sort column
    // selected, preserve the relevance order from the search above.
    // Only apply column sort when the user explicitly chooses one.
    const sorted = [...list];
    const textCmp = (a: string, b: string) =>
      (a || "").localeCompare(b || "", "en", { sensitivity: "base", numeric: true });
    const blankLast = (v: string) => (v && v.trim() ? 0 : 1);

    const hasQuery = q.trim().length > 0;

    if (sortBy === "precio") {
      sorted.sort((a, b) => (b.precio || 0) - (a.precio || 0));
    } else if (sortBy === "stock") {
      sorted.sort((a, b) => (b.stock || 0) - (a.stock || 0));
    } else if (sortBy === "fabricante") {
      sorted.sort(
        (a, b) =>
          blankLast(a.fabricante || "") - blankLast(b.fabricante || "") ||
          textCmp(a.fabricante || "", b.fabricante || "") ||
          textCmp(a.nom, b.nom)
      );
    } else if (sortBy === "barcode") {
      sorted.sort(
        (a, b) =>
          blankLast(a.barcode || "") - blankLast(b.barcode || "") ||
          textCmp(a.barcode || "", b.barcode || "")
      );
    } else if (sortBy === "nom") {
      sorted.sort((a, b) => textCmp(a.nom, b.nom));
    } else if (sortBy === "ubicacion") {
      // Los sin ubicacion al final: es justo lo que hay que ir a llenar.
      sorted.sort(
        (a, b) =>
          blankLast(a.ubicacion || "") - blankLast(b.ubicacion || "") ||
          textCmp(a.ubicacion || "", b.ubicacion || "") ||
          textCmp(a.nom, b.nom)
      );
    } else if (sortBy === "sku" || !hasQuery) {
      // SKU A-Z: se aplica siempre que el usuario lo elija explicitamente,
      // o como default cuando no hay busqueda activa (para no pisar relevancia).
      sorted.sort(
        (a, b) =>
          blankLast(a.sku || "") - blankLast(b.sku || "") ||
          textCmp(a.sku || "", b.sku || "")
      );
    }

    return sorted;
  }, [productosAlmacen, q, tagFilter, sortBy]);

  const { visible: visibleProductos, hasMore, remaining, loadMore } = usePagedList(filtered, [
    q,
    tagFilter,
    sortBy,
    almacen,
  ]);

  // Las etiquetas son palabras unicas separadas por espacio (como las keywords
  // de busqueda de Amazon): cada palabra es una sugerencia de busqueda aparte,
  // nunca una frase de varias palabras.
  const addTag = (raw: string) => {
    const palabras = raw
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!palabras.length) return;
    setForm((f) => {
      const existentes = new Set(f.etiquetas.map((e) => normTag(e)));
      const agregadas: string[] = [];
      palabras.forEach((p) => {
        if (!existentes.has(normTag(p))) {
          existentes.add(normTag(p));
          agregadas.push(p);
        }
      });
      return { ...f, etiquetas: [...f.etiquetas, ...agregadas] };
    });
    setEtqInput("");
  };

  const removeTag = (t: string) =>
    setForm((f) => ({ ...f, etiquetas: f.etiquetas.filter((e) => e !== t) }));

  const toggleTagFilter = (t: string) =>
    setTagFilter((prev) =>
      prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]
    );

  const openNew = () => {
    setEditId(null);
    setFoto(null);
    setEtqInput("");
    setFormAlmacen(almacen);
    setForm({
      nom: "",
      sku: "",
      fabricante: "",
      etiquetas: [],
      precio: "",
      costo: "",
      cajas: "",
      stock: "",
      min: "5",
      barcode: "",
      liquidacion: false,
      precioLiq: "",
      ubicacion: "",
    });
    setMenuOpen(false);
    setShow(true);
  };

  // Stock y foto con los que se abrio el form: si no cambian, no se guardan.
  const originalRef = useRef<{ stock: number; foto: string | null }>({ stock: 0, foto: null });
  const openEdit = (p: Producto) => {
    setEditId(p.id);
    originalRef.current = { stock: Number(p.stock) || 0, foto: p.foto || null };
    setFoto(p.foto || null);
    setEtqInput("");
    setFormAlmacen(p.almacen || almacenPrincipal(almacenes));
    setForm({
      nom: p.nom || "",
      sku: p.sku || "",
      fabricante: p.fabricante || "",
      etiquetas: p.etiquetas || [],
      precio: String(p.precio),
      costo: String(p.costo ?? ""),
      cajas: String(p.cajas ?? ""),
      stock: String(p.stock),
      min: String(p.min),
      barcode: p.barcode || "",
      liquidacion: !!p.liquidacion,
      precioLiq: p.precio_liquidacion != null ? String(p.precio_liquidacion) : "",
      ubicacion: p.ubicacion || "",
    });
    setShow(true);
  };

  const handleSave = async () => {
    if (!form.nom.trim()) {
      alert("Enter the name");
      return;
    }

    // El SKU y el nombre no pueden repetirse dentro del mismo almacen
    // (excluyendo el propio producto cuando se esta editando).
    const skuNuevo = form.sku.trim().toLowerCase();
    const nomNuevo = normTag(form.nom);
    const otrosDelAlmacen = productos.filter(
      (p) => p.id !== editId && (p.almacen || almacenPrincipal(almacenes)) === formAlmacen
    );
    if (skuNuevo) {
      const skuDup = otrosDelAlmacen.find((p) => (p.sku || "").trim().toLowerCase() === skuNuevo);
      if (skuDup) {
        alert(`There is already a product with SKU "${form.sku}" in this warehouse: ${skuDup.nom}`);
        return;
      }
    }
    const nomDup = otrosDelAlmacen.find((p) => normTag(p.nom) === nomNuevo);
    if (nomDup) {
      alert(`There is already a product with this name in this warehouse: ${nomDup.nom}`);
      return;
    }

    // Fold any pending word(s) still in the input box into the list
    const pendientes = etqInput
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((p) => p && !form.etiquetas.some((e) => normTag(e) === normTag(p)));
    const etiquetas = [...form.etiquetas, ...pendientes];
    const productData = {
      nom: form.nom,
      sku: form.sku,
      fabricante: form.fabricante,
      etiquetas,
      precio: Number(form.precio),
      costo: Number(form.costo),
      cajas: Number(form.cajas),
      stock: almacenInfo(almacenes, formAlmacen).lleva_stock ? Number(form.stock) : 0,
      min: almacenInfo(almacenes, formAlmacen).lleva_stock ? Number(form.min) : 0,
      barcode: form.barcode,
      foto,
      almacen: formAlmacen,
      liquidacion: form.liquidacion,
      precio_liquidacion: form.liquidacion && Number(form.precioLiq) > 0 ? Number(form.precioLiq) : null,
      ubicacion: form.ubicacion,
    };
    try {
      if (editId) {
        const omitir: ("stock" | "foto")[] = [];
        if (productData.stock === originalRef.current.stock) omitir.push("stock");
        if ((foto || null) === originalRef.current.foto) omitir.push("foto");
        await updateProducto(editId, productData, omitir);
      } else {
        await addProducto(productData);
      }
      setShow(false);
    } catch (err) {
      alert(`Could not save the product: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleFotoUpload = (file: File | undefined) => {
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const CANVAS_SIZE = 800;
        const canvas = document.createElement("canvas");
        canvas.width = CANVAS_SIZE;
        canvas.height = CANVAS_SIZE;
        
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        
        // Draw white background
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        
        // Calculate scaling to fit the entire image inside the square
        // while maintaining aspect ratio
        const imgAspect = img.width / img.height;
        const canvasAspect = 1; // square
        
        let scaledWidth: number, scaledHeight: number;
        if (imgAspect > canvasAspect) {
          // Image is wider than tall - fit to height
          scaledHeight = CANVAS_SIZE;
          scaledWidth = CANVAS_SIZE * imgAspect;
        } else {
          // Image is taller than wide - fit to width
          scaledWidth = CANVAS_SIZE;
          scaledHeight = CANVAS_SIZE / imgAspect;
        }
        
        // Center the image
        const x = (CANVAS_SIZE - scaledWidth) / 2;
        const y = (CANVAS_SIZE - scaledHeight) / 2;
        
        // Draw the complete, scaled image centered
        ctx.drawImage(img, x, y, scaledWidth, scaledHeight);
        
        let optimized = canvas.toDataURL("image/jpeg", 0.75);
        if (optimized.length > 300000) {
          const small = document.createElement("canvas");
          small.width = 500;
          small.height = 500;
          const sctx = small.getContext("2d");
          if (sctx) {
            sctx.fillStyle = "#ffffff";
            sctx.fillRect(0, 0, 500, 500);
            sctx.drawImage(canvas, 0, 0, 500, 500);
            optimized = small.toDataURL("image/jpeg", 0.6);
          }
        }
        setFoto(optimized);
      };
      img.src = e.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const openBulk = () => {
    setMenuOpen(false);
    setBulkRows([]);
    setBulkErr("");
    setShowBulk(true);
  };

  const compressImageBuffer = (buffer: ArrayBuffer): Promise<string> =>
    new Promise((resolve, reject) => {
      const blob = new Blob([buffer]);
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const CANVAS_SIZE = 800;
        const canvas = document.createElement("canvas");
        canvas.width = CANVAS_SIZE;
        canvas.height = CANVAS_SIZE;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("no ctx"));
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        const aspect = img.width / img.height;
        let sw = CANVAS_SIZE, sh = CANVAS_SIZE;
        if (aspect > 1) { sh = CANVAS_SIZE / aspect; } else { sw = CANVAS_SIZE * aspect; }
        ctx.drawImage(img, (CANVAS_SIZE - sw) / 2, (CANVAS_SIZE - sh) / 2, sw, sh);
        let out = canvas.toDataURL("image/jpeg", 0.75);
        if (out.length > 300000) {
          const s = document.createElement("canvas"); s.width = 500; s.height = 500;
          const sc = s.getContext("2d");
          if (sc) { sc.fillStyle = "#fff"; sc.fillRect(0, 0, 500, 500); sc.drawImage(canvas, 0, 0, 500, 500); out = s.toDataURL("image/jpeg", 0.6); }
        }
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("load error")); };
      img.src = url;
    });

  const handleBulkFotosZip = async (file: File) => {
    setBulkFotosMatches([]);
    setBulkFotosNoMatch([]);
    try {
      const zip = await JSZip.loadAsync(file);
      const IMAGE_EXT = /\.(jpe?g|png|webp|gif)$/i;
      const matched: { sku: string; prodId: string; nom: string; dataUrl: string }[] = [];
      const noMatch: string[] = [];
      const files = Object.entries(zip.files).filter(([name, f]) => !f.dir && IMAGE_EXT.test(name));
      for (const [name, zipFile] of files) {
        const baseName = name.split("/").pop() || name;
        const sku = baseName.replace(/\.[^.]+$/, "").trim();
        const prod = productos.find((p) => (p.sku || "").trim().toLowerCase() === sku.toLowerCase());
        if (!prod) { noMatch.push(sku); continue; }
        const buffer = await zipFile.async("arraybuffer");
        const dataUrl = await compressImageBuffer(buffer);
        matched.push({ sku, prodId: prod.id, nom: prod.nom, dataUrl });
      }
      setBulkFotosMatches(matched);
      setBulkFotosNoMatch(noMatch);
    } catch (err) {
      alert(`Error reading ZIP: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const applyBulkFotos = async () => {
    setBulkFotosSaving(true);
    setBulkFotosProgress(0);
    let done = 0;
    for (const m of bulkFotosMatches) {
      await updateProductoFoto(m.prodId, m.dataUrl);
      done++;
      setBulkFotosProgress(Math.round((done / bulkFotosMatches.length) * 100));
    }
    setBulkFotosSaving(false);
    setShowBulkFotos(false);
    setBulkFotosMatches([]);
    setBulkFotosNoMatch([]);
  };

  // Normalize a header to match it loosely (ignore case, accents, spaces)
  const norm = (s: string) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]/g, "");

  const COLS: Record<keyof Omit<BulkRow, "_error" | "_warning">, string[]> = {
    sku: ["sku"],
    nom: ["descripcion", "descripcionn", "nombre", "producto", "description", "name", "product"],
    fabricante: ["fabricante", "marca", "proveedor", "manufacturer", "brand", "supplier"],
    stock: ["inventarioactual", "inventario", "stock", "existencia", "currentstock", "inventory", "qty", "quantity"],
    cajas: ["cantidadporcajas", "cantidadcajas", "cajas", "porcaja", "unidadesporcaja", "unitsperbox", "perbox", "boxqty"],
    barcode: ["codigodebarras", "codigobarras", "barcode", "cb"],
    precio: ["precio", "precioventa", "venta", "price", "saleprice"],
    costo: ["costo", "preciocosto", "cost"],
    min: ["inventariominimo", "minimo", "stockminimo", "min", "minimumstock", "minstock"],
  };

  const findKey = (headers: string[], aliases: string[]) => {
    const normalized = headers.map(norm);
    for (const a of aliases) {
      const idx = normalized.indexOf(a);
      if (idx !== -1) return headers[idx];
    }
    return null;
  };

  const handleExcelUpload = async (file: File | undefined) => {
    if (!file) return;
    setBulkErr("");
    try {
      const XLSX = await import("xlsx");
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });
      if (!json.length) {
        setBulkErr("The file is empty or has no data rows.");
        setBulkRows([]);
        return;
      }
      const headers = Object.keys(json[0]);
      const keyMap = {
        sku: findKey(headers, COLS.sku),
        nom: findKey(headers, COLS.nom),
        fabricante: findKey(headers, COLS.fabricante),
        stock: findKey(headers, COLS.stock),
        cajas: findKey(headers, COLS.cajas),
        barcode: findKey(headers, COLS.barcode),
        precio: findKey(headers, COLS.precio),
        costo: findKey(headers, COLS.costo),
        min: findKey(headers, COLS.min),
      };
      if (!keyMap.nom) {
        setBulkErr(
          "Couldn't find the 'Description' column. Check the headers or download the template."
        );
        setBulkRows([]);
        return;
      }
      const num = (v: unknown) => {
        const n = Number(String(v).replace(/[^0-9.-]/g, ""));
        return isNaN(n) ? 0 : n;
      };
      const rows: BulkRow[] = json.map((r) => {
        const nom = String(keyMap.nom ? r[keyMap.nom] : "").trim();
        const precio = keyMap.precio ? num(r[keyMap.precio]) : 0;
        const costo = keyMap.costo ? num(r[keyMap.costo]) : 0;
        const stock = keyMap.stock ? num(r[keyMap.stock]) : 0;

        let error: string | undefined;
        let warning: string | undefined;
        
        if (!nom) {
          error = "Missing description";
        } else if (costo < 0) {
          error = "Invalid cost";
        } else if (stock < 0) {
          error = "Stock cannot be negative";
        }
        
        // Precio en 0 es advertencia, no error
        if (precio === 0) {
          warning = "Price is $0";
        }

        return {
          sku: String(keyMap.sku ? r[keyMap.sku] : "").trim(),
          nom,
          fabricante: String(keyMap.fabricante ? r[keyMap.fabricante] : "").trim(),
          stock,
          cajas: keyMap.cajas ? num(r[keyMap.cajas]) : 0,
          barcode: String(keyMap.barcode ? r[keyMap.barcode] : "").trim(),
          precio,
          costo,
          min: keyMap.min ? num(r[keyMap.min]) : 5,
          _error: error,
          _warning: warning,
        };
      });

      // El SKU y la descripcion no pueden repetirse: ni entre filas del mismo
      // archivo, ni contra un producto que ya exista en este almacen. El SKU
      // contra la base de datos se valida aparte (permite "skip" o "update
      // prices"), pero duplicados dentro del propio archivo o por nombre
      // siempre se bloquean.
      const skuCounts = new Map<string, number>();
      const nomCounts = new Map<string, number>();
      rows.forEach((r) => {
        if (r.sku) skuCounts.set(r.sku.toLowerCase(), (skuCounts.get(r.sku.toLowerCase()) || 0) + 1);
        if (r.nom) nomCounts.set(normTag(r.nom), (nomCounts.get(normTag(r.nom)) || 0) + 1);
      });
      const nomExistente = new Set(productosAlmacen.map((p) => normTag(p.nom)));
      rows.forEach((r) => {
        if (r._error) return;
        const skuNorm = r.sku.toLowerCase();
        const nomNorm = normTag(r.nom);
        if (skuNorm && (skuCounts.get(skuNorm) || 0) > 1) {
          r._error = "Duplicate SKU in this file";
        } else if ((nomCounts.get(nomNorm) || 0) > 1) {
          r._error = "Duplicate description in this file";
        } else if (nomExistente.has(nomNorm)) {
          r._error = "A product with this name already exists in this warehouse";
        }
      });

      setBulkRows(rows);
    } catch {
      setBulkErr("Couldn't read the file. Make sure it's a valid Excel file (.xlsx).");
      setBulkRows([]);
    }
  };

  const downloadTemplate = async () => {
    const XLSX = await import("xlsx");
    const ws = XLSX.utils.aoa_to_sheet([
      [
        "SKU",
        "Descripcion",
        "Fabricante",
        "Current Stock",
        "Units per box",
        "Barcode",
        "Price",
        "Costo",
        "Minimum stock",
      ],
      ["SHP-001", "Shampoo Hidratante Pro", "Acromona", 45, 12, "7503000123401", 850, 520, 10],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Products");
    XLSX.writeFile(wb, "inventory_template.xlsx");
  };

  const confirmBulk = async (skipDuplicates = false, updatePrices = false) => {
    const valid = bulkRows.filter((r) => !r._error);
    if (!valid.length) {
      setBulkErr("No valid rows to import.");
      return;
    }
    setBulkSaving(true);
    try {
      const result = await addProductosBulk(
        valid.map((r) => ({
          nom: r.nom,
          sku: r.sku,
          fabricante: r.fabricante,
          etiquetas: [],
          barcode: r.barcode,
          precio: r.precio,
          costo: r.costo,
          cajas: r.cajas,
          stock: r.stock,
          min: r.min,
          foto: null,
          almacen,
        })),
        skipDuplicates,
        updatePrices
      );

      if (typeof result === 'object') {
        const msg = updatePrices
          ? `${result.actualizados} prices updated. ${result.insertados} new products imported.`
          : `${result.insertados} products imported successfully.${
              result.duplicados > 0 ? ` (${result.duplicados} duplicates skipped)` : ''
            }`;
        alert(msg);
        setShowBulk(false);
        setBulkRows([]);
      }
    } catch (error: unknown) {
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      console.error("[v0] Bulk upload failed:", errorMsg);

      // If it's a duplicates error, show the option to skip them
      if (errorMsg.includes("already exist")) {
        setBulkErr(`${errorMsg} You can skip them, or update only their price while keeping their photo and description.`);
      } else {
        setBulkErr(`Error saving: ${errorMsg}. Please check the console.`);
      }
    } finally {
      setBulkSaving(false);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-2.5">
        <div className="inline-flex backdrop-blur-md bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5">
          {almacenes.filter((a) => a.activo).map((a) => (
            <button
              key={a.id}
              onClick={() => setAlmacen(a.id)}
              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${
                almacen === a.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"
              }`}
            >
              {a.icono} {a.nombre}
            </button>
          ))}
        </div>
        <div className="inline-flex backdrop-blur-md bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5">
          <button
            onClick={() => setInvColumnas(2)}
            aria-label="2 columns"
            className={`px-2.5 py-1 rounded-full text-xs font-bold transition-all ${invColumnas === 2 ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}
          >
            ▥ 2
          </button>
          <button
            onClick={() => setInvColumnas(3)}
            aria-label="3 columns"
            className={`px-2.5 py-1 rounded-full text-xs font-bold transition-all ${invColumnas === 3 ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}
          >
            ▦ 3
          </button>
        </div>
      </div>
      <div className="flex items-center gap-2 mb-2.5">
        <div className="relative flex-1">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by name, code or tag..."
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
          />
          {q && (
            <button onClick={() => setQ("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button>
          )}
        </div>
      </div>
      {menuOpen && (
        <div className="fixed inset-0 z-[6]" onClick={() => setMenuOpen(false)} aria-hidden="true" />
      )}
      {!readOnly && (
        <div className={`${ADD_PILL_POS} flex flex-col items-end gap-2`}>
          {menuOpen && (
            <div className="flex flex-col gap-2 mb-1">
              <button
                onClick={openNew}
                className="flex items-center gap-2 bg-card border border-border text-card-foreground rounded-xl px-4 py-2.5 shadow-lg text-sm font-medium whitespace-nowrap"
              >
                <span className="text-base" aria-hidden="true">✏️</span>
                Add Manually
              </button>
              <button
                onClick={openBulk}
                className="flex items-center gap-2 bg-card border border-border text-card-foreground rounded-xl px-4 py-2.5 shadow-lg text-sm font-medium whitespace-nowrap"
              >
                <span className="text-base" aria-hidden="true">📄</span>
                Bulk Upload
              </button>
              <button
                onClick={() => { setMenuOpen(false); setBulkFotosMatches([]); setBulkFotosNoMatch([]); setShowBulkFotos(true); }}
                className="flex items-center gap-2 bg-card border border-border text-card-foreground rounded-xl px-4 py-2.5 shadow-lg text-sm font-medium whitespace-nowrap"
              >
                <span className="text-base" aria-hidden="true">🖼️</span>
                Bulk Photos (ZIP)
              </button>
            </div>
          )}
          <AddPillButton aria-label="Add product" active={menuOpen} onClick={() => setMenuOpen((o) => !o)} />
        </div>
      )}
      <div className="flex items-center gap-2 mb-2">
        <label
          htmlFor="sortBy"
          className="text-xs text-muted-foreground shrink-0"
        >
          Sort by
        </label>
        <select
          id="sortBy"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortKey)}
          className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
        >
          {SORT_OPTIONS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground shrink-0">
          {filtered.length} prod.
        </span>
        <button
          onClick={() => setShowInvTools(true)}
          aria-label="Inventory Tools"
          className="shrink-0 w-9 h-9 rounded-xl border border-border bg-card text-primary flex items-center justify-center text-base"
        >
          🛠️
        </button>
      </div>
      {showInvTools && (
        <InventoryToolsModal
          onClose={() => setShowInvTools(false)}
          onSelect={(id) => {
            setShowInvTools(false);
            if (id === "top") setShowTopProductos(true);
            else if (id === "lists") setShowListasPrecios(true);
            else if (id === "catalog") setShowCatalogo(true);
            else if (id === "categories") setShowCategorias(true);
            else if (id === "brands") setShowMarcas(true);
            else if (id === "count") setShowConteo(true);
          }}
        />
      )}
      {showListasPrecios && <ListasPreciosModal onClose={() => setShowListasPrecios(false)} />}
      {showCatalogo && <CatalogoModal onClose={() => setShowCatalogo(false)} />}
      {showCategorias && <CategoriasModal onClose={() => setShowCategorias(false)} />}
      {showMarcas && <MarcasModal onClose={() => setShowMarcas(false)} />}
      {showConteo && <ConteoModal onClose={() => setShowConteo(false)} />}
      {/* El mismo modal que usa el hub de Reports (2026-08-01) */}
      {showTopProductos && <TopProductosModal onClose={() => setShowTopProductos(false)} />}
      <div className={`grid gap-2.5 mb-3 ${invColumnas === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
        {visibleProductos.length ? (
          visibleProductos.map((p) => {
            const stock = Number(p.stock);
            const min = Number(p.min || 5);
            const estado =
              stock <= 0 ? "Out of stock" : stock <= min ? "Low stock" : "In Stock";
            return (
              <div
                key={p.id}
                className="bg-card border border-border rounded-3xl p-3 relative flex flex-col h-full shadow-[0_1px_2px_rgba(28,31,25,0.04)]"
              >
                {!readOnly && (
                  <button
                    onClick={() => openEdit(p)}
                    className="absolute top-2 right-2 bg-card/90 border border-border rounded-full px-2.5 py-1 text-xs font-semibold cursor-pointer text-secondary-foreground z-[1]"
                  >
                    Edit
                  </button>
                )}
                {/* Liquidacion: chip sobre la foto (arriba a la izquierda, el
                    lado libre) para no descuadrar la fila de precio/estado. */}
                {p.liquidacion && (
                  <span className="absolute top-2 left-2 z-[1] px-2 py-1 rounded-full text-[10px] font-bold bg-[#f5eee2] text-[#a3814e] border border-[#e6d9c2]">
                    🏷️{p.precio_liquidacion ? ` ${fmt(p.precio_liquidacion)}` : ""}
                  </span>
                )}
                <div
                  onClick={() => p.foto && setFotoAmpliada(p.foto)}
                  className={`w-full aspect-square rounded-xl overflow-hidden bg-white border border-border/60 flex items-center justify-center text-2xl mb-2.5 shrink-0 ${p.foto ? "cursor-pointer" : ""}`}
                >
                  {p.foto ? (
                    <img
                      src={p.foto}
                      alt={p.nom}
                      loading="lazy"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    p.icon || "📦"
                  )}
                </div>
                <div className="text-[13px] font-semibold mb-1 text-card-foreground leading-snug break-words text-pretty min-h-[2.25rem] tracking-tight uppercase">
                  {p.nom}
                </div>
                <div className="text-xs text-muted-foreground font-mono mb-0.5 break-all">
                  {p.sku}
                </div>
                {p.fabricante && (
                  <div className="text-[11px] text-muted-foreground mb-0.5 break-words">
                    {p.fabricante}
                  </div>
                )}
                <div className="mt-auto pt-2">
                  <div className="flex items-end justify-between gap-1.5 flex-wrap">
                    <div className="text-base font-extrabold text-card-foreground tabular-nums tracking-tight">
                      {fmt(p.precio)}
                    </div>
                    {!almacenInfo(almacenes, almacen).lleva_stock ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold inline-flex bg-[#f5eee2] text-[#a3814e]">
                        {almacenInfo(almacenes, almacen).icono} {almacenInfo(almacenes, almacen).nombre.toUpperCase()}
                      </span>
                    ) : (
                      <Badge e={estado} />
                    )}
                  </div>
                  {almacenInfo(almacenes, almacen).lleva_stock && (
                    <div className="text-xs text-muted-foreground mt-1">
                      Stock: {stock} units
                      {p.ubicacion && (
                        <span className="ml-1 font-mono font-bold text-primary">· 📍{p.ubicacion}</span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        ) : (
          <div className="col-span-2">
            <Empty text="No products. Tap + to add one." />
          </div>
        )}
      </div>
      <LoadMoreButton hasMore={hasMore} remaining={remaining} onClick={loadMore} />

      {showBulkFotos && (
        <Modal title="Bulk Photos Upload (ZIP)" onClose={() => { setShowBulkFotos(false); setBulkFotosMatches([]); setBulkFotosNoMatch([]); }}>
          <p className="text-sm text-muted-foreground mb-3 leading-relaxed">
            Upload a ZIP file with images named by SKU (e.g. <span className="font-mono">rb-001.jpg</span>). Images can be in subfolders. Each image will be matched to the product with that SKU.
          </p>
          <label className="block w-full cursor-pointer">
            <div className="w-full border-2 border-dashed border-border rounded-xl py-6 flex flex-col items-center gap-2 bg-muted/30 hover:bg-muted/50 transition-colors">
              <span className="text-3xl">🗜️</span>
              <span className="text-sm font-medium text-card-foreground">Select ZIP file</span>
              <span className="text-xs text-muted-foreground">Images named by SKU inside</span>
            </div>
            <input
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleBulkFotosZip(f); e.target.value = ""; }}
            />
          </label>
          {(bulkFotosMatches.length > 0 || bulkFotosNoMatch.length > 0) && (
            <div className="mt-4 space-y-3">
              {bulkFotosMatches.length > 0 && (
                <div>
                  <p className="text-xs font-bold text-card-foreground mb-2">✅ {bulkFotosMatches.length} matched products</p>
                  <div className="grid grid-cols-3 gap-2 max-h-52 overflow-y-auto">
                    {bulkFotosMatches.map((m) => (
                      <div key={m.prodId} className="bg-card border border-border rounded-lg p-1.5 flex flex-col items-center gap-1">
                        <img src={m.dataUrl} alt={m.nom} className="w-full aspect-square object-contain rounded" />
                        <span className="text-[10px] font-mono text-muted-foreground truncate w-full text-center">{m.sku}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {bulkFotosNoMatch.length > 0 && (
                <div>
                  <p className="text-xs font-bold text-destructive mb-1">❌ {bulkFotosNoMatch.length} SKUs not found</p>
                  <div className="flex flex-wrap gap-1">
                    {bulkFotosNoMatch.slice(0, 20).map((s) => (
                      <span key={s} className="text-[10px] font-mono bg-red-50 text-destructive px-1.5 py-0.5 rounded">{s}</span>
                    ))}
                    {bulkFotosNoMatch.length > 20 && <span className="text-[10px] text-muted-foreground">+{bulkFotosNoMatch.length - 20} more</span>}
                  </div>
                </div>
              )}
              {bulkFotosMatches.length > 0 && (
                <div>
                  {bulkFotosSaving && (
                    <div className="mb-2">
                      <div className="h-2 bg-muted rounded-full overflow-hidden">
                        <div className="h-full bg-primary transition-all" style={{ width: `${bulkFotosProgress}%` }} />
                      </div>
                      <p className="text-xs text-muted-foreground mt-1 text-center">{bulkFotosProgress}%</p>
                    </div>
                  )}
                  <button
                    onClick={applyBulkFotos}
                    disabled={bulkFotosSaving}
                    className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-sm disabled:opacity-50"
                  >
                    {bulkFotosSaving ? `Uploading... ${bulkFotosProgress}%` : `Apply ${bulkFotosMatches.length} photos`}
                  </button>
                </div>
              )}
            </div>
          )}
        </Modal>
      )}

      {showBulk && (
        <Modal title="Bulk Upload Inventory" onClose={() => setShowBulk(false)}>
          <div className="text-sm text-muted-foreground mb-3 leading-relaxed">
            Upload an Excel file (.xlsx) with these columns:{" "}
            <span className="font-medium text-card-foreground">
              SKU, Description, Brand, Current Stock, Units per box, Barcode, Price, Cost, Minimum stock
            </span>
            .
          </div>
          <button
            onClick={downloadTemplate}
            className="w-full px-4 py-2.5 rounded-xl bg-secondary text-secondary-foreground font-medium text-sm mb-3"
          >
            Download sample template
          </button>
          <div
            onClick={() => document.getElementById("excelInput")?.click()}
            className="w-full h-28 rounded-xl border-2 border-dashed border-border flex flex-col items-center justify-center cursor-pointer bg-muted mb-3"
          >
            <div className="text-2xl">📊</div>
            <div className="text-sm text-muted-foreground mt-1">
              Tap to select Excel file
            </div>
          </div>
          <input
            id="excelInput"
            type="file"
            accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(e) => handleExcelUpload(e.target.files?.[0])}
          />

          {bulkErr && (
            <div className="text-sm text-destructive mb-3 bg-red-50 rounded-lg px-3 py-2">
              {bulkErr}
            </div>
          )}

          {bulkRows.length > 0 && (
            <>
              <div className="text-sm font-semibold text-card-foreground mb-2">
                Preview ({bulkRows.filter((r) => !r._error).length} of{" "}
                {bulkRows.length} valid)
              </div>
              <div className="max-h-60 overflow-auto rounded-xl border border-border mb-3">
                <table className="w-full text-xs">
                  <thead className="bg-muted sticky top-0">
                    <tr className="text-left text-muted-foreground">
                      <th className="px-2 py-1.5 font-medium">Status</th>
                      <th className="px-2 py-1.5 font-medium">Description</th>
                      <th className="px-2 py-1.5 font-medium">SKU</th>
                      <th className="px-2 py-1.5 font-medium text-right">Inv.</th>
                      <th className="px-2 py-1.5 font-medium text-right">Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkRows.map((r, i) => (
                      <tr
                        key={i}
                        className={`border-t border-border ${
                          r._error
                            ? "bg-red-50 hover:bg-red-100"
                            : r._warning
                            ? "bg-yellow-50 hover:bg-yellow-100"
                            : "bg-green-50 hover:bg-green-100"
                        }`}
                        title={r._error || r._warning || "Valid for import"}
                      >
                        <td className="px-2 py-1.5 font-medium whitespace-nowrap">
                          {r._error ? (
                            <span className="text-destructive">❌</span>
                          ) : r._warning ? (
                            <span className="text-yellow-600">!</span>
                          ) : (
                            <span className="text-green-600">✓</span>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-card-foreground max-w-xs break-words uppercase">
                          {r.nom || (
                            <span className="text-destructive italic normal-case">No name</span>
                          )}
                          {r._error && (
                            <div className="text-xs text-destructive mt-0.5">
                              {r._error}
                            </div>
                          )}
                          {r._warning && (
                            <div className="text-xs text-yellow-600 mt-0.5">
                              {r._warning}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-muted-foreground font-mono text-xs">
                          {r.sku || "-"}
                        </td>
                        <td className="px-2 py-1.5 text-right text-card-foreground">
                          {r.stock ?? "-"}
                        </td>
                        <td className="px-2 py-1.5 text-right text-card-foreground">
                          {fmt(r.precio || 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-xs text-muted-foreground bg-muted rounded-lg px-3 py-2 mb-3">
                <strong>Required fields:</strong> Description, Current Stock, Price,
                Cost. Empty fields must be 0 or valid numbers.
              </div>
            </>
          )}

          <div className="flex gap-2.5 mt-1">
            <button
              onClick={() => {
                setShowBulk(false);
                setBulkErr("");
              }}
              className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
            >
              Cancel
            </button>
            {bulkErr && bulkErr.includes("already exist") && (
              <>
                <button
                  onClick={() => confirmBulk(true, false)}
                  disabled={bulkSaving || !bulkRows.some((r) => !r._error)}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-50"
                >
                  {bulkSaving ? "Importing..." : "Skip duplicates"}
                </button>
                <button
                  onClick={() => confirmBulk(false, true)}
                  disabled={bulkSaving || !bulkRows.some((r) => !r._error)}
                  title="Updates only the price of existing SKUs (keeps photo, description and stock) and imports the new ones"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-blue-600 text-white font-bold text-sm disabled:opacity-50"
                >
                  {bulkSaving ? "Updating..." : "Update price"}
                </button>
              </>
            )}
            <button
              onClick={() => confirmBulk(false)}
              disabled={
                bulkSaving || !bulkRows.some((r) => !r._error)
              }
              className="flex-1 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-sm disabled:opacity-50"
            >
              {bulkSaving
                ? "Importing..."
                : `Import ${bulkRows.filter((r) => !r._error).length}`}
            </button>
          </div>
        </Modal>
      )}

      {show && (
        <Modal
          title={editId ? "Edit Product" : "New Product"}
          onClose={() => setShow(false)}
        >
          <Field label="Warehouse">
            <div className="inline-flex backdrop-blur-md bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5">
              {almacenes.filter((a) => a.activo).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setFormAlmacen(a.id)}
                  className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${
                    formAlmacen === a.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"
                  }`}
                >
                  {a.icono} {a.nombre}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Photo">
            <div
              onClick={() => document.getElementById("fotoInput")?.click()}
              className="w-32 h-32 rounded-xl border-2 border-dashed border-border flex flex-col items-center justify-center cursor-pointer bg-white mb-1"
            >
              {foto ? (
                <img
                  src={foto}
                  alt="Preview"
                  className="w-full h-full object-contain"
                />
              ) : (
                <>
                  <div className="text-2xl">📷</div>
                  <div className="text-xs text-muted-foreground mt-1 text-center px-1">
                    Tap
                  </div>
                </>
              )}
            </div>
            <input
              id="fotoInput"
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => handleFotoUpload(e.target.files?.[0])}
            />
            {foto && (
              <button
                onClick={() => setFoto(null)}
                className="w-full px-2.5 py-1 rounded-lg backdrop-blur-md bg-red-50/80 border border-red-200/60 text-destructive text-xs mb-1"
              >
                X Remove photo
              </button>
            )}
          </Field>
          <Field label="Barcode">
            <input
              value={form.barcode}
              onChange={(e) => setForm({ ...form, barcode: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Name *">
            <input
              value={form.nom}
              onChange={(e) => setForm({ ...form, nom: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field
            label={
              <>
                SKU <span className="text-destructive">*</span>
              </>
            }
          >
            <input
              value={form.sku}
              onChange={(e) => setForm({ ...form, sku: e.target.value })}
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Brand">
            <input
              value={form.fabricante}
              onChange={(e) => setForm({ ...form, fabricante: e.target.value })}
              placeholder="E.g. Karseell, Hair Plus, Olaplex..."
              autoComplete="off"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Tags">
            <div className="w-full px-2 py-2 rounded-xl border border-input bg-card focus-within:ring-2 focus-within:ring-ring">
              {form.etiquetas.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-1.5">
                  {form.etiquetas.map((t) => (
                    <span
                      key={t}
                      className="flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-secondary text-secondary-foreground"
                    >
                      {t}
                      <button
                        type="button"
                        onClick={() => removeTag(t)}
                        aria-label={`Quitar ${t}`}
                        className="text-secondary-foreground/70 hover:text-secondary-foreground leading-none"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <input
                value={etqInput}
                onChange={(e) => setEtqInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "," || e.key === " ") {
                    e.preventDefault();
                    addTag(etqInput);
                  } else if (e.key === "Backspace" && !etqInput && form.etiquetas.length) {
                    removeTag(form.etiquetas[form.etiquetas.length - 1]);
                  }
                }}
                onBlur={() => etqInput.trim() && addTag(etqInput)}
                placeholder="One word per tag (e.g. oil curls hair)"
                autoComplete="off"
                className="w-full px-1 py-1 bg-transparent text-card-foreground text-base outline-none"
              />
            </div>
          </Field>
          {editId && categorias.length > 0 && (
            <Field label="Categories">
              <div className="space-y-2.5">
                {categorias.map((c) => {
                  const activos = productos.find((p) => p.id === editId)?.categorias?.[c.id] || [];
                  return (
                    <div key={c.id}>
                      <div className="text-[11px] font-bold text-muted-foreground mb-1">{c.nombre}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {c.valores.map((v) => {
                          const activo = activos.includes(v);
                          return (
                            <button
                              key={v}
                              type="button"
                              disabled={readOnly}
                              onClick={() => setProductoCategoriaValor(editId, c.id, v, !activo)}
                              className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
                                activo ? "bg-primary text-primary-foreground border-primary" : "bg-muted text-muted-foreground border-transparent"
                              }`}
                            >
                              {v}
                            </button>
                          );
                        })}
                        {c.valores.length === 0 && <span className="text-xs text-muted-foreground">No values defined yet — add them from "Categories" in Inventory.</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Field>
          )}
          {editId && <ProductoVendorsField prodId={editId} />}
          <Row2>
            <Field label="Price ($)">
              <MoneyInput
                value={Number(form.precio) || 0}
                onChange={(n) => setForm({ ...form, precio: String(n) })}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
            <Field label="Cost ($)">
              <MoneyInput
                value={Number(form.costo) || 0}
                onChange={(n) => setForm({ ...form, costo: String(n) })}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
            </Field>
          </Row2>
          {Number(form.costo) > 0 && (
            <div className="text-[11px] font-semibold text-primary -mt-1 mb-2">
              Margin: {(((Number(form.precio) - Number(form.costo)) / Number(form.costo)) * 100).toFixed(0)}%
              <span className="text-muted-foreground font-normal ml-1">
                ({fmt(Number(form.precio) - Number(form.costo))})
              </span>
            </div>
          )}
          {/* Liquidacion: lo empuja en las sugerencias de New Order y, si se le
              pone precio, ese precio entra solo al agregarlo a una orden. */}
          <div className="rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 mb-3">
            <label className="flex items-center justify-between gap-2.5 cursor-pointer">
              <span className="text-sm text-card-foreground">
                🏷️ Clearance
                <span className="block text-[11px] text-muted-foreground font-normal">
                  Suggested first when taking an order
                </span>
              </span>
              <Switch
                checked={form.liquidacion}
                onCheckedChange={(v) => setForm({ ...form, liquidacion: v })}
              />
            </label>
            {form.liquidacion && (
              <div className="mt-2.5 pt-2.5 border-t border-border">
                <label className="text-[11px] text-muted-foreground block mb-1">
                  Clearance price ($) — leave at 0 to keep the regular price
                </label>
                <MoneyInput
                  value={Number(form.precioLiq) || 0}
                  onChange={(n) => setForm({ ...form, precioLiq: String(n) })}
                  className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            )}
          </div>
          {almacenInfo(almacenes, formAlmacen).lleva_stock && (
            <>
              <Row2>
                <Field label="Stock (current)">
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={form.stock}
                    onChange={(e) => setForm({ ...form, stock: e.target.value })}
                    autoComplete="off"
                    className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                  />
                </Field>
                <Field label="Units per box">
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={form.cajas}
                    onChange={(e) => setForm({ ...form, cajas: e.target.value })}
                    autoComplete="off"
                    className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                  />
                </Field>
              </Row2>
              <Field label="Minimum stock">
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={form.min}
                  onChange={(e) => setForm({ ...form, min: e.target.value })}
                  autoComplete="off"
                  className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                />
              </Field>
              {/* Ubicacion: texto libre con la nomenclatura del negocio. Las
                  pastillas ofrecen las que ya existen en este almacen para no
                  terminar con "A-1", "A01" y "a-1" siendo la misma repisa. */}
              <Field label="📍 Location in warehouse">
                <input
                  value={form.ubicacion}
                  onChange={(e) => setForm({ ...form, ubicacion: e.target.value })}
                  placeholder="E.g. A-01, Shelf 3, Aisle B / level 2..."
                  autoComplete="off"
                  className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                />
                {ubicacionesDelAlmacen.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {ubicacionesDelAlmacen.map((u) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, ubicacion: f.ubicacion === u ? "" : u }))}
                        className={`px-2.5 py-1 rounded-full text-xs font-mono font-bold border transition-all ${
                          form.ubicacion === u
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-secondary text-secondary-foreground border-transparent"
                        }`}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                )}
                <div className="text-[11px] text-muted-foreground mt-1.5">
                  Groups the printed count sheet so you count one shelf at a time.
                </div>
              </Field>
            </>
          )}
          {editId && (
            <button
              onClick={() => {
                if (confirm("Delete product?")) {
                  deleteProducto(editId)
                    .then(() => setShow(false))
                    .catch((err) =>
                      alert(`Could not delete the product: ${err instanceof Error ? err.message : String(err)}`)
                    );
                }
              }}
              className="w-full px-4 py-2.5 rounded-xl backdrop-blur-md bg-red-50/80 border border-red-200/60 text-destructive font-medium text-sm mb-3"
            >
              Delete product
            </button>
          )}
          <div className="flex gap-2.5 mt-3.5">
            <button
              onClick={() => setShow(false)}
              className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY}`}
            >
              {editId ? "Update" : "Save"} Product
            </button>
          </div>
        </Modal>
      )}

      {fotoAmpliada && (
        <div
          className="fixed inset-0 bg-black/90 z-50 flex items-center justify-center p-6"
          onClick={() => setFotoAmpliada(null)}
        >
          <img
            src={fotoAmpliada}
            alt="Enlarged photo"
            className="max-w-full max-h-full object-contain rounded-lg"
          />
          <button
            onClick={() => setFotoAmpliada(null)}
            aria-label="Close"
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/20 text-white text-xl flex items-center justify-center"
          >
            X
          </button>
        </div>
      )}
    </div>
  );
};

// Reporte de ventas perdidas por falta de stock (tabla `faltantes`, poblada
// sola en completePick). Mismo patron de period-preset que P&L/Vendedores.
const primerDiaMesFalt = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;

const FaltantesModal = ({ onClose }: { onClose: () => void }) => {
  const { faltantes } = useData();
  const [desde, setDesde] = useState(primerDiaMesFalt());
  const [hasta, setHasta] = useState(today());
  const [modo, setModo] = useState<"fecha" | "producto">("fecha");

  const aplicarPreset = (p: "month" | "lastMonth" | "quarter" | "year") => {
    const now = new Date();
    if (p === "month") { setDesde(primerDiaMesFalt(now)); setHasta(today()); }
    else if (p === "lastMonth") {
      const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const lastDay = new Date(now.getFullYear(), now.getMonth(), 0);
      setDesde(primerDiaMesFalt(lm));
      setHasta(`${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, "0")}-${String(lastDay.getDate()).padStart(2, "0")}`);
    } else if (p === "quarter") {
      const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
      setDesde(primerDiaMesFalt(new Date(now.getFullYear(), qStartMonth, 1)));
      setHasta(today());
    } else {
      setDesde(`${now.getFullYear()}-01-01`);
      setHasta(today());
    }
  };

  const enPeriodo = useMemo(
    () => faltantes.filter((f) => f.fecha >= desde && f.fecha <= hasta).sort((a, b) => b.fecha.localeCompare(a.fecha)),
    [faltantes, desde, hasta]
  );

  const total = enPeriodo.reduce((acc, f) => acc + Number(f.monto), 0);

  const porProducto = useMemo(() => {
    const map = new Map<string, { prodNom: string; sku?: string; qty: number; monto: number; veces: number }>();
    for (const f of enPeriodo) {
      const key = f.prod_id || f.prod_nom;
      const prev = map.get(key) || { prodNom: f.prod_nom, sku: f.sku, qty: 0, monto: 0, veces: 0 };
      prev.qty += Number(f.qty);
      prev.monto += Number(f.monto);
      prev.veces += 1;
      map.set(key, prev);
    }
    return Array.from(map.values()).sort((a, b) => b.monto - a.monto);
  }, [enPeriodo]);

  return (
    <Modal title="Missing Stock Report" onClose={onClose}>
      <p className="text-xs text-muted-foreground mb-3">
        Products removed from an order at pick time for having no stock ("Missing"). This is revenue you didn't invoice because you couldn't ship it.
      </p>
      <div className="flex gap-1.5 mb-3 flex-wrap">
        {[
          { id: "month", label: "This Month" },
          { id: "lastMonth", label: "Last Month" },
          { id: "quarter", label: "This Quarter" },
          { id: "year", label: "This Year" },
        ].map((p) => (
          <button key={p.id} onClick={() => aplicarPreset(p.id as "month" | "lastMonth" | "quarter" | "year")} className="px-3 py-1.5 rounded-full text-xs font-bold bg-muted text-muted-foreground">
            {p.label}
          </button>
        ))}
      </div>
      <Row2>
        <Field label="From">
          <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
        </Field>
        <Field label="To">
          <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
        </Field>
      </Row2>

      <div className="bg-muted rounded-2xl p-3.5 my-3 flex items-center justify-between">
        <span className="text-sm font-bold text-card-foreground">Lost sales</span>
        <span className="text-lg font-black text-destructive">{fmt(total)}</span>
      </div>

      <div className="inline-flex bg-muted rounded-full p-1 shadow-sm gap-0.5 mb-3">
        <button onClick={() => setModo("fecha")} className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${modo === "fecha" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          By date
        </button>
        <button onClick={() => setModo("producto")} className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${modo === "producto" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          By product
        </button>
      </div>

      {enPeriodo.length === 0 ? (
        <Empty text="No missing products in this period. 🎉" />
      ) : modo === "fecha" ? (
        <div className="border border-border rounded-3xl overflow-hidden divide-y divide-border">
          {enPeriodo.map((f) => (
            <div key={f.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-card-foreground truncate uppercase">{f.prod_nom}</div>
                <div className="text-[11px] text-muted-foreground">
                  {fdate(f.fecha)} · {f.cli}{f.orden_num ? ` · Order #${f.orden_num}` : ""} · Qty {f.qty}
                </div>
              </div>
              <div className="text-sm font-bold text-destructive shrink-0">{fmt(f.monto)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="border border-border rounded-3xl overflow-hidden divide-y divide-border">
          {porProducto.map((p) => (
            <div key={p.prodNom + (p.sku || "")} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-card-foreground truncate uppercase">{p.prodNom}</div>
                <div className="text-[11px] text-muted-foreground">
                  {p.sku ? `${p.sku} · ` : ""}Missing {p.veces} time{p.veces === 1 ? "" : "s"} · Qty {p.qty}
                </div>
              </div>
              <div className="text-sm font-bold text-destructive shrink-0">{fmt(p.monto)}</div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
};

// Quotation: precio-only, NO reserva inventario (a diferencia de New Order) —
// mismo picker de producto que "New Invoice", pero guarda en `cotizaciones`.
const CotizacionModal = ({ onClose }: { onClose: () => void }) => {
  const { clientes, productos, listasPrecios, almacenes, addCotizacion } = useData();
  const router = useRouter();
  const [clienteSel, setClienteSel] = useState("");
  const [fecha, setFecha] = useState(today());
  const [validoHasta, setValidoHasta] = useState("");
  const [lineas, setLineas] = useState<{ prodId: string; qty: number }[]>([{ prodId: "", qty: 1 }]);
  const [invSearches, setInvSearches] = useState<string[]>([""]);
  const [invFocus, setInvFocus] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const listaCliente = useMemo(() => {
    const c = clientes.find((x) => x.nom === clienteSel);
    if (!c?.lista_precio_id) return null;
    return listasPrecios.find((lp) => lp.id === c.lista_precio_id) || null;
  }, [clienteSel, clientes, listasPrecios]);
  const precioCliente = (p: Producto) => listaCliente?.precios?.[p.id] ?? Number(p.precio);

  const getInvSugeridos = (search: string) => {
    if (!search.trim()) return productos.slice(0, 30);
    return flexibleSearch(productos, search, (p) => [p.nom, p.sku, p.barcode].filter(Boolean).join(" "), (p) => p.nom).slice(0, 30);
  };

  const total = lineas.reduce((acc, l) => {
    const p = productos.find((x) => x.id === l.prodId);
    return acc + (p ? precioCliente(p) * Number(l.qty || 1) : 0);
  }, 0);

  const handleSave = async () => {
    if (saving) return;
    if (!clienteSel) { alert("Select a client"); return; }
    const items = lineas.filter((l) => l.prodId);
    if (items.length === 0) { alert("Add at least one product"); return; }
    const lineasDetalle: LineaCotizacion[] = items.map((l) => {
      const p = productos.find((x) => x.id === l.prodId)!;
      return {
        prodId: p.id,
        prodNom: p.nom,
        sku: p.sku || "",
        barcode: p.barcode || "",
        qty: Number(l.qty),
        precio: precioCliente(p),
        precioCatalogo: Number(p.precio),
        almacen: p.almacen || almacenPrincipal(almacenes),
      };
    });
    setSaving(true);
    try {
      const cot = await addCotizacion({
        cli: clienteSel,
        fecha,
        estado: "Pending",
        lineas: lineasDetalle,
        total: +total.toFixed(2),
        valido_hasta: validoHasta || null,
        mensaje: null,
      });
      onClose();
      router.push(`/cotizaciones/${cot.id}`);
    } catch (err) {
      alert(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="New Quotation" onClose={onClose}>
      <p className="text-xs text-muted-foreground mb-3">
        A price quote for a client — unlike a New Order, this does not reserve any inventory.
      </p>
      <Field label="Client">
        <select
          value={clienteSel}
          onChange={(e) => setClienteSel(e.target.value)}
          className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">Select...</option>
          {clientes.map((c) => (
            <option key={c.id} value={c.nom}>{c.nom}</option>
          ))}
        </select>
      </Field>
      <Row2>
        <Field label="Date">
          <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
        </Field>
        <Field label="Valid until (optional)">
          <input type="date" value={validoHasta} onChange={(e) => setValidoHasta(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
        </Field>
      </Row2>
      <div className="text-sm font-semibold text-muted-foreground mb-2">Products</div>
      {lineas.map((l, i) => {
        const selectedProd = productos.find((p) => p.id === l.prodId);
        const srch = invSearches[i] ?? "";
        const sugeridos = getInvSugeridos(srch);
        const isFocused = invFocus === i;
        return (
          <div key={i} className="mb-2 bg-muted rounded-lg p-2">
            <div className="flex gap-1.5 items-center">
              <div className="flex-[2] relative">
                {selectedProd ? (
                  <div className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-primary bg-card text-card-foreground text-sm">
                    <span className="flex-1 truncate">
                      {selectedProd.sku ? `${selectedProd.sku} — ` : ""}{selectedProd.nom}
                    </span>
                    <button
                      onClick={() => {
                        setLineas((ls) => ls.map((x, j) => j === i ? { ...x, prodId: "" } : x));
                        setInvSearches((ss) => ss.map((s, j) => j === i ? "" : s));
                      }}
                      className="text-muted-foreground text-xs ml-1"
                    >
                      X
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="relative">
                      <input
                        type="text"
                        placeholder="Search product..."
                        value={srch}
                        onChange={(e) => setInvSearches((ss) => ss.map((s, j) => j === i ? e.target.value : s))}
                        onFocus={() => setInvFocus(i)}
                        onBlur={() => setTimeout(() => setInvFocus(null), 200)}
                        className="w-full px-2.5 py-2 pr-7 rounded-lg border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
                      />
                      {srch && <button onMouseDown={(e) => { e.preventDefault(); setInvSearches((ss) => ss.map((s, j) => j === i ? "" : s)); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-lg leading-none">×</button>}
                    </div>
                    {isFocused && sugeridos.length > 0 && (
                      <div className="absolute left-0 right-0 top-full mt-1 bg-card border border-border rounded-lg shadow-lg z-50 max-h-48 overflow-y-auto">
                        {sugeridos.map((p) => (
                          <button
                            key={p.id}
                            onMouseDown={() => {
                              setLineas((ls) => ls.map((x, j) => j === i ? { ...x, prodId: p.id } : x));
                              setInvSearches((ss) => ss.map((s, j) => j === i ? "" : s));
                              setInvFocus(null);
                            }}
                            className="w-full text-left px-3 py-2 text-sm hover:bg-muted border-b border-border last:border-0 text-card-foreground"
                          >
                            <span className="font-medium uppercase">{p.sku ? `${p.sku} — ` : ""}{p.nom}</span>
                            <span className={listaCliente?.precios?.[p.id] !== undefined ? "text-[#b09060] font-semibold ml-1" : "text-muted-foreground ml-1"}>{fmt(precioCliente(p))}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={l.qty}
                onChange={(e) =>
                  setLineas((ls) => ls.map((x, j) => j === i ? { ...x, qty: Math.max(1, Number(e.target.value)) } : x))
                }
                autoComplete="off"
                className="w-14 px-1.5 py-2 rounded-lg border border-input bg-card text-card-foreground text-sm text-center outline-none"
              />
              <button
                onClick={() => {
                  setLineas((ls) => ls.filter((_, j) => j !== i));
                  setInvSearches((ss) => ss.filter((_, j) => j !== i));
                }}
                className="bg-transparent border-none text-lg cursor-pointer text-muted-foreground"
              >
                X
              </button>
            </div>
          </div>
        );
      })}
      <button
        onClick={() => { setLineas((l) => [...l, { prodId: "", qty: 1 }]); setInvSearches((ss) => [...ss, ""]); }}
        className="w-full px-4 py-2.5 rounded-xl bg-card border border-border text-card-foreground font-medium text-sm mb-3"
      >
        + Add product
      </button>
      <div className="border-t border-border pt-2.5 text-right mb-3">
        <strong className="text-lg text-card-foreground">Total: {fmt(total)}</strong>
      </div>
      <div className="flex gap-2.5">
        <button onClick={onClose} className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}>
          Cancel
        </button>
        <button onClick={handleSave} disabled={saving} className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
          {saving ? "Saving..." : "Save Quotation"}
        </button>
      </div>
    </Modal>
  );
};

// ------------------------------
// Ordenes
// ------------------------------
// Al terminar un pick con productos que no salieron completos (2026-12-22):
// ofrece crear un back order con lo que falto. Es una orden NUEVA para el
// mismo cliente, retenida en Back Orders y sin dia de entrega (fecha = hoy
// como relleno, igual que New Order con "Back order — no date yet"); el dia
// real se elige al soltarla con Release.
interface FaltaPick {
  linea: LineaOrden;
  falta: number;
}

const BackOrderPromptModal = ({
  orden,
  cliNombre,
  items,
  onClose,
}: {
  orden: Orden;
  cliNombre: string;
  items: FaltaPick[];
  onClose: () => void;
}) => {
  const { addBackOrder, ordenes } = useData();
  const abierto = ordenes.filter((o) => o.cli === orden.cli && esBackOrder(o)).sort((a, b) => a.num - b.num)[0];
  const [sel, setSel] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((it) => [it.linea.prodId, true])));
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(items.map((it) => [it.linea.prodId, it.falta])));
  const [saving, setSaving] = useState(false);
  const elegidos = items.filter((it) => sel[it.linea.prodId] && (qty[it.linea.prodId] || 0) > 0);

  const crear = async () => {
    if (!elegidos.length || saving) return;
    setSaving(true);
    try {
      const lineas: LineaOrden[] = elegidos.map(({ linea }) => {
        const q = qty[linea.prodId];
        return { ...linea, qty: q, qtyEnviada: q, picked: false };
      });
      const total = lineas.reduce((a, l) => a + l.qty * (l.precioFinal ?? l.precio), 0);
      await addBackOrder({
        cli: orden.cli,
        fecha: today(),
        estado: "Pending",
        total: +total.toFixed(2),
        lineas,
        back_order: lineas.map((l) => ({ prodId: l.prodId, prodNom: l.prodNom, sku: l.sku, qty: l.qty })),
      });
      onClose();
    } catch (err) {
      alert("Could not create the back order: " + (err instanceof Error ? err.message : String(err)));
      setSaving(false);
    }
  };

  return (
    <Modal title={`${items.length} item${items.length === 1 ? "" : "s"} couldn't ship`} onClose={onClose}>
      <p className="text-xs text-muted-foreground -mt-2 mb-3">
        {abierto
          ? `${cliNombre} already has back order #${abierto.num}: these items are added to it, without repeating products.`
          : `Create a back order for ${cliNombre}? It waits in Back Orders until the stock arrives.`} Order #{orden.num} is already invoiced with what shipped.
      </p>
      <div className="border border-border rounded-3xl overflow-hidden mb-3">
        {items.map(({ linea, falta }) => {
          const on = !!sel[linea.prodId];
          const q = qty[linea.prodId] || 0;
          const enviado = linea.qty - falta;
          return (
            <div key={linea.prodId} className="flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0">
              <button
                onClick={() => setSel((p) => ({ ...p, [linea.prodId]: !on }))}
                aria-label={on ? "Leave out" : "Include"}
                className={`w-6 h-6 shrink-0 rounded-md border-2 flex items-center justify-center text-[12px] font-extrabold ${
                  on ? "bg-primary border-primary text-primary-foreground" : "border-muted-foreground/40 text-transparent"
                }`}
              >
                ✓
              </button>
              <div className={`flex-1 min-w-0 ${on ? "" : "opacity-50"}`}>
                <div className="text-xs font-bold text-card-foreground uppercase break-words leading-tight">{linea.prodNom}</div>
                <div className="text-[10.5px] text-muted-foreground">{enviado > 0 ? `Shipped ${enviado} of ${linea.qty}` : `Missing ${falta} of ${linea.qty}`}</div>
              </div>
              <div className={`flex items-center border border-border rounded-lg overflow-hidden shrink-0 ${on ? "" : "opacity-40 pointer-events-none"}`}>
                <button onClick={() => setQty((p) => ({ ...p, [linea.prodId]: Math.max(1, q - 1) }))} className="w-8 h-8 text-primary font-bold">
                  −
                </button>
                <span className="w-9 text-center text-sm font-bold tabular-nums border-x border-border leading-8">{q}</span>
                <button onClick={() => setQty((p) => ({ ...p, [linea.prodId]: q + 1 }))} className="w-8 h-8 text-primary font-bold">
                  +
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <button onClick={crear} disabled={!elegidos.length || saving} className={`w-full px-4 py-2.5 rounded-full font-bold text-sm mb-2 ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
        {saving ? "..." : `${abierto ? `Add to #${abierto.num}` : "Create back order"} · ${elegidos.length} item${elegidos.length === 1 ? "" : "s"}`}
      </button>
      <button onClick={onClose} className={`w-full px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN}`}>
        No thanks
      </button>
    </Modal>
  );
};

const Ordenes = () => {
  const {
    ordenes,
    clientes,
    productos,
    proximasFechasEntrega,
    addOrden,
    updateOrden,
    deleteOrden,
    addFactura,
    addRemito,
    ajustarInventario,
    readOnly,
    listasPrecios,
    addFaltantesBulk,
    almacenes,
    cotizaciones,
    deleteCotizacion,
  } = useData();
  const router = useRouter();
  // Prefetch del codigo de la pagina de estimate para que el primer tap abra rapido.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ordenes[0]) router.prefetch(`/ordenes/${ordenes[0].id}/estimado`);
  }, [ordenes.length > 0]);
  const [showClientPicker, setShowClientPicker] = useState(false);
  const [showFaltantes, setShowFaltantes] = useState(false);
  const [vistaOrdenes, setVistaOrdenes] = useState<"ordenes" | "backorders" | "cotizaciones">("ordenes");
  // Modal "que estamos esperando": marcar una orden como back order o cambiar
  // los productos que espera.
  const [boOrden, setBoOrden] = useState<Orden | null>(null);
  const [boItems, setBoItems] = useState<BackOrderItem[]>([]);
  const [boSaving, setBoSaving] = useState(false);
  // Foto a pantalla completa del producto esperado (tap en la miniatura).
  const [boFoto, setBoFoto] = useState<{ foto: string; nom: string } | null>(null);
  const [showNuevaCotizacion, setShowNuevaCotizacion] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [picking, setPicking] = useState<Orden | null>(null);
  // Back order a ofrecer despues de completar un pick con faltantes
  const [boPrompt, setBoPrompt] = useState<{ orden: Orden; cliNombre: string; items: FaltaPick[] } | null>(null);
  const [completing, setCompleting] = useState(false);
  const [pickAlmacen, setPickAlmacen] = useState<string>("todos");
  const [pickItems, setPickItems] = useState<(LineaOrden & { picked: boolean })[]>(
    []
  );
  // Ultimo producto pickeado de la orden abierta (persistido en localStorage
  // por orden): al reabrir el pick se resalta y se hace scroll hasta el, para
  // refrescar la memoria de por donde iba el progreso.
  const [lastPickedId, setLastPickedId] = useState<string | null>(null);
  const [pickDirty, setPickDirty] = useState(false);
  const lastPickedRef = useRef<HTMLDivElement | null>(null);
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [editingOrden, setEditingOrden] = useState<Orden | null>(null);
  const [editCli, setEditCli] = useState("");
  const [editCliSearch, setEditCliSearch] = useState("");
  const [editCliOpen, setEditCliOpen] = useState(false);
  const [editQtys, setEditQtys] = useState<Record<string, number>>({});
  const [editPrecios, setEditPrecios] = useState<Record<string, number>>({});
  const [editandoDescuentoId, setEditandoDescuentoId] = useState<string | null>(null);
  const [editProductOrder, setEditProductOrder] = useState<string[]>([]);
  const [editSearch, setEditSearch] = useState("");
  const [editAlmacen, setEditAlmacen] = useState<string>("all");
  const [editForm, setEditForm] = useState({ fecha: today(), estado: "Pending" });

  const clienteFor = (cli: string) =>
    clientes.find((c) => c.id === cli) || clientes.find((c) => c.nom === cli);

  const startPick = (ord: Orden) => {
    if (!ord.lineas?.length) {
      alert("This order has no detailed products.");
      return;
    }
    setPicking(ord);
    setPickAlmacen("todos");
    setPickDirty(false);
    try {
      setLastPickedId(localStorage.getItem(`ph_lastpick_${ord.id}`));
    } catch {
      setLastPickedId(null);
    }
    setPickItems(
      [...ord.lineas]
        .sort((a, b) => (a.sku || "").localeCompare(b.sku || "", "en", { numeric: true }) || a.prodNom.localeCompare(b.prodNom, "en"))
        .map((l) => ({ ...l, qtyEnviada: l.qtyEnviada ?? l.qty, picked: l.picked ?? false }))
    );
  };

  const togglePicked = (idx: number) => {
    setPickItems((prev) => {
      const item = prev[idx];
      if (item && !item.picked && picking) {
        try { localStorage.setItem(`ph_lastpick_${picking.id}`, item.prodId); } catch { /* ignore */ }
      }
      return prev.map((it, i) => (i === idx ? { ...it, picked: !it.picked } : it));
    });
    setPickDirty(true);
  };

  const setQtyEnviada = (idx: number, qty: number) => {
    setPickItems((prev) =>
      prev.map((it, i) =>
        i === idx ? { ...it, qtyEnviada: Math.max(0, Math.min(qty, it.qty)) } : it
      )
    );
    setPickDirty(true);
  };

  // Al cerrar el pick sin completar, guardar el progreso automaticamente para
  // no perder lo ya cotejado. Si hay algo pickeado, la orden pasa a In Progress.
  const cerrarPick = async () => {
    if (!picking) return;
    if (pickDirty && picking.estado !== "Completed") {
      const nuevoEstado =
        pickItems.some((i) => i.picked) && picking.estado === "Pending" ? "In Progress" : picking.estado;
      try {
        await updateOrden(picking.id, { ...picking, lineas: pickItems, estado: nuevoEstado });
      } catch (err) {
        console.error("[v0] No se pudo guardar el progreso del pick:", err);
      }
    }
    setPicking(null);
  };

  // Al reabrir el pick, llevar la vista hasta el ultimo producto pickeado.
  useEffect(() => {
    if (!picking) return;
    const t = setTimeout(() => lastPickedRef.current?.scrollIntoView({ block: "center" }), 150);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking?.id]);

  const completePick = async () => {
    if (!picking || completing) return;
    setCompleting(true);
    // Hasta donde llego: 1 = orden completada, 2 = stock descontado, 3 = facturada.
    let paso = 0;
    try {
      const lineasFinal = pickItems.map(({ picked, ...rest }) => rest);
      // Al pasar a Completed, updateOrden libera las reservas de la orden;
      // aqui solo falta descontar del stock lo que realmente salio del almacen.
      await updateOrden(picking.id, { ...picking, lineas: lineasFinal, estado: "Completed" });
      paso = 1;
      await ajustarInventario(
        pickItems.map((it) => ({ prodId: it.prodId, deltaStock: -(it.qtyEnviada ?? it.qty) }))
      );
      paso = 2;

      // Genera la factura solo con lo que realmente se envio (cantidad enviada > 0)
      const facturaLineas: LineaFactura[] = pickItems
        .filter((it) => (it.qtyEnviada ?? it.qty) > 0)
        .map((it) => ({
          prodId: it.prodId,
          prodNom: it.prodNom,
          sku: it.sku,
          barcode: it.barcode,
          qty: it.qtyEnviada ?? it.qty,
          precio: it.precioFinal ?? it.precio,
          precioOriginal: it.precio,
          // Precio de catalogo puro (sin lista de precios): permite que la
          // factura ofrezca mostrar el descuento de lista como opcional.
          // Ordenes viejas sin el campo caen al precio actual del producto.
          precioCatalogo: it.precioCatalogo ?? productos.find((p) => p.id === it.prodId)?.precio,
          almacen: it.almacen || almacenPrincipal(almacenes),
        }));
      const facturaTotal = facturaLineas.reduce((acc, l) => acc + l.qty * l.precio, 0);
      const cInfo = clienteFor(picking.cli);
      await addFactura({
        cli: cInfo?.nom || picking.cli,
        fecha: today(),
        estado: "Pending",
        total: +facturaTotal.toFixed(2),
        lineas: facturaLineas,
        orden_id: picking.id,
      });
      paso = 3;

      // Venta perdida: una fila por cada linea que quedo en 0 (missing, sin
      // stock para enviarla) -- para el reporte mensual de "cuanto he perdido".
      // Desde 2026-12-22 tambien cuentan las entregas parciales (pidieron 6,
      // salieron 2 → faltaron 4): qty es lo que FALTO, no lo pedido.
      const faltas: FaltaPick[] = pickItems
        .map(({ picked: _p, ...it }) => ({ linea: it as LineaOrden, falta: it.qty - (it.qtyEnviada ?? it.qty) }))
        .filter((x) => x.falta > 0);
      const faltantesLineas = faltas
        .map(({ linea: it, falta }) => {
          const precio = it.precioFinal ?? it.precio;
          return {
            fecha: today(),
            orden_id: picking.id,
            orden_num: picking.num,
            cli: cInfo?.nom || picking.cli,
            prod_id: it.prodId,
            prod_nom: it.prodNom,
            sku: it.sku,
            almacen: it.almacen || almacenPrincipal(almacenes),
            qty: falta,
            precio,
            monto: +(falta * precio).toFixed(2),
          };
        });
      if (faltantesLineas.length) await addFaltantesBulk(faltantesLineas);

      // Genera un remito por cada almacen SIN stock en vivo presente en el pick
      // (constancia de retiro) — antes hardcodeado solo para "castillo"; ahora
      // cualquier almacen con lleva_stock=false genera el suyo.
      const almacenesSinStockEnPick = Array.from(
        new Set(
          pickItems
            .filter((it) => (it.qtyEnviada ?? it.qty) > 0 && !almacenInfo(almacenes, it.almacen || almacenPrincipal(almacenes)).lleva_stock)
            .map((it) => it.almacen || almacenPrincipal(almacenes))
        )
      );
      for (const almId of almacenesSinStockEnPick) {
        const lineasAlm = pickItems.filter((it) => (it.almacen || almacenPrincipal(almacenes)) === almId && (it.qtyEnviada ?? it.qty) > 0);
        const remitoLineas = lineasAlm.map((it) => ({
          prodId: it.prodId,
          prodNom: it.prodNom,
          barcode: it.barcode,
          sku: it.sku,
          precio: it.precioFinal ?? it.precio,
          precioFinal: it.precioFinal,
          qty: it.qtyEnviada ?? it.qty,
          qtyEnviada: it.qtyEnviada ?? it.qty,
          picked: true,
          almacen: almId,
        }));
        const remitoTotal = remitoLineas.reduce((acc, l) => acc + l.qty * l.precio, 0);
        await addRemito({
          orden_id: picking.id,
          orden_num: picking.num,
          cli: cInfo?.nom || picking.cli,
          fecha: today(),
          lineas: remitoLineas,
          enviado: false,
          total: +remitoTotal.toFixed(2),
        });
      }

      try { localStorage.removeItem(`ph_lastpick_${picking.id}`); } catch { /* ignore */ }
      if (faltas.length) setBoPrompt({ orden: picking, cliNombre: cInfo?.nom || picking.cli, items: faltas });
      setPicking(null);
    } catch (err) {
      if (paso === 3) {
        // La factura ya existe: reintentar la duplicaria.
        alert(`The invoice was created, but a follow-up step failed: ${err instanceof Error ? err.message : String(err)}. Do not complete this order again.`);
        setPicking(null);
        return;
      }
      // Sin factura: deshacer, para que reintentar no descuente el stock dos veces.
      try {
        if (paso >= 2) {
          await ajustarInventario(pickItems.map((it) => ({ prodId: it.prodId, deltaStock: it.qtyEnviada ?? it.qty })));
        }
        if (paso >= 1) await updateOrden(picking.id, { ...picking, lineas: pickItems, estado: "In Progress" });
      } catch (undoErr) {
        console.error("[v0] No se pudo deshacer el pick incompleto:", undoErr);
        alert("Connection lost while completing the order. Check the order and its stock before trying again.");
        setPicking(null);
        return;
      }
      alert(
        `Could not complete the order: ${err instanceof Error ? err.message : String(err)}. Please try again.`
      );
    } finally {
      setCompleting(false);
    }
  };

  // Cuanto de cada almacen ya esta totalmente cotejado, para habilitar "Sacada parcialmente"
  const pickAlmacenCompleto = (almacen: string) => {
    const items = pickItems.filter((i) => (i.almacen || almacenPrincipal(almacenes)) === almacen);
    return items.length > 0 && items.every((i) => i.picked);
  };

  const puedeGuardarParcial = almacenes.some((a) => pickAlmacenCompleto(a.id));

  const guardarParcial = async () => {
    if (!picking || !puedeGuardarParcial) return;
    try {
      await updateOrden(picking.id, { ...picking, lineas: pickItems, estado: "In Progress" });
      setPicking(null);
    } catch (err) {
      alert(`Could not save progress: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteOrden = async (ord: Orden) => {
    if (
      confirm(
        `Delete order #${ord.num}? This action cannot be undone and the order cannot be recovered.`
      )
    ) {
      try {
        await deleteOrden(ord.id);
      } catch (err) {
        alert("Error deleting order: " + (err instanceof Error ? err.message : String(err)));
      }
    }
  };

  const startEdit = (ord: Orden) => {
    setMenuOpenId(null);
    setEditingOrden(ord);
    setEditCli(ord.cli);
    setEditCliSearch(clienteFor(ord.cli)?.nom || ord.cli);
    setEditCliOpen(false);
    setEditForm({ fecha: ord.fecha, estado: ord.estado });
    setEditSearch("");
    // Arrancar en el almacen de la orden: si el toggle queda en un almacen
    // que no es el de las lineas, la busqueda "no encuentra" los productos.
    const almacenesOrden = new Set((ord.lineas || []).map((l) => l.almacen || almacenPrincipal(almacenes)));
    setEditAlmacen(almacenesOrden.size === 1 ? [...almacenesOrden][0] : almacenesOrden.size > 1 ? "all" : almacenPrincipal(almacenes));
    setEditandoDescuentoId(null);
    const initialQtys: Record<string, number> = {};
    const initialPrecios: Record<string, number> = {};
    (ord.lineas || []).forEach((l) => {
      initialQtys[l.prodId] = l.qty;
      initialPrecios[l.prodId] = l.precioFinal ?? l.precio;
    });
    setEditQtys(initialQtys);
    setEditPrecios(initialPrecios);
    // Productos ya en la orden primero, luego el resto ordenado por codigo (SKU)
    const sorted = [...productos].sort((a, b) => {
      const aTiene = initialQtys[a.id] > 0 ? 0 : 1;
      const bTiene = initialQtys[b.id] > 0 ? 0 : 1;
      if (aTiene !== bTiene) return aTiene - bTiene;
      return (
        (a.sku || "").localeCompare(b.sku || "", "en", { numeric: true }) ||
        a.nom.localeCompare(b.nom, "en")
      );
    });
    setEditProductOrder(sorted.map((p) => p.id));
  };

  const setEditQty = (prodId: string, qty: number) => {
    setEditQtys((prev) => {
      const next = { ...prev };
      if (!qty || qty <= 0) {
        delete next[prodId];
      } else {
        next[prodId] = qty;
      }
      return next;
    });
  };

  const setEditPrecio = (prodId: string, precio: number) => {
    setEditPrecios((prev) => ({ ...prev, [prodId]: Math.max(0, precio) }));
  };

  const quitarEditPrecio = (prodId: string) => {
    setEditPrecios((prev) => {
      const next = { ...prev };
      delete next[prodId];
      return next;
    });
  };

  // Lista de precios del cliente de la orden en edicion: pisa el precio base
  // de los productos que se agreguen; el ajuste manual (editPrecios) va encima.
  const editListaPrecios = useMemo(() => {
    const c = clienteFor(editCli);
    if (!c?.lista_precio_id) return {} as Record<string, number>;
    return listasPrecios.find((lp) => lp.id === c.lista_precio_id)?.precios || {};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editCli, clientes, listasPrecios]);
  const editPrecioBase = (p: Producto) => editListaPrecios[p.id] ?? Number(p.precio);

  const editProductosOrdenados = editProductOrder
    .map((id) => productos.find((p) => p.id === id))
    .filter((p): p is Producto => !!p);

  const editProductosFiltrados = (() => {
    const porAlmacen = editAlmacen === "all" ? editProductosOrdenados : editProductosOrdenados.filter((p) => (p.almacen || almacenPrincipal(almacenes)) === editAlmacen);
    if (!editSearch.trim()) return porAlmacen;
    return flexibleSearch(
      porAlmacen,
      editSearch,
      (p) => [p.nom, p.sku, p.barcode, ...(p.etiquetas || [])].filter(Boolean).join(" "),
      (p) => p.nom
    );
  })();

  const {
    visible: editProductosVisibles,
    hasMore: editHasMore,
    remaining: editRemaining,
    loadMore: editLoadMore,
  } = usePagedList(editProductosFiltrados, [editSearch, editAlmacen]);

  const editTotalUnidades = Object.values(editQtys).reduce((a, b) => a + b, 0);
  const editTotal = editProductosOrdenados.reduce(
    (acc, p) => acc + (editQtys[p.id] || 0) * (editPrecios[p.id] ?? editPrecioBase(p)),
    0
  );

  const handleSaveEdit = async () => {
    if (!editingOrden) return;
    const items = Object.entries(editQtys).filter(([, qty]) => qty > 0);
    if (items.length === 0) {
      alert("Add at least one product");
      return;
    }
    const lineasDetalle = items.map(([prodId, qty]) => {
      const p = productos.find((x) => x.id === prodId);
      if (!p) {
        console.error("[v0] Producto no encontrado:", prodId);
        return null;
      }
      const precioFinal = editPrecios[prodId] ?? editPrecioBase(p);
      // Preserve pick progress for products that were already in the order
      const lineaExistente = (editingOrden.lineas || []).find((l) => l.prodId === prodId);
      return {
        prodId: p.id,
        prodNom: p.nom,
        barcode: p.barcode || "",
        sku: p.sku || "",
        precio: editPrecioBase(p),
        precioFinal,
        precioCatalogo: Number(p.precio),
        qty,
        qtyEnviada: lineaExistente ? Math.min(lineaExistente.qtyEnviada ?? lineaExistente.qty, qty) : qty,
        picked: lineaExistente?.picked ?? false,
        almacen: p.almacen || almacenPrincipal(almacenes),
      };
    }).filter((l): l is NonNullable<typeof l> => l !== null);
    
    if (lineasDetalle.length === 0) {
      alert("Could not find products to save");
      return;
    }

    try {
      await updateOrden(editingOrden.id, {
        ...editingOrden,
        cli: editCli,
        fecha: editForm.fecha,
        estado: editForm.estado,
        total: +editTotal.toFixed(2),
        lineas: lineasDetalle,
      });
      setEditingOrden(null);
    } catch (error) {
      console.error("[v0] Error guardando orden:", error);
      alert("Error saving order: " + (error instanceof Error ? error.message : String(error)));
    }
  };

  // Las retenidas viven en su propio tab: mezcladas con las demas no se
  // distinguia cual estaba en back order ni por que.
  const backOrders = ordenes.filter(esBackOrder).sort((a, b) => b.num - a.num);
  const prodPorIdBO = useMemo(() => new Map(productos.map((p) => [p.id, p])), [productos]);

  const abrirBackOrder = (o: Orden) => {
    setMenuOpenId(null);
    setBoItems(o.back_order || []);
    setBoOrden(o);
  };

  // Una orden que espera varios productos sale en varios grupos: al borrarla
  // desaparece de todos, por eso el aviso los nombra.
  const borrarBackOrder = async (o: Orden) => {
    const espera = (o.back_order || []).map((b) => `• ${b.prodNom.toUpperCase()} × ${b.qty}`).join("\n");
    if (!confirm(`Delete back order #${o.num} for ${clienteFor(o.cli)?.nom || o.cli}?\n\n${espera}\n\nThis cannot be undone.`)) return;
    try {
      await deleteOrden(o.id);
    } catch (err) {
      alert("Error deleting back order: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const guardarBackOrder = async () => {
    if (!boOrden || boSaving) return;
    if (boItems.length === 0) {
      alert("Choose the product this back order is waiting for");
      return;
    }
    setBoSaving(true);
    try {
      await updateOrden(boOrden.id, { ...boOrden, back_order: boItems });
      setBoOrden(null);
    } catch (err) {
      alert(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBoSaving(false);
    }
  };

  // Soltar la orden: llego la mercancia, se elige el dia de entrega (un back
  // order no tiene uno real) y vuelve al tab Orders lista para el pick.
  const [liberando, setLiberando] = useState<Orden | null>(null);
  const [liberarFecha, setLiberarFecha] = useState("");
  const [liberarSaving, setLiberarSaving] = useState(false);

  const abrirLiberar = (o: Orden) => {
    setLiberarFecha(proximasFechasEntrega[0] || "");
    setLiberando(o);
  };

  const confirmarLiberar = async () => {
    if (!liberando || !liberarFecha || liberarSaving) return;
    setLiberarSaving(true);
    try {
      await updateOrden(liberando.id, { ...liberando, back_order: null, fecha: liberarFecha });
      setLiberando(null);
    } catch (err) {
      alert(`Could not release: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLiberarSaving(false);
    }
  };

  const ordenesOrdenadas = ordenes.filter((o) => !esBackOrder(o)).sort((a, b) => {
    const aDone = a.estado === "Completed" ? 1 : 0;
    const bDone = b.estado === "Completed" ? 1 : 0;
    return aDone - bDone;
  });

  const draftOrdenes = useMemo(() => {
    if (typeof window === "undefined") return [];
    const drafts: { clienteId: string; clienteNom: string; fecha: string; total: number; itemCount: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("ph_draft_orden_")) continue;
      const clienteId = key.replace("ph_draft_orden_", "");
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const draft = JSON.parse(raw) as { cantidades: Record<string, number>; descuentos: Record<string, number>; fecha: string };
        if (!draft.cantidades || Object.keys(draft.cantidades).length === 0) continue;
        const c = clientes.find((cl) => cl.id === clienteId);
        const itemCount = Object.values(draft.cantidades).reduce((s, q) => s + q, 0);
        drafts.push({ clienteId, clienteNom: c?.nom ?? "Unknown client", fecha: draft.fecha, total: 0, itemCount });
      } catch { /* skip malformed */ }
    }
    return drafts;
  }, [clientes]);

  const {
    visible: ordenesVisibles,
    hasMore: ordenesHasMore,
    remaining: ordenesRemaining,
    loadMore: ordenesLoadMore,
  } = usePagedList(ordenesOrdenadas, []);

  const cotizacionesOrdenadas = [...cotizaciones].sort((a, b) => b.num - a.num);
  const {
    visible: cotizacionesVisibles,
    hasMore: cotizacionesHasMore,
    remaining: cotizacionesRemaining,
    loadMore: cotizacionesLoadMore,
  } = usePagedList(cotizacionesOrdenadas, [vistaOrdenes]);

  const handleDeleteCotizacion = (c: Cotizacion) => {
    if (!confirm(`Delete Quotation #${c.num}?`)) return;
    deleteCotizacion(c.id).catch((err) => alert(`Could not delete: ${err instanceof Error ? err.message : String(err)}`));
  };

  return (
    <div>
      <div className="inline-flex bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5 mb-3">
        <button onClick={() => setVistaOrdenes("ordenes")} className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${vistaOrdenes === "ordenes" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          Orders
        </button>
        <button onClick={() => setVistaOrdenes("backorders")} className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${vistaOrdenes === "backorders" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          Back Orders{backOrders.length ? ` (${backOrders.length})` : ""}
        </button>
        <button onClick={() => setVistaOrdenes("cotizaciones")} className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${vistaOrdenes === "cotizaciones" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
          Quotations
        </button>
      </div>
      {vistaOrdenes === "cotizaciones" ? (
        <>
          {!readOnly && <AddPillButton className={ADD_PILL_POS} aria-label="New quotation" onClick={() => setShowNuevaCotizacion(true)} />}
          {showNuevaCotizacion && <CotizacionModal onClose={() => setShowNuevaCotizacion(false)} />}
          <div className="bg-card rounded-3xl p-3.5 border border-border">
            {cotizacionesOrdenadas.length ? (
              cotizacionesVisibles.map((c) => {
                const cInfo = clienteFor(c.cli);
                return (
                  <div key={c.id} onClick={() => router.push(`/cotizaciones/${c.id}`)} className="cursor-pointer">
                    <Li
                      left={
                        <>
                          <div className="text-sm font-semibold truncate uppercase text-card-foreground">{cInfo ? cInfo.nom : c.cli}</div>
                          <div className="text-xs text-muted-foreground">Quotation #{c.num} · {fdate(c.fecha)}</div>
                        </>
                      }
                      right={
                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right">
                            <div className="text-sm font-bold text-card-foreground">{fmt(c.total)}</div>
                            <Badge e={c.estado} />
                          </div>
                          {!readOnly && (
                            <button
                              onClick={(e) => { e.stopPropagation(); handleDeleteCotizacion(c); }}
                              aria-label="Delete"
                              className="w-7 h-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-red-50 text-sm"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      }
                    />
                  </div>
                );
              })
            ) : (
              <Empty text="No quotations yet. Tap + to create one." />
            )}
          </div>
          <LoadMoreButton hasMore={cotizacionesHasMore} remaining={cotizacionesRemaining} onClick={cotizacionesLoadMore} />
        </>
      ) : (
      <>
      {!readOnly && <AddPillButton className={ADD_PILL_POS} aria-label="New order" onClick={() => { setShowClientPicker(true); setPickerSearch(""); }} />}
      {boOrden && (
        <Modal title={`Back order — Order #${boOrden.num}`} onClose={() => setBoOrden(null)}>
          <p className="text-xs text-muted-foreground mb-3">
            Choose the product this order is waiting for. It moves to the Back Orders tab until you release it.
          </p>
          <BackOrderPicker
            productos={productos}
            almacenes={almacenes}
            lineas={(boOrden.lineas || []).map((l) => ({ prodId: l.prodId, qty: l.qty }))}
            value={boItems}
            onChange={setBoItems}
          />
          <div className="mt-4 flex gap-2">
            <button onClick={() => setBoOrden(null)} className="flex-1 px-4 py-3 rounded-xl bg-secondary text-secondary-foreground font-bold">
              Cancel
            </button>
            <button
              onClick={guardarBackOrder}
              disabled={boSaving || boItems.length === 0}
              className="flex-1 px-4 py-3 rounded-xl bg-primary text-primary-foreground font-bold disabled:opacity-50"
            >
              {boSaving ? "Saving..." : "Save"}
            </button>
          </div>
        </Modal>
      )}
      {liberando && (() => {
        const enOrden = new Set((liberando.lineas || []).map((l) => l.prodId));
        const fuera = (liberando.back_order || []).filter((b) => !enOrden.has(b.prodId));
        return (
          <Modal title={`Release Order #${liberando.num}`} onClose={() => setLiberando(null)}>
            <p className="text-sm text-muted-foreground mb-3">
              The merchandise arrived? Choose the delivery day. The order goes back to Orders, ready to pick.
            </p>
            <Field label="Delivery date">
              {proximasFechasEntrega.length ? (
                <select
                  value={liberarFecha}
                  onChange={(e) => setLiberarFecha(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
                >
                  {proximasFechasEntrega.map((f) => (
                    <option key={f} value={f}>
                      {fdate(f)}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-xs text-muted-foreground">No delivery days marked — add one from the Calendar first.</p>
              )}
            </Field>
            {fuera.length > 0 && (
              <div className="mt-3 rounded-xl bg-[#fdf0dc] text-[#8a6420] text-xs px-3 py-2.5">
                <span className="font-bold">Not in the order yet:</span>{" "}
                <span className="uppercase">{fuera.map((b) => `${b.prodNom} × ${b.qty}`).join(", ")}</span>. Add it with Edit after releasing.
              </div>
            )}
            <div className="mt-4 flex gap-2">
              <button onClick={() => setLiberando(null)} className="flex-1 px-4 py-3 rounded-xl bg-secondary text-secondary-foreground font-bold">
                Cancel
              </button>
              <button
                onClick={confirmarLiberar}
                disabled={!liberarFecha || liberarSaving}
                className="flex-1 px-4 py-3 rounded-xl bg-primary text-primary-foreground font-bold disabled:opacity-50"
              >
                {liberarSaving ? "Saving..." : "Release"}
              </button>
            </div>
          </Modal>
        );
      })()}
      {boFoto && (
        <div
          className="fixed inset-0 z-40 bg-black/95 flex flex-col"
          style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
          onClick={() => setBoFoto(null)}
        >
          <div className="flex justify-end p-4">
            <button onClick={() => setBoFoto(null)} aria-label="Close" className="w-9 h-9 rounded-full bg-white/15 text-white text-lg leading-none">
              ✕
            </button>
          </div>
          <div className="flex-1 mx-4 rounded-3xl bg-white flex items-center justify-center overflow-hidden">
            <img src={boFoto.foto} alt={boFoto.nom} className="w-full h-full object-contain p-4" />
          </div>
          <p className="px-6 pt-4 pb-6 text-center text-white text-base font-bold uppercase leading-snug break-words">{boFoto.nom}</p>
        </div>
      )}
      {vistaOrdenes === "backorders" ? (
        backOrders.length ? (
          <div className="space-y-3">
            {/* Agrupadas por el producto que esperan: cuando llega un producto
                se ven de una vez todos los clientes que lo querian. Una orden
                que espera dos productos sale en los dos grupos. */}
            {(() => {
              type FilaBO = { o: Orden; b: BackOrderItem; enOrden: number };
              const porProducto = new Map<string, FilaBO[]>();
              for (const o of backOrders) {
                const qtyLinea = new Map((o.lineas || []).map((l) => [l.prodId, l.qty]));
                for (const b of o.back_order || []) {
                  if (!porProducto.has(b.prodId)) porProducto.set(b.prodId, []);
                  porProducto.get(b.prodId)!.push({ o, b, enOrden: qtyLinea.get(b.prodId) || 0 });
                }
              }
              const grupos = Array.from(porProducto.entries()).map(([prodId, filas]) => {
                const pb = prodPorIdBO.get(prodId);
                const nom = pb?.nom || filas[0].b.prodNom;
                const sku = pb?.sku || filas[0].b.sku || "";
                // Las unidades que ya son linea de una de estas ordenes estan
                // dentro de `reservado`: cuentan como disponibles para el grupo.
                const quieren = filas.reduce((a, f) => a + (f.enOrden || f.b.qty), 0);
                const yaReservado = filas.reduce((a, f) => a + f.enOrden, 0);
                const llevaStock = !!pb && almacenInfo(almacenes, pb.almacen || almacenPrincipal(almacenes)).lleva_stock;
                const hay = pb ? Number(pb.stock || 0) - Number(pb.reservado || 0) + yaReservado : 0;
                const estado = !llevaStock
                  ? null
                  : hay >= quieren
                    ? { listo: true, label: "✓ In stock" }
                    : { listo: false, label: hay > 0 ? `Only ${hay} in stock` : "Out of stock" };
                // Primero en llegar, primero en servir.
                filas.sort((a, b) => (a.o.created_at || "").localeCompare(b.o.created_at || "") || a.o.num - b.o.num);
                return { prodId, pb, nom, sku, filas, quieren, estado };
              });
              // Lo que ya llego arriba (es lo que hay que despachar); despues
              // los productos con mas clientes esperando.
              grupos.sort(
                (a, b) =>
                  Number(!!b.estado?.listo) - Number(!!a.estado?.listo) ||
                  b.filas.length - a.filas.length ||
                  a.nom.localeCompare(b.nom),
              );
              return grupos.map((g) => (
                <div
                  key={g.prodId}
                  className={`bg-card rounded-3xl border overflow-hidden ${g.estado?.listo ? "border-[#9cc48f]" : "border-border"}`}
                >
                  {/* Encabezado del grupo: el producto esperado */}
                  <div className={`flex items-center gap-3 p-3.5 ${g.estado?.listo ? "bg-[#e4efe0]/60" : "bg-[#fdf0dc]/40"}`}>
                    <button
                      type="button"
                      onClick={() => g.pb?.foto && setBoFoto({ foto: g.pb.foto, nom: g.nom })}
                      disabled={!g.pb?.foto}
                      aria-label={`See photo of ${g.nom}`}
                      className="w-16 h-16 rounded-xl bg-white border border-border flex items-center justify-center overflow-hidden shrink-0"
                    >
                      {g.pb?.foto ? (
                        <img src={g.pb.foto} alt="" className="w-full h-full object-contain" />
                      ) : (
                        <span className="text-2xl">{g.pb?.icon || "📦"}</span>
                      )}
                    </button>
                    <div className="flex-1 min-w-0">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#8a6420]">⏳ Waiting for</div>
                      <div className="text-sm font-bold uppercase text-card-foreground leading-snug break-words">{g.nom}</div>
                      <div className="text-[11px] text-muted-foreground">
                        <span className="font-mono">{g.sku || "—"}</span> · {g.filas.length} {g.filas.length === 1 ? "client" : "clients"} · {g.quieren} units
                      </div>
                      {g.estado && (
                        <span
                          className={`inline-block mt-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${g.estado.listo ? "bg-[#e4efe0] text-[#3d6132]" : "bg-destructive/10 text-destructive"}`}
                        >
                          {g.estado.label}
                        </span>
                      )}
                    </div>
                  </div>
                  {g.estado?.listo && (
                    <div className="px-3.5 py-2 text-[11px] font-semibold text-[#3d6132] border-t border-[#9cc48f]/50">
                      ✓ It arrived — these orders can be released.
                    </div>
                  )}

                  {/* Las ordenes que lo esperan */}
                  <div className="px-3.5">
                    {g.filas.map(({ o, b, enOrden }) => {
                      const cInfo = clienteFor(o.cli);
                      const otros = (o.back_order || []).filter((x) => x.prodId !== b.prodId);
                      return (
                        <div key={o.id} className="py-3 border-t border-border">
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="flex-1 min-w-0">
                              <div className="text-sm font-semibold uppercase text-card-foreground break-words">{cInfo ? cInfo.nom : o.cli}</div>
                              <div className="text-xs text-muted-foreground">
                                {cInfo?.codigo_cliente ? `#${cInfo.codigo_cliente} · ` : ""}
                                Order #{o.num}
                                {o.created_at ? ` · since ${fechaLocal(o.created_at)}` : ""}
                              </div>
                              <div className="text-[11px] text-[#8a6420] font-semibold">
                                Wants × {enOrden || b.qty}
                                {enOrden === 0 && " · not in the order yet"}
                              </div>
                              {otros.length > 0 && (
                                <div className="text-[11px] text-muted-foreground">
                                  Also waiting for:{" "}
                                  <span className="uppercase">{otros.map((x) => prodPorIdBO.get(x.prodId)?.nom || x.prodNom).join(", ")}</span>
                                </div>
                              )}
                            </div>
                            <div className="text-right shrink-0">
                              <div className="text-sm font-bold text-card-foreground">
                                {fmt(o.lineas?.length ? o.lineas.reduce((acc, l) => acc + l.qty * (l.precioFinal ?? l.precio), 0) : o.total)}
                              </div>
                              {!readOnly && (
                                <button onClick={() => abrirBackOrder(o)} className="mt-0.5 text-[11px] font-semibold text-primary">
                                  Change ›
                                </button>
                              )}
                            </div>
                          </div>
                          <div className={`mt-2 grid gap-2 ${readOnly ? "grid-cols-1" : "grid-cols-2"}`}>
                            <button
                              className="py-2 rounded-xl bg-card border border-border text-primary text-xs font-bold"
                              onClick={() => router.push(`/ordenes/${o.id}/estimado`)}
                            >
                              📋 Estimate
                            </button>
                            {!readOnly && (
                              <>
                                <button
                                  className="py-2 rounded-xl bg-card border border-border text-card-foreground text-xs font-bold"
                                  onClick={() => startEdit(o)}
                                >
                                  ✏️ Edit
                                </button>
                                <button
                                  className="py-2 rounded-xl bg-card border border-border text-destructive text-xs font-bold"
                                  onClick={() => borrarBackOrder(o)}
                                >
                                  🗑️ Delete
                                </button>
                                <button
                                  className="py-2 rounded-xl bg-primary border border-primary text-primary-foreground text-xs font-bold"
                                  onClick={() => abrirLiberar(o)}
                                >
                                  ✓ Release
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ));
            })()}
          </div>
        ) : (
          <div className="bg-card rounded-3xl p-3.5 border border-border">
            <Empty text="No back orders. Tap + to create one, or use the pencil on an order to put it on hold." />
          </div>
        )
      ) : (
      <>
      <button
        onClick={() => setShowFaltantes(true)}
        className="w-full mb-3 py-2.5 rounded-xl border border-border bg-card text-sm font-bold text-primary flex items-center justify-center gap-1.5"
      >
        📉 Missing Stock Report
      </button>
      {showFaltantes && <FaltantesModal onClose={() => setShowFaltantes(false)} />}
      {draftOrdenes.length > 0 && (
        <div className="mb-3 space-y-2">
          {draftOrdenes.map((d) => (
            <button
              key={d.clienteId}
              onClick={() => router.push(`/clientes/${d.clienteId}/nueva-orden`)}
              className="w-full flex items-center justify-between gap-3 bg-amber-50 border border-amber-300 rounded-xl px-3.5 py-2.5 text-left"
            >
              <div className="min-w-0">
                <div className="text-xs font-bold text-amber-700 truncate">{d.clienteNom}</div>
                <div className="text-[11px] text-amber-600">Draft · {d.itemCount} item{d.itemCount !== 1 ? "s" : ""}{d.fecha ? ` · ${fdate(d.fecha)}` : ""}</div>
              </div>
              <span className="text-amber-500 shrink-0 font-bold text-sm">Continue →</span>
            </button>
          ))}
        </div>
      )}
      <div className="bg-card rounded-3xl p-3.5 border border-border">
        {ordenesOrdenadas.length ? (
          ordenesVisibles.map((o) => {
            const cInfo = clienteFor(o.cli);
            return (
            <Li
              key={o.id}
              left={
                <>
                  <div className="flex items-center gap-1.5">
                    <div className="text-sm font-semibold truncate uppercase text-card-foreground">
                      {cInfo ? cInfo.nom : o.cli}
                    </div>
                    {!readOnly && (
                      <div className="relative shrink-0">
                        <button
                          onClick={() => setMenuOpenId(menuOpenId === o.id ? null : o.id)}
                          aria-label="Edit or delete order"
                          className="w-6 h-6 flex items-center justify-center rounded-full text-muted-foreground hover:text-card-foreground hover:bg-muted"
                        >
                          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
                          </svg>
                        </button>
                        {menuOpenId === o.id && (
                          <>
                            <div className="fixed inset-0 z-10" onClick={() => setMenuOpenId(null)} />
                            <div className="absolute left-0 top-7 z-20 bg-card border border-border rounded-xl shadow-lg overflow-hidden min-w-[160px]">
                              {o.estado === "Completed" ? (
                                <div className="px-3.5 py-2.5 text-[11px] text-muted-foreground leading-snug">
                                  Can't be edited: the invoice has already been generated.
                                </div>
                              ) : (
                                <>
                                  <button
                                    onClick={() => startEdit(o)}
                                    className="w-full flex items-center gap-2 px-3.5 py-2.5 text-sm text-card-foreground hover:bg-muted text-left"
                                  >
                                    ✏️ Edit
                                  </button>
                                  <div className="h-px bg-border mx-2" />
                                  <button
                                    onClick={() => abrirBackOrder(o)}
                                    className="w-full flex items-center gap-2 px-3.5 py-2.5 text-sm text-card-foreground hover:bg-muted text-left"
                                  >
                                    ⏳ Back order
                                  </button>
                                </>
                              )}
                              <div className="h-px bg-border mx-2" />
                              <button
                                onClick={() => {
                                  setMenuOpenId(null);
                                  handleDeleteOrden(o);
                                }}
                                className="w-full flex items-center gap-2 px-3.5 py-2.5 text-sm text-destructive hover:bg-red-50 text-left"
                              >
                                🗑️ Delete
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {cInfo?.codigo_cliente ? `#${cInfo.codigo_cliente} · ` : ""}
                    Order #{o.num} - {fdate(o.fecha)}
                  </div>
                </>
              }
              right={
                <>
                  <div className="text-sm font-bold mb-0.5 text-card-foreground">
                    {fmt(
                      o.lineas?.length
                        ? o.lineas.reduce((acc, l) => acc + l.qty * (l.precioFinal ?? l.precio), 0)
                        : o.total
                    )}
                  </div>
                  <Badge e={o.estado} />
                  <br />
                  <button
                    className="mt-1.5 px-3 py-1.5 rounded-lg backdrop-blur-md bg-white/50 border border-white/60 text-[#4a6741] text-xs font-bold"
                    onClick={() => router.push(`/ordenes/${o.id}/estimado`)}
                  >
                    📋 Estimate
                  </button>
                  {o.estado !== "Completed" && !readOnly && (
                    <>
                      <br />
                      <button
                        className="mt-1.5 px-3 py-1.5 rounded-lg bg-secondary text-secondary-foreground border border-primary text-xs font-bold"
                        onClick={() => startPick(o)}
                      >
                        📦 PICK
                      </button>
                    </>
                  )}
                </>
              }
            />
            );
          })
        ) : (
          <Empty text="No orders. Tap + to create one." />
        )}
      </div>
      <LoadMoreButton hasMore={ordenesHasMore} remaining={ordenesRemaining} onClick={ordenesLoadMore} />
      </>
      )}

      {showClientPicker && !readOnly && (
        <Modal title="New Order — Select Client" onClose={() => setShowClientPicker(false)}>
          <div className="mb-3">
            <input
              type="text"
              placeholder="Search client..."
              value={pickerSearch}
              onChange={(e) => setPickerSearch(e.target.value)}
              autoFocus
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="max-h-72 overflow-y-auto space-y-1">
            {clientes
              .filter((c) => !pickerSearch.trim() || c.nom.toLowerCase().includes(pickerSearch.toLowerCase()) || (c.codigo_cliente || "").includes(pickerSearch))
              .slice(0, 60)
              .map((c) => (
                <button
                  key={c.id}
                  onClick={() => { setShowClientPicker(false); router.push(`/clientes/${c.id}/nueva-orden${vistaOrdenes === "backorders" ? "?bo=1" : ""}`); }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-muted"
                >
                  {c.codigo_cliente && <span className="block text-[11px] font-black font-mono text-primary leading-tight">{c.codigo_cliente}</span>}
                  <span className="text-sm text-card-foreground font-medium">{c.nom}</span>
                </button>
              ))}
          </div>
        </Modal>
      )}

      {editingOrden && (
        <div className="fixed inset-0 bg-background z-40 flex flex-col max-w-[480px] mx-auto">
          <div
            className="bg-primary p-3.5 flex items-center gap-3 shrink-0"
            style={{ paddingTop: "calc(0.875rem + env(safe-area-inset-top))" }}
          >
            <button
              onClick={() => setEditingOrden(null)}
              className="bg-white/20 border-none text-white text-lg cursor-pointer rounded-full w-8 h-8 flex items-center justify-center"
            >
              X
            </button>
            <div className="flex-1 relative">
              <span className="text-white text-base font-bold block">Edit Order #{editingOrden.num}</span>
              <div className="relative">
                <input
                  type="text"
                  value={editCliSearch}
                  onChange={(e) => {
                    setEditCliSearch(e.target.value);
                    setEditCliOpen(true);
                  }}
                  onFocus={() => setEditCliOpen(true)}
                  placeholder="Search client..."
                  className="w-full bg-white/20 text-white placeholder-white/60 text-xs rounded-lg px-2 py-1 pr-6 outline-none border border-white/30 focus:border-white/60"
                />
                {editCliSearch && (
                  <button onClick={() => { setEditCliSearch(""); setEditCli(""); setEditCliOpen(false); }} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-white/60 hover:text-white text-base leading-none">×</button>
                )}
              </div>
              {editCliOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setEditCliOpen(false)} />
                  <div className="absolute left-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg overflow-hidden max-h-48 overflow-y-auto min-w-[200px]">
                    {clientes
                      .filter((c) => !editCliSearch.trim() || c.nom.toLowerCase().includes(editCliSearch.toLowerCase()) || (c.codigo_cliente || "").toLowerCase().includes(editCliSearch.toLowerCase()))
                      .map((c) => (
                        <button
                          key={c.id}
                          onClick={() => {
                            setEditCli(c.id);
                            setEditCliSearch(c.nom);
                            setEditCliOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-muted ${editCli === c.id ? "bg-muted/50" : ""}`}
                        >
                          {c.codigo_cliente && <span className="block text-[11px] font-black font-mono text-primary leading-tight">{c.codigo_cliente}</span>}
                          <span className={`text-sm ${editCli === c.id ? "font-bold text-primary" : "text-card-foreground"}`}>{c.nom}</span>
                        </button>
                      ))}
                    {clientes.filter((c) => !editCliSearch.trim() || c.nom.toLowerCase().includes(editCliSearch.toLowerCase()) || (c.codigo_cliente || "").toLowerCase().includes(editCliSearch.toLowerCase())).length === 0 && (
                      <div className="px-3 py-2 text-xs text-muted-foreground">No clients found</div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-4">
            <div className="flex gap-2 mb-3">
              <select
                value={editForm.fecha}
                onChange={(e) => setEditForm({ ...editForm, fecha: e.target.value })}
                className="flex-1 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
              >
                {/* Si la orden ya tenia una fecha que no esta entre los dias marcados
                    (ej. quedo asignada antes de este sistema), se incluye igual para
                    no perderla al abrir el formulario. */}
                {Array.from(new Set([editForm.fecha, ...proximasFechasEntrega]))
                  .filter(Boolean)
                  .sort()
                  .map((f) => (
                    <option key={f} value={f}>
                      {fdate(f)}
                    </option>
                  ))}
              </select>
              <select
                value={editForm.estado}
                onChange={(e) => setEditForm({ ...editForm, estado: e.target.value })}
                className="flex-1 px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring"
              >
                <option>Pending</option>
                <option>In Progress</option>
                <option>Completed</option>
                <option>Cancelled</option>
              </select>
            </div>
            <div className="inline-flex backdrop-blur-md bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5 mb-3">
              <button
                onClick={() => setEditAlmacen("all")}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${
                  editAlmacen === "all" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"
                }`}
              >
                All
              </button>
              {almacenes.filter((a) => a.activo).map((a) => (
                <button
                  key={a.id}
                  onClick={() => setEditAlmacen(a.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${
                    editAlmacen === a.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"
                  }`}
                >
                  {a.icono} {a.nombre}
                </button>
              ))}
            </div>
            <div className="relative mb-3">
              <input
                type="search"
                inputMode="search"
                placeholder="Search by name, SKU or barcode"
                value={editSearch}
                onChange={(e) => setEditSearch(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className="w-full px-3 py-2.5 pr-8 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
              {editSearch && <button onClick={() => setEditSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-card-foreground text-xl leading-none">×</button>}
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {editProductosVisibles.length ? (
                editProductosVisibles.map((p) => {
                  const qty = editQtys[p.id] || 0;
                  return (
                    <div
                      key={p.id}
                      className={`bg-card border rounded-3xl p-3 flex flex-col h-full ${
                        qty > 0 ? "border-primary" : "border-border"
                      }`}
                    >
                      <div className="w-full aspect-square rounded-lg overflow-hidden bg-white flex items-center justify-center text-2xl mb-2 shrink-0">
                        {p.foto ? (
                          <img src={p.foto || "/placeholder.svg"} alt={p.nom} loading="lazy" className="w-full h-full object-contain" />
                        ) : (
                          p.icon || "📦"
                        )}
                      </div>
                      <div className="text-xs font-bold mb-1 text-card-foreground leading-snug break-words min-h-[2.25rem] uppercase">
                        {p.nom}
                      </div>
                      {p.sku && (
                        <div className="text-xs text-muted-foreground font-mono mb-0.5 break-all">{p.sku}</div>
                      )}
                      <div className="flex items-center gap-1.5 mt-1">
                        {editPrecios[p.id] !== undefined && editPrecios[p.id] !== editPrecioBase(p) ? (
                          <>
                            <span className="text-xs text-muted-foreground line-through">{fmt(editPrecioBase(p))}</span>
                            <span className="text-sm font-bold text-primary">{fmt(editPrecios[p.id])}</span>
                          </>
                        ) : editListaPrecios[p.id] !== undefined ? (
                          <span className="text-sm font-bold text-[#b09060]">{fmt(editPrecioBase(p))}</span>
                        ) : (
                          <span className="text-sm font-bold text-secondary-foreground">{fmt(p.precio)}</span>
                        )}
                      </div>

                      {editandoDescuentoId === p.id ? (
                        <div className="mt-1.5">
                          <label className="text-[10px] text-muted-foreground block mb-1">Price for this order</label>
                          <MoneyInput
                            value={editPrecios[p.id] ?? editPrecioBase(p)}
                            onChange={(n) => setEditPrecio(p.id, n)}
                            autoFocus
                            onBlur={() => setEditandoDescuentoId(null)}
                            onKeyDown={(e) => { if (e.key === "Enter") setEditandoDescuentoId(null); }}
                            className="w-full px-2 py-1.5 rounded-lg border border-input bg-background text-card-foreground text-sm text-center font-bold"
                          />
                        </div>
                      ) : (
                        <button
                          onClick={() => setEditandoDescuentoId(p.id)}
                          className="mt-1.5 text-[11px] font-medium text-primary underline self-start"
                        >
                          🏷️ Apply discount
                        </button>
                      )}
                      {editPrecios[p.id] !== undefined && (
                        <button
                          onClick={() => quitarEditPrecio(p.id)}
                          className="mt-1 text-[11px] text-destructive underline self-start"
                        >
                          Remove discount
                        </button>
                      )}

                      <div className="mt-2 pt-2 border-t border-border">
                        <label className="text-[10px] text-muted-foreground block mb-1">Quantity</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          autoComplete="off"
                          placeholder="0"
                          value={qty || ""}
                          onChange={(e) => setEditQty(p.id, Number(e.target.value))}
                          className="w-full px-2 py-2 rounded-lg border border-input bg-background text-card-foreground text-base text-center font-bold"
                        />
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="col-span-2 text-center text-muted-foreground py-10 text-sm">
                  No products found
                </div>
              )}
            </div>
            <LoadMoreButton hasMore={editHasMore} remaining={editRemaining} onClick={editLoadMore} />
          </div>
          <div className="backdrop-blur-xl bg-card/90 border-t border-border px-4 py-3.5 flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">{editTotalUnidades} units</p>
              <p className="text-xl font-bold text-primary truncate">{fmt(editTotal)}</p>
            </div>
            <div className="flex gap-2 shrink-0">
              <button
                onClick={() => setEditingOrden(null)}
                className="px-4 py-2.5 rounded-full bg-card border border-border text-card-foreground font-medium text-sm"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEdit}
                className="px-5 py-2.5 rounded-full bg-primary text-primary-foreground font-bold text-sm"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {picking && (
        <div className="fixed inset-0 bg-background z-40 flex flex-col max-w-[480px] mx-auto">
          <div
            className="bg-primary p-3.5 flex items-center gap-3 shrink-0"
            style={{ paddingTop: "calc(0.875rem + env(safe-area-inset-top))" }}
          >
            <button
              onClick={cerrarPick}
              className="bg-white/20 border-none text-white text-lg cursor-pointer rounded-full w-8 h-8 flex items-center justify-center"
            >
              X
            </button>
            <div className="flex-1 min-w-0">
              <span className="text-white text-base font-bold block truncate uppercase">
                Order #{picking.num} · {clienteFor(picking.cli)?.nom || picking.cli}
              </span>
              <span className="text-white/80 text-xs">
                {pickItems.filter((i) => i.picked).length}/{pickItems.length} products confirmed
              </span>
            </div>
          </div>
          <div className="px-4 pt-3 pb-2 shrink-0 bg-background">
            <div className="bg-muted rounded-full h-2.5 overflow-hidden">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{
                  width: `${pickItems.length ? (pickItems.filter((i) => i.picked).length / pickItems.length) * 100 : 0}%`,
                }}
              />
            </div>
          </div>
          <div className="px-4 pb-2 shrink-0 flex justify-center">
            <div className="inline-flex backdrop-blur-md bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5">
              {[{ id: "todos", label: "All" }, ...almacenes.filter((a) => a.activo).map((a) => ({ id: a.id, label: `${a.icono} ${a.nombre}` }))].map((a) => (
                <button
                  key={a.id}
                  onClick={() => setPickAlmacen(a.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${
                    pickAlmacen === a.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"
                  }`}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-4 pt-0">
            <div className="flex flex-col gap-2.5">
              {pickItems
                .map((item, i) => ({ item, i }))
                .filter(
                  ({ item }) => pickAlmacen === "todos" || (item.almacen || almacenPrincipal(almacenes)) === pickAlmacen
                )
                .map(({ item, i }) => {
                const prod = productos.find((p) => p.id === item.prodId);
                const qtyEnviada = item.qtyEnviada ?? item.qty;
                const missing = qtyEnviada === 0;
                const parcial = qtyEnviada > 0 && qtyEnviada < item.qty;
                const esUltimoPickeado = !!lastPickedId && item.prodId === lastPickedId;
                return (
                  <div
                    key={i}
                    ref={esUltimoPickeado ? lastPickedRef : undefined}
                    // Los ya pickeados bajan al fondo con CSS `order` (no
                    // reordenando el DOM via key/posicion) — reordenar nodos
                    // reales dentro de un contenedor con scroll activo es un
                    // disparador conocido del freeze de iOS donde la barra de
                    // scroll se mueve pero la pantalla no repinta.
                    style={{ order: item.picked ? 1 : 0 }}
                    className={`bg-card border rounded-3xl p-3 flex items-center gap-3 ${item.picked ? "border-primary" : "border-border"} ${esUltimoPickeado ? "ring-2 ring-amber-300" : ""}`}
                  >
                    <button
                      onClick={() => togglePicked(i)}
                      aria-label={item.picked ? "Mark as pending" : "Mark as picked"}
                      className={`shrink-0 w-9 h-9 rounded-xl flex items-center justify-center backdrop-blur-md border transition-all active:scale-90 ${
                        item.picked
                          ? "bg-primary/80 border-white/40 shadow-md"
                          : "bg-white/30 border-border hover:bg-white/50"
                      }`}
                    >
                      <svg
                        width={18}
                        height={18}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke={item.picked ? "white" : "transparent"}
                        strokeWidth={3}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="transition-opacity"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </button>
                    <div className="w-12 h-12 rounded-lg bg-white flex items-center justify-center text-xl shrink-0 overflow-hidden border border-border">
                      {prod?.foto ? (
                        <img
                          src={prod.foto || "/placeholder.svg"}
                          alt={item.prodNom}
                          loading="lazy"
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        prod?.icon || "📦"
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      {item.sku && (
                        <div className="text-sm font-bold font-mono text-primary leading-tight">{item.sku}</div>
                      )}
                      <div className="text-xs text-card-foreground leading-snug break-words mt-0.5 uppercase">
                        {item.prodNom}
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">Ordered: {item.qty}</div>
                      {esUltimoPickeado && (
                        <div className="text-[11px] text-amber-600 font-bold mt-0.5">⭐ Last picked</div>
                      )}
                      {missing && (
                        <div className="text-[11px] text-destructive font-bold mt-0.5">MISSING</div>
                      )}
                      {parcial && (
                        <div className="text-[11px] text-amber-600 font-medium mt-0.5">Partial shipment</div>
                      )}
                    </div>
                    <div className="shrink-0 flex items-center gap-1">
                      <button
                        onClick={() => setQtyEnviada(i, qtyEnviada - 1)}
                        className="w-7 h-7 rounded-lg bg-muted text-card-foreground font-bold flex items-center justify-center"
                      >
                        −
                      </button>
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        autoComplete="off"
                        value={qtyEnviada}
                        onChange={(e) => setQtyEnviada(i, Number(e.target.value))}
                        className="w-12 px-1 py-1 rounded-lg border border-input bg-background text-card-foreground text-sm text-center font-bold"
                      />
                      <button
                        onClick={() => setQtyEnviada(i, qtyEnviada + 1)}
                        className="w-7 h-7 rounded-lg bg-muted text-card-foreground font-bold flex items-center justify-center"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div
            className="backdrop-blur-xl bg-card/90 border-t border-border px-4 pt-3 shrink-0"
            style={{ paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom))" }}
          >
            {!pickItems.every((i) => i.picked) && (
              <p className="text-[11px] text-amber-600 font-medium text-center mb-2">
                {puedeGuardarParcial
                  ? "You can save this warehouse's progress, or check everything to complete the order"
                  : "Check off all products to complete the order"}
              </p>
            )}
            <div className="flex gap-2 mb-2">
              <button
                onClick={cerrarPick}
                className={`flex-1 px-3 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
              >
                Close
              </button>
              <button
                onClick={guardarParcial}
                disabled={!puedeGuardarParcial}
                title={
                  !puedeGuardarParcial
                    ? "Check off all items from one warehouse to save progress"
                    : undefined
                }
                className="flex-1 px-3 py-2.5 rounded-full bg-amber-100 text-amber-800 font-bold text-sm disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Partially picked
              </button>
            </div>
            <button
              onClick={completePick}
              disabled={completing || !pickItems.length || !pickItems.every((i) => i.picked)}
              title={
                !pickItems.every((i) => i.picked)
                  ? "Check off all products to complete the order"
                  : undefined
              }
              className="w-full px-4 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-sm disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {completing ? "Processing..." : "Complete order"}
            </button>
          </div>
        </div>
      )}
      </>
      )}
      {boPrompt && <BackOrderPromptModal {...boPrompt} onClose={() => setBoPrompt(null)} />}
    </div>
  );
};

// ------------------------------
// Mejoras
// ------------------------------
const PRIORIDADES = ["High", "Medium", "Low"];
const ESTADOS_MEJORA = ["Pending", "In Progress", "Completed"];
const PRIO_ORDER: Record<string, number> = { Alta: 0, Media: 1, Baja: 2 };

// Game-style "upgrade" icon: a stocked shelving rack (trameria) with a
// plus badge in the corner, or a check badge when the improvement is done.
const UpgradeIcon = ({ done = false }: { done?: boolean }) => (
  <div
    aria-hidden="true"
    className={`relative shrink-0 w-12 h-12 rounded-xl border flex items-center justify-center ${
      done
        ? "bg-green-100 border-green-200 text-green-700"
        : "bg-secondary border-border text-secondary-foreground"
    }`}
  >
    <svg
      width={26}
      height={26}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* uprights */}
      <path d="M5 4v16M19 4v16" />
      {/* shelves */}
      <path d="M5 4h14M5 10h14M5 16h14" />
      {/* boxes on shelves */}
      <rect x="7.5" y="5.5" width="3" height="3" rx="0.4" />
      <rect x="13.5" y="11.5" width="3" height="3" rx="0.4" />
    </svg>
    <span
      className={`absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full flex items-center justify-center text-primary-foreground shadow ${
        done ? "bg-green-600" : "bg-primary"
      }`}
    >
      <svg
        width={12}
        height={12}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={3.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {done ? (
          <polyline points="20 6 9 17 4 12" />
        ) : (
          <path d="M12 5v14M5 12h14" />
        )}
      </svg>
    </span>
  </div>
);

const Mejoras = () => {
  const { mejoras, addMejora, updateMejora, deleteMejora, readOnly } = useData();
  const [show, setShow] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({
    titulo: "",
    descripcion: "",
    costo: "",
    prioridad: "Medium",
    estado: "Pending",
  });

  // Pending improvements (not completed), sorted by priority
  const pendientes = useMemo(
    () =>
      mejoras
        .filter((m) => m.estado !== "Completed")
        .sort(
          (a, b) =>
            (PRIO_ORDER[a.prioridad] ?? 1) - (PRIO_ORDER[b.prioridad] ?? 1)
        ),
    [mejoras]
  );
  const completadas = useMemo(
    () => mejoras.filter((m) => m.estado === "Completed"),
    [mejoras]
  );
  const costoTotal = useMemo(
    () =>
      mejoras
        .filter((m) => m.estado !== "Completed")
        .reduce((sum, m) => sum + Number(m.costo || 0), 0),
    [mejoras]
  );

  const {
    visible: pendientesVisibles,
    hasMore: pendientesHasMore,
    remaining: pendientesRemaining,
    loadMore: pendientesLoadMore,
  } = usePagedList(pendientes, []);
  const {
    visible: completadasVisibles,
    hasMore: completadasHasMore,
    remaining: completadasRemaining,
    loadMore: completadasLoadMore,
  } = usePagedList(completadas, []);

  const reset = () => {
    setForm({
      titulo: "",
      descripcion: "",
      costo: "",
      prioridad: "Medium",
      estado: "Pending",
    });
    setEditId(null);
  };

  const openNew = () => {
    reset();
    setShow(true);
  };

  const openEdit = (m: Mejora) => {
    setEditId(m.id);
    setForm({
      titulo: m.titulo || "",
      descripcion: m.descripcion || "",
      costo: m.costo ? String(m.costo) : "",
      prioridad: m.prioridad || "Medium",
      estado: m.estado || "Pending",
    });
    setShow(true);
  };

  const handleSave = async () => {
    if (!form.titulo.trim()) {
      alert("Enter the improvement title");
      return;
    }
    const payload = {
      titulo: form.titulo,
      descripcion: form.descripcion,
      costo: Number(form.costo),
      prioridad: form.prioridad,
      estado: form.estado,
    };
    try {
      if (editId) await updateMejora(editId, payload);
      else await addMejora(payload);
      reset();
      setShow(false);
    } catch (err) {
      alert("Error saving: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const card = (m: Mejora) => (
    <div
      key={m.id}
      className="bg-card border border-border rounded-3xl p-3.5 mb-2.5"
    >
      <div className="flex items-start justify-between gap-3 mb-1.5">
        <div className="flex-1 min-w-0">
          <div className="text-sm font-bold text-card-foreground text-pretty break-words mb-1.5">
            {m.titulo}
          </div>
          <div className="flex flex-wrap gap-1">
            <Badge e={m.prioridad} />
            <Badge e={m.estado} />
          </div>
        </div>
        <UpgradeIcon done={m.estado === "Completed"} />
      </div>
      {m.descripcion && (
        <div className="text-xs text-muted-foreground leading-relaxed break-words mb-2">
          {m.descripcion}
        </div>
      )}
      <div className="flex items-center justify-between gap-2.5">
        <div className="text-sm font-bold text-secondary-foreground">
          {Number(m.costo) > 0 ? `Est. cost: ${fmt(Number(m.costo))}` : "No estimated cost"}
        </div>
        {!readOnly && (
          <div className="flex gap-1.5">
            <button
              className="px-2.5 py-1 rounded-lg bg-card border border-border text-secondary-foreground text-xs font-bold"
              onClick={() => openEdit(m)}
            >
              Edit
            </button>
            <button
              className="px-2.5 py-1 rounded-lg backdrop-blur-md bg-red-50/80 border border-red-200/60 text-destructive text-xs font-bold"
              onClick={async () => {
                if (confirm("Delete this improvement?")) {
                  try { await deleteMejora(m.id); }
                  catch (err) { alert("Error deleting: " + (err instanceof Error ? err.message : String(err))); }
                }
              }}
            >
              Delete
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div>
      <div className="grid grid-cols-2 gap-2.5 mb-3.5">
        <div className="bg-card rounded-xl p-3.5 border border-border">
          <div className="text-xs text-muted-foreground mb-1">Pending improvements</div>
          <div className="text-xl font-bold text-card-foreground">{pendientes.length}</div>
        </div>
        <div className="bg-card rounded-xl p-3.5 border border-border">
          <div className="text-xs text-muted-foreground mb-1">Estimated investment</div>
          <div className="text-xl font-bold text-card-foreground">{fmt(costoTotal)}</div>
        </div>
      </div>

      {!readOnly && <AddPillButton className={ADD_PILL_POS} aria-label="Add improvement" onClick={openNew} />}

      {mejoras.length === 0 ? (
        <div className="bg-card rounded-3xl p-3.5 border border-border">
          <Empty text="No improvements yet. Tap + to add an idea for the business." />
        </div>
      ) : (
        <>
          {pendientesVisibles.map(card)}
          <LoadMoreButton
            hasMore={pendientesHasMore}
            remaining={pendientesRemaining}
            onClick={pendientesLoadMore}
          />
          {completadas.length > 0 && (
            <>
              <div className="text-xs font-bold text-muted-foreground uppercase tracking-wide mt-4 mb-2">
                Completed
              </div>
              {completadasVisibles.map(card)}
              <LoadMoreButton
                hasMore={completadasHasMore}
                remaining={completadasRemaining}
                onClick={completadasLoadMore}
              />
            </>
          )}
        </>
      )}

      {show && !readOnly && (
        <Modal
          title={editId ? "Edit Improvement" : "New Improvement"}
          onClose={() => {
            reset();
            setShow(false);
          }}
        >
          <Field label="Improvement *">
            <input
              value={form.titulo}
              onChange={(e) => setForm({ ...form, titulo: e.target.value })}
              placeholder="E.g. Buy a van"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Description / notes">
            <textarea
              value={form.descripcion}
              onChange={(e) => setForm({ ...form, descripcion: e.target.value })}
              rows={3}
              placeholder="Details, justification, suppliers, etc."
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring resize-none"
            />
          </Field>
          <Field label="Estimated cost ($)">
            <MoneyInput
              value={Number(form.costo) || 0}
              onChange={(n) => setForm({ ...form, costo: String(n) })}
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Row2>
            <Field label="Priority">
              <select
                value={form.prioridad}
                onChange={(e) => setForm({ ...form, prioridad: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              >
                {PRIORIDADES.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </Field>
            <Field label="Status">
              <select
                value={form.estado}
                onChange={(e) => setForm({ ...form, estado: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              >
                {ESTADOS_MEJORA.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
          </Row2>
          <div className="flex gap-2.5 mt-3.5">
            <button
              onClick={() => {
                reset();
                setShow(false);
              }}
              className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY}`}
            >
              {editId ? "Save Changes" : "Save Improvement"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
};

// ------------------------------
// Compras (Ingresado de Inventario)
// ------------------------------
// ══════════════════════════════════════════════════════════════════
// Vendors (2026-12-22): sub-tab de Purchases. Lista con lo que hay que
// pedirle a cada uno (mismo calculo que Reorder con 3 meses / 1 mes), ficha
// con datos de contacto, sus productos (★ principal o backup) y un picker
// para agregarle productos — mismo patron bidireccional que Brands.
// ══════════════════════════════════════════════════════════════════
// Seccion "Vendors" del edit de producto: agregar/quitar vendors y elegir el
// principal al instante (no espera al Save del form), como Categories.
const ProductoVendorsField = ({ prodId }: { prodId: string }) => {
  const { vendors, productoVendors, setProductoVendor, setVendorPrincipal, readOnly } = useData();
  const suyos = productoVendors
    .filter((pv) => pv.producto_id === prodId)
    .sort((a, b) => Number(b.principal) - Number(a.principal));
  const libres = vendors.filter((v) => !suyos.some((pv) => pv.vendor_id === v.id));
  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };
  return (
    <Field label="Vendors">
      {suyos.length > 0 && (
        <div className="border border-border rounded-2xl overflow-hidden mb-2">
          {suyos.map((pv) => {
            const v = vendors.find((x) => x.id === pv.vendor_id);
            return (
              <div key={pv.vendor_id} className="flex items-center gap-2.5 px-3 py-2 border-b border-border last:border-b-0">
                <div className="w-8 h-8 rounded-full bg-secondary text-primary flex items-center justify-center text-xs font-bold shrink-0">{iniciales(v?.nombre || "?")}</div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold text-card-foreground break-words leading-tight">{v?.nombre || "?"}</div>
                  {pv.ultimo_costo != null && (
                    <div className="text-[10px] text-muted-foreground">
                      last cost {fmt(Number(pv.ultimo_costo))}
                      {pv.ultima_compra ? ` · ${fdate(pv.ultima_compra)}` : ""}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={readOnly || pv.principal}
                  onClick={() => run(() => setVendorPrincipal(prodId, pv.vendor_id))}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0 ${pv.principal ? "bg-[#f3ead9] text-[#80602f]" : "bg-muted text-muted-foreground"}`}
                >
                  {pv.principal ? "★ Main" : "☆ Make main"}
                </button>
                {!readOnly && (
                  <button type="button" aria-label="Remove vendor" onClick={() => run(() => setProductoVendor(prodId, pv.vendor_id, false))} className="w-7 h-7 rounded-full text-muted-foreground text-sm shrink-0">
                    ✕
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!readOnly && (
        <select
          value=""
          onChange={(e) => e.target.value && run(() => setProductoVendor(prodId, e.target.value, true))}
          className="w-full px-3 py-2.5 rounded-xl border border-dashed border-primary/60 bg-card text-primary font-semibold text-base outline-none"
        >
          <option value="">{vendors.length ? "＋ Add vendor…" : "Create vendors first in Purchases › Vendors"}</option>
          {libres.map((v) => (
            <option key={v.id} value={v.id}>{v.nombre}</option>
          ))}
        </select>
      )}
    </Field>
  );
};

const VendorsPanel = () => {
  const { vendors, productoVendors, productos, facturas, faltantes, almacenes, readOnly } = useData();
  const [abierto, setAbierto] = useState<Vendor | "nuevo" | null>(null);
  const [reorderDe, setReorderDe] = useState<string | null>(null);

  const porVendor = useMemo(() => {
    const lineas = calcReorderVendors(productos, facturas, faltantes, almacenes, productoVendors, 3, 1);
    const monto: Record<string, number> = {};
    for (const l of lineas) if (l.vendorId) monto[l.vendorId] = (monto[l.vendorId] || 0) + l.sugerido * l.costo;
    const cuenta: Record<string, number> = {};
    for (const pv of productoVendors) cuenta[pv.vendor_id] = (cuenta[pv.vendor_id] || 0) + 1;
    return { monto, cuenta };
  }, [productos, facturas, faltantes, almacenes, productoVendors]);

  return (
    <div>
      {!readOnly && <AddPillButton className={ADD_PILL_POS} aria-label="New vendor" onClick={() => setAbierto("nuevo")} />}
      {vendors.length ? (
        <div className="bg-card border border-border rounded-3xl overflow-hidden">
          {vendors.map((v, i) => {
            const n = porVendor.cuenta[v.id] || 0;
            const m = porVendor.monto[v.id] || 0;
            return (
              <button
                key={v.id}
                onClick={() => setAbierto(v)}
                className={`w-full flex items-center gap-3 px-4 py-3 text-left active:bg-muted ${i > 0 ? "border-t border-border" : ""}`}
              >
                <div className="w-10 h-10 rounded-full bg-secondary text-primary flex items-center justify-center text-sm font-bold shrink-0">{iniciales(v.nombre)}</div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-bold text-card-foreground break-words leading-tight">{v.nombre}</div>
                  <div className="text-[11px] text-muted-foreground break-words">
                    {n} product{n === 1 ? "" : "s"}
                    {v.contacto || v.telefono ? ` · ${v.contacto || v.telefono}` : ""}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`text-sm font-bold tabular-nums ${m > 0 ? "text-primary" : "text-muted-foreground"}`}>{m > 0 ? fmt0(m) : "—"}</div>
                  <div className="text-[10px] text-muted-foreground">{m > 0 ? "to reorder" : "all stocked"}</div>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="bg-card rounded-3xl p-3.5 border border-border">
          <Empty text="No vendors yet. Tap + to add the first one." />
        </div>
      )}
      <p className="text-[11px] text-muted-foreground mt-2 px-1">
        "To reorder" uses the last 3 months of sales + missing stock to cover 1 month. Change it in Reports › Reorder.
      </p>
      {abierto && (
        <VendorDetalleModal
          vendor={abierto === "nuevo" ? null : abierto}
          onClose={() => setAbierto(null)}
          onReorder={(id) => { setAbierto(null); setReorderDe(id); }}
        />
      )}
      {reorderDe && <ReorderModal vendorInicial={reorderDe} onClose={() => setReorderDe(null)} />}
    </div>
  );
};

const VendorDetalleModal = ({ vendor, onClose, onReorder }: { vendor: Vendor | null; onClose: () => void; onReorder: (id: string) => void }) => {
  const { vendors, addVendor, updateVendor, deleteVendor, productos, productoVendors, setProductoVendor, setVendorPrincipal, almacenes, readOnly } = useData();
  // Tras crear uno nuevo, la modal sigue abierta sobre ese vendor para agregarle productos
  const [id, setId] = useState<string | null>(vendor?.id ?? null);
  const actual = id ? vendors.find((v) => v.id === id) || vendor : null;
  const [form, setForm] = useState({
    nombre: vendor?.nombre || "",
    contacto: vendor?.contacto || "",
    telefono: vendor?.telefono || "",
    email: vendor?.email || "",
    notas: vendor?.notas || "",
  });
  const [saving, setSaving] = useState(false);
  const [picker, setPicker] = useState(false);
  const [buscar, setBuscar] = useState("");
  const [soloSin, setSoloSin] = useState(true);

  const cambiado =
    !actual ||
    form.nombre !== (actual.nombre || "") ||
    form.contacto !== (actual.contacto || "") ||
    form.telefono !== (actual.telefono || "") ||
    form.email !== (actual.email || "") ||
    form.notas !== (actual.notas || "");

  const guardar = async () => {
    if (!form.nombre.trim()) { alert("Enter the vendor name"); return; }
    if (vendors.some((v) => v.id !== id && v.nombre.trim().toLowerCase() === form.nombre.trim().toLowerCase())) {
      alert("There is already a vendor with that name");
      return;
    }
    setSaving(true);
    try {
      const datos = {
        nombre: form.nombre.trim(),
        contacto: form.contacto.trim() || null,
        telefono: form.telefono.trim() || null,
        email: form.email.trim() || null,
        notas: form.notas.trim() || null,
      };
      if (id) await updateVendor(id, datos);
      else setId((await addVendor(datos)).id);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const borrar = async () => {
    if (!id || !actual) return;
    if (!confirm(`Delete vendor "${actual.nombre}"? Its products stay, they just lose this vendor. Past purchases keep the name.`)) return;
    try {
      await deleteVendor(id);
      onClose();
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const susPv = useMemo(() => (id ? productoVendors.filter((pv) => pv.vendor_id === id) : []), [productoVendors, id]);
  const susProductos = useMemo(
    () =>
      susPv
        .map((pv) => ({ pv, p: productos.find((p) => p.id === pv.producto_id) }))
        .filter((x): x is { pv: ProductoVendor; p: Producto } => !!x.p)
        .sort((a, b) => Number(b.pv.principal) - Number(a.pv.principal) || a.p.nom.localeCompare(b.p.nom, "en")),
    [susPv, productos]
  );

  const delVendor = useMemo(() => new Set(susPv.map((pv) => pv.producto_id)), [susPv]);
  // Foto de las asignaciones al abrir el picker / cambiar filtro o busqueda:
  // el filtro y el orden de la lista salen de aca y no de las asignaciones en
  // vivo, asi marcar un producto no lo mueve ni lo saca de la lista (antes
  // saltaba arriba de todo y la pantalla volvia al inicio).
  const [foto, setFoto] = useState(() => ({ con: new Set(productoVendors.map((pv) => pv.producto_id)), del: new Set(delVendor) }));
  useEffect(() => {
    setFoto({ con: new Set(productoVendors.map((pv) => pv.producto_id)), del: new Set(delVendor) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picker, buscar, soloSin, id]);
  const candidatosTodos = useMemo(() => {
    // Solo almacenes que llevan stock: a uno de consignacion no se le compra
    const base = productos.filter(
      (p) => almacenInfo(almacenes, p.almacen || almacenPrincipal(almacenes)).lleva_stock && (!soloSin || !foto.con.has(p.id) || foto.del.has(p.id))
    );
    return buscar.trim()
      ? flexibleSearch(base, buscar, (p) => [p.nom, p.sku, p.barcode, p.fabricante].filter(Boolean).join(" "), (p) => p.nom)
      : [...base].sort((a, b) => Number(foto.del.has(b.id)) - Number(foto.del.has(a.id)) || a.nom.localeCompare(b.nom, "en"));
  }, [productos, almacenes, soloSin, foto, buscar]);
  const { visible: candidatos, hasMore, remaining, loadMore } = usePagedList(candidatosTodos, [buscar, soloSin, id]);

  const toggle = async (prodId: string, tiene: boolean) => {
    if (!id || readOnly) return;
    try {
      await setProductoVendor(prodId, id, !tiene);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const hacerPrincipal = async (prodId: string) => {
    if (!id || readOnly) return;
    try {
      await setVendorPrincipal(prodId, id);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const inputCls = "w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring";

  if (picker && id) {
    return (
      <Modal title={`Add products · ${actual?.nombre || ""}`} onClose={onClose}>
        <button
          onClick={() => setPicker(false)}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-card border border-border text-[13px] font-medium text-primary mb-3"
        >
          ‹ {actual?.nombre}
        </button>
        <div className="inline-flex bg-muted rounded-full p-1 shadow-sm gap-0.5 mb-2">
          {[
            { v: true, label: "No vendor yet" },
            { v: false, label: "All products" },
          ].map((o) => (
            <button
              key={o.label}
              onClick={() => setSoloSin(o.v)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${soloSin === o.v ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Search product by name, SKU or brand…" autoComplete="off" className={`${inputCls} mb-2`} />
        <div className="border border-border rounded-3xl overflow-hidden">
          {candidatos.map((p) => {
            const tiene = delVendor.has(p.id);
            const otros = productoVendors.filter((pv) => pv.producto_id === p.id && pv.vendor_id !== id);
            return (
              <button key={p.id} onClick={() => toggle(p.id, tiene)} className="w-full flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0 bg-card text-left">
                <span
                  className={`w-5 h-5 shrink-0 rounded-md border flex items-center justify-center text-[11px] font-bold ${
                    tiene ? "bg-primary border-primary text-primary-foreground" : "border-border bg-background text-transparent"
                  }`}
                >
                  ✓
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-card-foreground uppercase break-words leading-tight">{p.nom}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {p.sku && <span className="font-mono">{p.sku}</span>}
                    {otros.length > 0 && ` · also ${otros.map((pv) => vendors.find((v) => v.id === pv.vendor_id)?.nombre).filter(Boolean).join(", ")}`}
                  </div>
                </div>
              </button>
            );
          })}
          {candidatos.length === 0 && <div className="px-3 py-3 text-xs text-muted-foreground">{soloSin ? "Every product already has a vendor" : "No products found"}</div>}
        </div>
        <LoadMoreButton hasMore={hasMore} remaining={remaining} onClick={loadMore} />
        <p className="text-[11px] text-muted-foreground mt-2">Tap to add or remove. A product can have several vendors; the first one it gets is its main vendor.</p>
      </Modal>
    );
  }

  return (
    <Modal title={actual ? actual.nombre : "New vendor"} onClose={onClose}>
      <Field label="Name">
        <input value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} placeholder="e.g. Laboratorios Collado" disabled={readOnly} className={inputCls} />
      </Field>
      <Row2>
        <Field label="Contact">
          <input value={form.contacto} onChange={(e) => setForm({ ...form, contacto: e.target.value })} placeholder="Person" disabled={readOnly} className={inputCls} />
        </Field>
        <Field label="Phone / WhatsApp">
          <input value={form.telefono} onChange={(e) => setForm({ ...form, telefono: e.target.value })} inputMode="tel" disabled={readOnly} className={inputCls} />
        </Field>
      </Row2>
      <Field label="Email">
        <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} inputMode="email" autoCapitalize="none" disabled={readOnly} className={inputCls} />
      </Field>
      <Field label="Notes">
        <input value={form.notas} onChange={(e) => setForm({ ...form, notas: e.target.value })} placeholder="Delivery day, order minimum, payment terms…" disabled={readOnly} className={inputCls} />
      </Field>
      {!readOnly && cambiado && (
        <button onClick={guardar} disabled={saving} className={`w-full px-4 py-2.5 rounded-full font-bold text-sm mb-4 ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
          {saving ? "..." : id ? "Save changes" : "Create vendor"}
        </button>
      )}

      {id && (
        <>
          <div className="flex items-center justify-between mt-1 mb-1.5">
            <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Products ({susProductos.length})</div>
            {!readOnly && (
              <button onClick={() => { setBuscar(""); setPicker(true); }} className="text-xs font-bold text-primary">
                + Products
              </button>
            )}
          </div>
          {susProductos.length ? (
            <div className="border border-border rounded-3xl overflow-hidden mb-3">
              {susProductos.map(({ pv, p }) => (
                <div key={p.id} className="flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0">
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-card-foreground uppercase break-words leading-tight">{p.nom}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {p.sku && <span className="font-mono">{p.sku} · </span>}
                      {pv.ultimo_costo != null ? `last ${fmt(Number(pv.ultimo_costo))}${pv.ultima_compra ? ` · ${fdate(pv.ultima_compra)}` : ""}` : "no purchases yet"}
                    </div>
                  </div>
                  <button
                    onClick={() => !pv.principal && hacerPrincipal(p.id)}
                    className={`text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0 ${pv.principal ? "bg-[#f3ead9] text-[#80602f]" : "bg-muted text-muted-foreground"}`}
                  >
                    {pv.principal ? "★ Main" : "Backup"}
                  </button>
                  {!readOnly && (
                    <button onClick={() => toggle(p.id, true)} aria-label="Remove" className="w-7 h-7 rounded-full text-muted-foreground text-sm shrink-0">
                      ✕
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="border border-dashed border-border rounded-3xl px-4 py-4 text-xs text-muted-foreground mb-3 text-center">
              No products yet. Tap "+ Products", or they get added when you record a purchase from this vendor.
            </div>
          )}
          <p className="text-[11px] text-muted-foreground mb-3 -mt-1">
            ★ Main: the product goes in this vendor's suggested order. Tap "Backup" to make this vendor the main one.
          </p>
          <button onClick={() => onReorder(id)} className={`w-full px-4 py-2.5 rounded-full font-bold text-sm mb-2 ${GLASS_BTN_PRIMARY}`}>
            Build order for {actual?.nombre}
          </button>
          {!readOnly && (
            <button onClick={borrar} className="w-full text-xs font-bold text-destructive underline mt-1">
              Delete vendor
            </button>
          )}
        </>
      )}
    </Modal>
  );
};

const Compras = () => {
  const { compras, productos, addCompra, deleteCompra, almacenes, readOnly, vendors, addVendor } = useData();
  const [vista, setVista] = useState<"compras" | "vendors">("compras");
  const [vendorSel, setVendorSel] = useState("");
  const [show, setShow] = useState(false);
  const [detalle, setDetalle] = useState<Compra | null>(null);
  const [saving, setSaving] = useState(false);
  const [proveedor, setProveedor] = useState("");
  const [numFacturaProveedor, setNumFacturaProveedor] = useState("");
  const [fecha, setFecha] = useState(today());
  const [nota, setNota] = useState("");
  const [lineas, setLineas] = useState<LineaCompra[]>([]);
  const [prodSearch, setProdSearch] = useState("");
  const [prodOpen, setProdOpen] = useState(false);
  const [comprobante, setComprobante] = useState<string | null>(null);
  const [comprobanteNombre, setComprobanteNombre] = useState("");
  const [subiendoComprobante, setSubiendoComprobante] = useState(false);

  const comprasOrdenadas = useMemo(() => [...compras].sort((a, b) => b.num - a.num), [compras]);
  const { visible, hasMore, remaining, loadMore } = usePagedList(comprasOrdenadas, []);

  const sugeridos = useMemo(() => {
    if (!prodSearch.trim()) return [];
    return flexibleSearch(productos, prodSearch, (p) => [p.nom, p.sku, p.barcode, p.fabricante].filter(Boolean).join(" "), (p) => p.nom).slice(0, 20);
  }, [productos, prodSearch]);

  const reset = () => {
    setProveedor("");
    setVendorSel("");
    setNumFacturaProveedor("");
    setFecha(today());
    setNota("");
    setLineas([]);
    setProdSearch("");
    setComprobante(null);
    setComprobanteNombre("");
  };

  // Foto: se reduce (mismo compresor que el comprobante de pago de gastos).
  // PDF/Excel: se guardan tal cual, no hay forma practica de comprimirlos en
  // el navegador.
  const handleComprobanteUpload = async (file: File | undefined) => {
    if (!file) return;
    const MAX_BYTES = 5 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      alert("That file is too large (max 5MB). Try a smaller photo or a compressed PDF.");
      return;
    }
    setSubiendoComprobante(true);
    try {
      if (file.type.startsWith("image/")) {
        setComprobante(await compressComprobante(file));
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        setComprobante(dataUrl);
      }
      setComprobanteNombre(file.name);
    } catch {
      alert("Could not read that file");
    } finally {
      setSubiendoComprobante(false);
    }
  };

  const agregarProducto = (p: Producto) => {
    if (lineas.some((l) => l.prodId === p.id)) {
      setProdSearch("");
      setProdOpen(false);
      return;
    }
    setLineas((prev) => [
      ...prev,
      { prodId: p.id, prodNom: p.nom, sku: p.sku, qty: 1, costoUnitario: Number(p.costo) || 0, almacen: p.almacen || almacenPrincipal(almacenes) },
    ]);
    setProdSearch("");
    setProdOpen(false);
  };

  const setLineaQty = (prodId: string, qty: number) =>
    setLineas((prev) => prev.map((l) => (l.prodId === prodId ? { ...l, qty: Math.max(0, qty) } : l)));
  const setLineaCosto = (prodId: string, costo: number) =>
    setLineas((prev) => prev.map((l) => (l.prodId === prodId ? { ...l, costoUnitario: Math.max(0, costo) } : l)));
  const quitarLinea = (prodId: string) => setLineas((prev) => prev.filter((l) => l.prodId !== prodId));

  const total = lineas.reduce((acc, l) => acc + l.qty * l.costoUnitario, 0);

  const handleSave = async () => {
    if (saving) return;
    if (!vendorSel || (vendorSel === "__new__" && !proveedor.trim())) { alert("Choose the vendor"); return; }
    if (!fecha) { alert("Select a date"); return; }
    if (!lineas.length) { alert("Add at least one product"); return; }
    const sinQty = lineas.find((l) => !(l.qty > 0));
    if (sinQty) { alert(`Enter the quantity for ${sinQty.prodNom.toUpperCase()}`); return; }
    setSaving(true);
    try {
      // Vendor nuevo escrito aca mismo: se crea antes de guardar la compra
      const vendor = vendorSel === "__new__" ? await addVendor({ nombre: proveedor.trim() }) : vendors.find((v) => v.id === vendorSel);
      if (!vendor) throw new Error("Vendor not found");
      // Ya existe: si la compra falla, reintentar no debe crearlo otra vez.
      setVendorSel(vendor.id);
      await addCompra({
        proveedor: vendor.nombre,
        vendor_id: vendor.id,
        num_factura_proveedor: numFacturaProveedor.trim() || undefined,
        fecha,
        total: +total.toFixed(2),
        lineas,
        nota: nota.trim() || undefined,
        comprobante: comprobante || undefined,
        comprobante_nombre: comprobante ? comprobanteNombre : undefined,
      });
      reset();
      setShow(false);
    } catch (err) {
      alert("Error saving: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (c: Compra) => {
    if (!confirm(`Delete purchase #${c.num} from ${c.proveedor}? This does NOT reverse the stock/cost changes it made.`)) return;
    try {
      await deleteCompra(c.id);
      setDetalle(null);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const tabs = (
    <div className="flex bg-muted rounded-full p-1 gap-0.5 mb-3">
      {([
        { id: "compras", label: "Purchases" },
        { id: "vendors", label: `Vendors (${vendors.length})` },
      ] as const).map((x) => (
        <button
          key={x.id}
          onClick={() => setVista(x.id)}
          className={`flex-1 py-2 rounded-full text-sm font-bold transition-all ${vista === x.id ? "bg-card text-card-foreground shadow-sm" : "text-muted-foreground"}`}
        >
          {x.label}
        </button>
      ))}
    </div>
  );

  if (vista === "vendors") {
    return (
      <div>
        {tabs}
        <VendorsPanel />
      </div>
    );
  }

  return (
    <div>
      {tabs}
      <div className="bg-card rounded-3xl p-3.5 border border-border mb-3">
        <p className="text-xs text-muted-foreground">
          Record each supplier purchase invoice here: it adds the quantity to inventory and updates the product's cost, feeding the P&L report's cost of goods sold.
        </p>
      </div>
      {!readOnly && <AddPillButton className={ADD_PILL_POS} aria-label="New purchase" onClick={() => { reset(); setShow(true); }} />}

      {comprasOrdenadas.length ? (
        <div className="bg-card border border-border rounded-3xl overflow-hidden">
          {visible.map((c, i) => (
            <div
              key={c.id}
              onClick={() => setDetalle(c)}
              className={`grid grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-secondary/30 ${i > 0 ? "border-t border-border" : ""}`}
            >
              <div className="shrink-0">
                <div className="text-xs font-mono font-semibold text-[#a3814e] whitespace-nowrap">#{String(c.num).padStart(4, "0")}</div>
                <div className="text-[11px] text-muted-foreground whitespace-nowrap">{fdate(c.fecha)}</div>
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-card-foreground truncate tracking-tight">{c.proveedor}</div>
                <div className="text-[11px] text-muted-foreground truncate">{c.lineas.length} product(s)</div>
              </div>
              <div className="text-sm font-bold text-card-foreground tabular-nums shrink-0">{fmt(c.total)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-card rounded-3xl p-3.5 border border-border">
          <Empty text="No purchases recorded yet. Tap + to add one." />
        </div>
      )}
      <LoadMoreButton hasMore={hasMore} remaining={remaining} onClick={loadMore} />

      {show && (
        <Modal title="New Purchase" onClose={() => setShow(false)}>
          <Row2>
            <Field label="Vendor">
              <select value={vendorSel} onChange={(e) => setVendorSel(e.target.value)} className="h-[46px] w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring">
                <option value="">Choose…</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>{v.nombre}</option>
                ))}
                <option value="__new__">＋ New vendor…</option>
              </select>
              {vendorSel === "__new__" && (
                <input value={proveedor} onChange={(e) => setProveedor(e.target.value)} placeholder="New vendor name" autoFocus className="mt-2 w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
              )}
            </Field>
            <Field label="Date">
              <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} className="h-[46px] w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
            </Field>
          </Row2>
          <Field label="Supplier invoice # (optional)">
            <input value={numFacturaProveedor} onChange={(e) => setNumFacturaProveedor(e.target.value)} placeholder="Reference number on their invoice" className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
          </Field>

          <Field label="Products">
            <div className="relative">
              <input
                value={prodSearch}
                onChange={(e) => { setProdSearch(e.target.value); setProdOpen(true); }}
                onFocus={() => setProdOpen(true)}
                onBlur={() => setTimeout(() => setProdOpen(false), 200)}
                placeholder="Search product by name, SKU or barcode..."
                autoComplete="off"
                className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
              />
              {prodOpen && sugeridos.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg overflow-hidden max-h-56 overflow-y-auto">
                  {sugeridos.map((p) => (
                    <button key={p.id} onMouseDown={() => agregarProducto(p)} className="w-full text-left px-3 py-2 hover:bg-muted border-b border-border last:border-0">
                      <div className="text-sm font-medium text-card-foreground uppercase">{p.nom}</div>
                      <div className="text-xs text-muted-foreground">{p.sku ? `SKU: ${p.sku} · ` : ""}current cost {fmt(p.costo)}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Field>

          {lineas.length > 0 && (
            <div className="border border-border rounded-3xl overflow-hidden mb-3">
              {lineas.map((l) => (
                <div key={l.prodId} className="flex items-center gap-2 px-3 py-2.5 border-b border-border last:border-b-0">
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-card-foreground uppercase break-words leading-tight">{l.prodNom}</div>
                    {l.sku && <div className="text-[10px] font-mono text-muted-foreground">{l.sku}</div>}
                  </div>
                  <div className="w-16 shrink-0">
                    <label className="text-[9px] font-bold uppercase text-muted-foreground">Qty</label>
                    <input type="number" inputMode="numeric" min="0" value={l.qty || ""} onChange={(e) => setLineaQty(l.prodId, parseInt(e.target.value) || 0)} className="w-full px-2 py-1.5 rounded-lg border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
                  </div>
                  <div className="w-20 shrink-0">
                    <label className="text-[9px] font-bold uppercase text-muted-foreground">Cost</label>
                    <MoneyInput value={l.costoUnitario} onChange={(n) => setLineaCosto(l.prodId, n)} className="w-full px-2 py-1.5 rounded-lg border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
                  </div>
                  <button onClick={() => quitarLinea(l.prodId)} className="text-muted-foreground hover:text-destructive text-lg leading-none px-1 shrink-0">×</button>
                </div>
              ))}
            </div>
          )}

          <Field label="Note (optional)">
            <input value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Reference, delivery details..." className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
          </Field>

          <Field label="Supporting document (optional)">
            <p className="text-[11px] text-muted-foreground mb-1.5 -mt-1">Photo, PDF or Excel of the supplier's invoice — proof of what was ordered and billed.</p>
            {comprobante ? (
              <div className="flex items-center gap-2.5 border border-border rounded-xl p-2.5">
                {comprobante.startsWith("data:image/") ? (
                  <img src={comprobante} alt="Supporting document" className="w-12 h-12 rounded-lg object-cover border border-border shrink-0" />
                ) : (
                  <div className="w-12 h-12 rounded-lg bg-muted flex items-center justify-center text-xl shrink-0" aria-hidden="true">
                    {comprobante.startsWith("data:application/pdf") ? "📕" : "📊"}
                  </div>
                )}
                <div className="flex-1 min-w-0 text-xs font-medium text-card-foreground truncate">{comprobanteNombre}</div>
                <a href={comprobante} target="_blank" rel="noreferrer" download={comprobanteNombre} className="text-xs font-bold text-primary shrink-0">View</a>
                <button onClick={() => { setComprobante(null); setComprobanteNombre(""); }} className="text-muted-foreground hover:text-destructive text-lg leading-none px-1 shrink-0">×</button>
              </div>
            ) : (
              <label className="flex items-center justify-center gap-2 px-3 py-3 rounded-xl border border-dashed border-border text-sm text-muted-foreground cursor-pointer">
                {subiendoComprobante ? "Uploading..." : "📎 Upload photo, PDF or Excel"}
                <input
                  type="file"
                  accept="image/*,application/pdf,.pdf,.xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  disabled={subiendoComprobante}
                  onChange={(e) => handleComprobanteUpload(e.target.files?.[0])}
                />
              </label>
            )}
          </Field>

          {lineas.length > 0 && (
            <div className="flex items-center justify-between bg-primary/10 rounded-xl px-4 py-2.5 mb-3">
              <span className="text-sm font-bold text-card-foreground">Total</span>
              <span className="text-lg font-black text-primary">{fmt(total)}</span>
            </div>
          )}

          <button
            disabled={saving || subiendoComprobante}
            onClick={handleSave}
            className={`w-full px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
          >
            {saving ? "Saving..." : "Save Purchase"}
          </button>
        </Modal>
      )}

      {detalle && (
        <Modal title={`Purchase #${String(detalle.num).padStart(4, "0")}`} onClose={() => setDetalle(null)}>
          <div className="text-sm text-card-foreground font-semibold">{detalle.proveedor}</div>
          <div className="text-xs text-muted-foreground mb-1">{fdate(detalle.fecha)}{detalle.num_factura_proveedor ? ` · Ref: ${detalle.num_factura_proveedor}` : ""}</div>
          {detalle.nota && <div className="text-xs text-muted-foreground italic mb-2">"{detalle.nota}"</div>}
          <div className="border border-border rounded-3xl overflow-hidden mt-2 mb-3">
            {detalle.lineas.map((l, i) => (
              <div key={i} className={`flex items-center justify-between px-3 py-2 ${i > 0 ? "border-t border-border" : ""}`}>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-card-foreground uppercase break-words">{l.prodNom}</div>
                  <div className="text-[10px] font-mono text-muted-foreground">{l.sku} · qty {l.qty}</div>
                </div>
                <div className="text-sm font-bold text-card-foreground shrink-0">{fmt(l.costoUnitario * l.qty)}</div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between px-1 mb-4">
            <span className="text-sm font-bold text-card-foreground">Total</span>
            <span className="text-lg font-black text-primary">{fmt(detalle.total)}</span>
          </div>

          {detalle.comprobante && (
            <div className="mb-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">Supporting document</div>
              <div className="flex items-center gap-2.5 border border-border rounded-xl p-2.5">
                {detalle.comprobante.startsWith("data:image/") ? (
                  <a href={detalle.comprobante} target="_blank" rel="noreferrer">
                    <img src={detalle.comprobante} alt="Supporting document" className="w-12 h-12 rounded-lg object-cover border border-border shrink-0" />
                  </a>
                ) : (
                  <div className="w-12 h-12 rounded-lg bg-muted flex items-center justify-center text-xl shrink-0" aria-hidden="true">
                    {detalle.comprobante.startsWith("data:application/pdf") ? "📕" : "📊"}
                  </div>
                )}
                <div className="flex-1 min-w-0 text-xs font-medium text-card-foreground truncate">{detalle.comprobante_nombre || "Document"}</div>
                <a href={detalle.comprobante} target="_blank" rel="noreferrer" download={detalle.comprobante_nombre || undefined} className="text-xs font-bold text-primary shrink-0">View</a>
              </div>
            </div>
          )}

          {!readOnly && (
            <button onClick={() => handleDelete(detalle)} className={`w-full px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_DESTRUCTIVE}`}>
              Delete Purchase
            </button>
          )}
        </Modal>
      )}
    </div>
  );
};

// ------------------------------
// P&L Report
// ------------------------------
// Comprime la foto del comprobante de pago (recibo/transferencia) a un
// data URL manejable, mismo patron que las fotos de producto/cliente.
const compressComprobante = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const MAX_W = 1000;
        const scale = Math.min(1, MAX_W / img.width);
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("no ctx"));
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let out = canvas.toDataURL("image/jpeg", 0.75);
        if (out.length > 500000) out = canvas.toDataURL("image/jpeg", 0.55);
        resolve(out);
      };
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

const primerDiaMes = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;

// vistaInicial (2026-08-01): el hub de Reports tiene un cuadro para el Income
// Statement y otro para el Cash Flow, y cada uno abre este mismo reporte ya
// parado en su pestaña.
const PLReport = ({ vistaInicial = "income" }: { vistaInicial?: "income" | "cash" }) => {
  const { facturas, productos, gastos, compras, clientes, vendedores, addGasto, updateGasto, deleteGasto, readOnly } = useData();
  const { t: tPl } = useLang();
  const [vista, setVista] = useState<"income" | "cash">(vistaInicial);
  const [showTaxPackage, setShowTaxPackage] = useState(false);
  const [desde, setDesde] = useState(primerDiaMes());
  const [hasta, setHasta] = useState(today());
  const [showGastoForm, setShowGastoForm] = useState(false);
  const [editGastoId, setEditGastoId] = useState<string | null>(null);
  const [gCategoria, setGCategoria] = useState<string>(CATEGORIAS_GASTO[0]);
  const [gDescripcion, setGDescripcion] = useState("");
  const [gMonto, setGMonto] = useState("");
  const [gFecha, setGFecha] = useState(today());
  const [gPagado, setGPagado] = useState(false);
  const [gFechaPago, setGFechaPago] = useState(today());
  const [gComprobante, setGComprobante] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [filtroGastos, setFiltroGastos] = useState<"all" | "pending" | "paid">("all");

  const aplicarPreset = (p: "month" | "lastMonth" | "quarter" | "year") => {
    const now = new Date();
    if (p === "month") { setDesde(primerDiaMes(now)); setHasta(today()); }
    else if (p === "lastMonth") {
      const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const lastDay = new Date(now.getFullYear(), now.getMonth(), 0);
      setDesde(primerDiaMes(lm));
      setHasta(`${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, "0")}-${String(lastDay.getDate()).padStart(2, "0")}`);
    } else if (p === "quarter") {
      const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
      setDesde(primerDiaMes(new Date(now.getFullYear(), qStartMonth, 1)));
      setHasta(today());
    } else {
      setDesde(`${now.getFullYear()}-01-01`);
      setHasta(today());
    }
  };

  // Mapas de costo actual por producto: por sku+almacen (preferido) y por
  // nombre (respaldo) — las lineas de factura no guardan prodId.
  const { costoPorSku, costoPorNom } = useMemo(() => {
    const bySku: Record<string, number> = {};
    const byNom: Record<string, number> = {};
    for (const p of productos) {
      if (p.sku) bySku[`${p.sku.trim().toLowerCase()}|${p.almacen || "palmhills"}`] = Number(p.costo) || 0;
      byNom[p.nom] = Number(p.costo) || 0;
    }
    return { costoPorSku: bySku, costoPorNom: byNom };
  }, [productos]);

  const costoDeLinea = (l: { sku?: string; prodNom: string; almacen?: string }) => {
    const key = `${(l.sku || "").trim().toLowerCase()}|${l.almacen || "palmhills"}`;
    return costoPorSku[key] ?? costoPorNom[l.prodNom] ?? 0;
  };

  const enRango = (fecha: string) => fecha >= desde && fecha <= hasta;

  const { cashCollected, invoiced, cogs } = useMemo(() => {
    let cash = 0, inv = 0, cogsTotal = 0;
    for (const f of facturas) {
      for (const pago of f.pagos || []) {
        if (enRango(pago.fecha)) cash += Number(pago.monto) || 0;
      }
      if (enRango(f.fecha)) {
        inv += Number(f.total) || 0;
        for (const l of f.lineas || []) {
          cogsTotal += Number(l.qty || 0) * costoDeLinea(l);
        }
      }
    }
    return { cashCollected: cash, invoiced: inv, cogs: cogsTotal };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facturas, desde, hasta, costoPorSku, costoPorNom]);

  const grossProfit = invoiced - cogs;

  const outstandingReceivables = useMemo(
    () =>
      facturas
        .filter((f) => f.estado === "Pending" || f.estado === "Partially Paid")
        .reduce((acc, f) => acc + (Number(f.total) - (f.pagos || []).reduce((a, p) => a + Number(p.monto || 0), 0)), 0),
    [facturas]
  );

  // Clientes (por nombre, asi es como se guardan en facturas.cli) de cada vendedor
  const nombresPorVendedorPL = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const c of clientes) {
      if (!c.vendedor_id) continue;
      if (!m.has(c.vendedor_id)) m.set(c.vendedor_id, new Set());
      m.get(c.vendedor_id)!.add(c.nom);
    }
    return m;
  }, [clientes]);

  // Comision de vendedores: se resta en el Income Statement (accrual, sobre
  // venta facturada) porque es un gasto ya incurrido este periodo, se le haya
  // pagado o no al vendedor todavia -- mismo criterio que "Expenses incurred".
  // En Cash Flow NO se resta automaticamente (no sabemos si ya se le pago al
  // vendedor); se muestra solo como referencia, igual que Outstanding
  // Receivables. El pago real al vendedor se registra como Gasto normal
  // cuando ocurre, y ahi si cuenta como salida de caja.
  const comisiones = useMemo(() => {
    let venta = 0, cobro = 0;
    for (const v of vendedores) {
      const nombres = nombresPorVendedorPL.get(v.id) || new Set<string>();
      let ventaVendedor = 0, cobroVendedor = 0;
      for (const f of facturas) {
        if (!nombres.has(f.cli)) continue;
        if (enRango(f.fecha)) ventaVendedor += Number(f.total) || 0;
        for (const p of f.pagos || []) {
          if (enRango(p.fecha)) cobroVendedor += Number(p.monto) || 0;
        }
      }
      if (v.base_comision === "venta" || v.base_comision === "ambas") venta += ventaVendedor * (v.comision_venta_pct / 100);
      if (v.base_comision === "cobros" || v.base_comision === "ambas") cobro += cobroVendedor * (v.comision_cobro_pct / 100);
    }
    return { venta, cobro };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendedores, nombresPorVendedorPL, facturas, desde, hasta]);

  // --- Income Statement (accrual): gastos cuentan cuando se INCURREN
  // (fecha), se hayan pagado o no — asi funciona un P&L de verdad (principio
  // de devengado/matching). Distinto del Cash Flow de abajo a proposito.
  const gastosIncurridosPeriodo = useMemo(
    () => gastos.filter((g) => enRango(g.fecha)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gastos, desde, hasta]
  );
  const gastosIncurridosPorCategoria = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of gastosIncurridosPeriodo) map.set(g.categoria, (map.get(g.categoria) || 0) + Number(g.monto));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [gastosIncurridosPeriodo]);
  const totalGastosIncurridos = gastosIncurridosPeriodo.reduce((a, g) => a + Number(g.monto), 0);
  const netIncomeAccrual = grossProfit - totalGastosIncurridos - comisiones.venta;

  // --- Cash Flow: solo lo que realmente entro y salio de caja en el
  // periodo. Los gastos cuentan por fecha_pago (no fecha) y las compras de
  // inventario a proveedores SI se reflejan aqui (aunque no sean un gasto
  // del P&L todavia, porque el inventario que compraste no se vendio) —
  // esto es lo que faltaba: comprar mercancia es salida de caja real.
  const gastosPagadosPeriodo = useMemo(
    () => gastos.filter((g) => g.pagado && g.fecha_pago && enRango(g.fecha_pago)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gastos, desde, hasta]
  );
  const gastosPorCategoria = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of gastosPagadosPeriodo) map.set(g.categoria, (map.get(g.categoria) || 0) + Number(g.monto));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [gastosPagadosPeriodo]);
  const totalGastosPagados = gastosPagadosPeriodo.reduce((a, g) => a + Number(g.monto), 0);

  const comprasPeriodo = useMemo(
    () => compras.filter((c) => enRango(c.fecha)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compras, desde, hasta]
  );
  const totalCompras = comprasPeriodo.reduce((a, c) => a + Number(c.total), 0);

  const totalCashOut = totalCompras + totalGastosPagados;
  const netCashFlow = cashCollected - totalCashOut;

  const gastosOrdenados = useMemo(
    () =>
      [...gastos]
        .filter((g) => (filtroGastos === "all" ? true : filtroGastos === "paid" ? g.pagado : !g.pagado))
        .sort((a, b) => (b.pagado ? b.fecha_pago || b.fecha : b.fecha).localeCompare(a.pagado ? a.fecha_pago || a.fecha : a.fecha)),
    [gastos, filtroGastos]
  );

  const resetGastoForm = () => {
    setEditGastoId(null);
    setGCategoria(CATEGORIAS_GASTO[0]);
    setGDescripcion("");
    setGMonto("");
    setGFecha(today());
    setGPagado(false);
    setGFechaPago(today());
    setGComprobante(null);
  };

  const openNewGasto = () => {
    resetGastoForm();
    setShowGastoForm(true);
  };

  const openEditGasto = (g: Gasto) => {
    setEditGastoId(g.id);
    setGCategoria(g.categoria);
    setGDescripcion(g.descripcion || "");
    setGMonto(String(g.monto));
    setGFecha(g.fecha);
    setGPagado(g.pagado);
    setGFechaPago(g.fecha_pago || today());
    setGComprobante(g.comprobante || null);
    setShowGastoForm(true);
  };

  const handleComprobanteUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      setGComprobante(await compressComprobante(file));
    } catch {
      alert("Could not process that image");
    }
  };

  const handleSaveGasto = async () => {
    if (saving) return;
    const monto = parseFloat(gMonto);
    if (!monto || monto <= 0) { alert("Enter a valid amount"); return; }
    if (!gFecha) { alert("Select a date"); return; }
    if (gPagado && !gFechaPago) { alert("Select the payment date"); return; }
    setSaving(true);
    try {
      const payload = {
        categoria: gCategoria,
        descripcion: gDescripcion,
        monto,
        fecha: gFecha,
        pagado: gPagado,
        fecha_pago: gPagado ? gFechaPago : null,
        comprobante: gPagado ? gComprobante : null,
      };
      if (editGastoId) await updateGasto(editGastoId, payload);
      else await addGasto(payload);
      resetGastoForm();
      setShowGastoForm(false);
    } catch (err) {
      alert("Error saving: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGasto = async (id: string) => {
    if (!confirm("Delete this expense?")) return;
    try {
      await deleteGasto(id);
      setShowGastoForm(false);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  const Linea = ({ label, value, sub, bold, tint }: { label: string; value: number; sub?: string; bold?: boolean; tint?: "primary" | "destructive" | "muted" }) => (
    <div className="flex items-center justify-between py-1.5">
      <div>
        <div className={`text-sm ${bold ? "font-bold text-card-foreground" : "text-muted-foreground"}`}>{label}</div>
        {sub && <div className="text-[10px] text-muted-foreground/70">{sub}</div>}
      </div>
      <div
        className={`tabular-nums ${bold ? "text-lg font-black" : "text-sm font-semibold"} ${
          tint === "primary" ? "text-primary" : tint === "destructive" ? "text-destructive" : "text-card-foreground"
        }`}
      >
        {fmt(value)}
      </div>
    </div>
  );

  return (
    <div>
      {/* Selector de periodo */}
      <div className="bg-card rounded-3xl p-3.5 border border-border mb-3">
        <div className="flex gap-1.5 mb-3 flex-wrap">
          {[
            { id: "month", label: "This Month" },
            { id: "lastMonth", label: "Last Month" },
            { id: "quarter", label: "This Quarter" },
            { id: "year", label: "This Year" },
          ].map((p) => (
            <button key={p.id} onClick={() => aplicarPreset(p.id as "month" | "lastMonth" | "quarter" | "year")} className="px-3 py-1.5 rounded-full text-xs font-bold bg-muted text-muted-foreground">
              {p.label}
            </button>
          ))}
        </div>
        <Row2>
          <Field label="From">
            <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
          </Field>
          <Field label="To">
            <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
          </Field>
        </Row2>
      </div>

      {/* Toggle: dos reportes separados, cada uno con su propia logica */}
      <div className="flex items-center justify-between mb-3 gap-2">
        <div className="inline-flex bg-white/40 border border-white/60 rounded-full p-1 shadow-sm gap-0.5">
          <button onClick={() => setVista("income")} className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${vista === "income" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
            {tPl("Income Statement")}
          </button>
          <button onClick={() => setVista("cash")} className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${vista === "cash" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground"}`}>
            {tPl("Cash Flow")}
          </button>
        </div>
        {/* Tax Package (2026-07-27): paquete trimestral/anual para el contador */}
        <button
          onClick={() => setShowTaxPackage(true)}
          className="shrink-0 px-3 py-1.5 rounded-full text-xs font-bold text-white shadow-sm active:scale-95 transition-transform"
          style={{ background: "#b09060" }}
        >
          🧾 {tPl("Tax Package")}
        </button>
      </div>

      {vista === "income" ? (
        <div className="bg-card rounded-3xl p-4 border border-border mb-3">
          <p className="text-[11px] text-muted-foreground mb-2 leading-snug">
            Your regular P&amp;L: what you sold and what it cost, regardless of whether cash has moved yet.
          </p>
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1">Revenue</div>
          <Linea label="Invoiced" value={invoiced} sub="Total billed in this period" bold tint="primary" />
          <div className="h-px bg-border my-2" />
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1">Cost of Goods Sold</div>
          <Linea label="COGS" value={cogs} sub="Invoiced lines × current product cost" />
          <Linea label="Gross Profit" value={grossProfit} bold tint={grossProfit >= 0 ? "primary" : "destructive"} />
          <div className="h-px bg-border my-2" />
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1">Operating Expenses</div>
          <Linea label="Expenses incurred" value={totalGastosIncurridos} sub="Billed in this period, paid or not" tint="destructive" />
          {gastosIncurridosPorCategoria.length > 0 && (
            <div className="mt-1 mb-2 pl-2 border-l-2 border-border space-y-0.5">
              {gastosIncurridosPorCategoria.map(([cat, monto]) => (
                <div key={cat} className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{cat}</span>
                  <span className="tabular-nums">{fmt(monto)}</span>
                </div>
              ))}
            </div>
          )}
          <Linea label="Sales commissions" value={comisiones.venta} sub="Earned on invoiced sales this period — see Salespeople" tint="destructive" />
          <div className="h-px bg-border my-2" />
          <Linea label="Net Income" value={netIncomeAccrual} sub="Gross Profit − Expenses incurred − Sales commissions" bold tint={netIncomeAccrual >= 0 ? "primary" : "destructive"} />
        </div>
      ) : (
        <div className="bg-card rounded-3xl p-4 border border-border mb-3">
          <p className="text-[11px] text-muted-foreground mb-2 leading-snug">
            What actually moved in and out of the bank in this period — including inventory purchases, which are NOT an expense on the Income Statement (that only happens when the stock sells) but ARE real cash out today.
          </p>
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1">Cash In</div>
          <Linea label="Cash Collected" value={cashCollected} sub="Payments received in this period" bold tint="primary" />
          <div className="h-px bg-border my-2" />
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-1">Cash Out</div>
          <Linea label="Inventory Purchases" value={totalCompras} sub={`${comprasPeriodo.length} purchase(s) — see Purchases tab`} tint="destructive" />
          <Linea label="Expenses Paid" value={totalGastosPagados} sub="Only expenses actually paid in this period" tint="destructive" />
          {gastosPorCategoria.length > 0 && (
            <div className="mt-1 mb-2 pl-2 border-l-2 border-border space-y-0.5">
              {gastosPorCategoria.map(([cat, monto]) => (
                <div key={cat} className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{cat}</span>
                  <span className="tabular-nums">{fmt(monto)}</span>
                </div>
              ))}
            </div>
          )}
          <Linea label="Total Cash Out" value={totalCashOut} />
          <div className="h-px bg-border my-2" />
          <Linea label="Net Cash Flow" value={netCashFlow} sub="Cash Collected − Total Cash Out" bold tint={netCashFlow >= 0 ? "primary" : "destructive"} />
          <div className="h-px bg-border my-2" />
          <Linea label="Outstanding Receivables" value={outstandingReceivables} sub="Not yet collected, as of today — see Aging Report" />
          <Linea label="Commissions owed (on collections)" value={comisiones.cobro} sub="Not deducted above — record it as a paid Expense once you actually pay the salesperson" />
        </div>
      )}

      {/* Gastos */}
      <div className="bg-card rounded-3xl p-3.5 border border-border">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm font-bold text-card-foreground">Expenses</span>
          {!readOnly && (
            <button onClick={openNewGasto} className={`px-3 py-1.5 rounded-full text-xs font-bold ${GLASS_BTN_PRIMARY}`}>
              + Add Expense
            </button>
          )}
        </div>
        <div className="flex gap-1.5 mb-2">
          {(["all", "pending", "paid"] as const).map((f) => (
            <button key={f} onClick={() => setFiltroGastos(f)} className={`px-3 py-1 rounded-full text-xs font-bold ${filtroGastos === f ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
              {f === "all" ? "All" : f === "pending" ? "Pending" : "Paid"}
            </button>
          ))}
        </div>
        {gastosOrdenados.length ? (
          <div className="border border-border rounded-xl overflow-hidden">
            {gastosOrdenados.map((g, i) => (
              <div
                key={g.id}
                onClick={() => openEditGasto(g)}
                className={`flex items-center justify-between gap-2 px-3 py-2.5 cursor-pointer hover:bg-secondary/30 ${i > 0 ? "border-t border-border" : ""}`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-card-foreground truncate">{g.categoria}</div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    {g.pagado ? `Paid ${fdate(g.fecha_pago || g.fecha)}` : `Due ${fdate(g.fecha)}`}
                    {g.descripcion ? ` · ${g.descripcion}` : ""}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-0.5 shrink-0">
                  <span className="text-sm font-bold text-card-foreground tabular-nums">{fmt(g.monto)}</span>
                  <Badge e={g.pagado ? "Paid" : "Pending"} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Empty text="No expenses recorded." />
        )}
      </div>

      {showGastoForm && (
        <Modal title={editGastoId ? "Edit Expense" : "New Expense"} onClose={() => setShowGastoForm(false)}>
          <Field label="Category">
            <select value={gCategoria} onChange={(e) => setGCategoria(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring">
              {CATEGORIAS_GASTO.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Row2>
            <Field label="Amount ($)">
              <MoneyInput value={Number(gMonto) || 0} onChange={(n) => setGMonto(String(n))} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
            </Field>
            <Field label="Date">
              <input type="date" value={gFecha} onChange={(e) => setGFecha(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
            </Field>
          </Row2>
          <Field label="Note (optional)">
            <input value={gDescripcion} onChange={(e) => setGDescripcion(e.target.value)} placeholder="Details..." className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
          </Field>

          <div className="flex items-center justify-between bg-muted rounded-xl px-3.5 py-2.5 mb-3">
            <div>
              <div className="text-sm font-semibold text-card-foreground">Already paid</div>
              <div className="text-[11px] text-muted-foreground">Only paid expenses count in the P&L</div>
            </div>
            <Switch checked={gPagado} onCheckedChange={setGPagado} />
          </div>

          {gPagado && (
            <>
              <Field label="Payment date">
                <input type="date" value={gFechaPago} onChange={(e) => setGFechaPago(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring" />
              </Field>
              <Field label="Proof of payment (optional)">
                {gComprobante ? (
                  <div className="relative">
                    <img src={gComprobante} alt="Proof of payment" className="w-full max-h-48 object-contain rounded-xl border border-border bg-white" />
                    <button onClick={() => setGComprobante(null)} className="absolute top-2 right-2 bg-black/60 text-white rounded-full w-7 h-7 flex items-center justify-center text-sm">×</button>
                  </div>
                ) : (
                  <label className="flex items-center justify-center gap-2 px-3 py-3 rounded-xl border border-dashed border-border text-sm text-muted-foreground cursor-pointer">
                    📎 Upload receipt photo
                    <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handleComprobanteUpload(e.target.files?.[0])} />
                  </label>
                )}
              </Field>
            </>
          )}

          <div className="flex gap-2.5 mt-3.5">
            {editGastoId && !readOnly && (
              <button onClick={() => handleDeleteGasto(editGastoId)} className={`px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_DESTRUCTIVE}`}>
                Delete
              </button>
            )}
            <button onClick={() => setShowGastoForm(false)} className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}>
              Cancel
            </button>
            <button disabled={saving} onClick={handleSaveGasto} className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </Modal>
      )}

      {showTaxPackage && <TaxPackageModal onClose={() => setShowTaxPackage(false)} />}
    </div>
  );
};

// ------------------------------
// Main App
// ------------------------------
// ══════════════════════════════════════════════════════════════════
// Payroll (2026-07-27): conecta la tabla `empleados` (existia huerfana en
// Supabase desde el inicio) + historial en `pagos_nomina`. Cada pago de
// Run Payroll registra ademas un Gasto categoria "Payroll" (pagado) — asi
// fluye al P&L y al Cash Flow por el mecanismo existente sin logica nueva.
// Las comisiones de VENTA siguen siendo territorio del reporte Salespeople;
// un empleado tipo "commission" se paga con monto manual aqui.
// ══════════════════════════════════════════════════════════════════
const TIPO_PAGO_LABEL: Record<string, string> = { hourly: "Hourly", salary: "Salary", commission: "Commission" };
const PERIODO_LABEL: Record<string, string> = { weekly: "Weekly", biweekly: "Biweekly", monthly: "Monthly" };

const NominaModal = ({ onClose }: { onClose: () => void }) => {
  const { addGasto, readOnly } = useData();
  const { t } = useLang();
  const supabase = useMemo(() => createClient(), []);
  const [empleados, setEmpleados] = useState<Empleado[]>([]);
  const [pagos, setPagos] = useState<PagoNomina[]>([]);
  const [cargando, setCargando] = useState(true);

  const cargar = async () => {
    const [emps, pgs] = await Promise.all([
      supabase.from("empleados").select("*").order("created_at"),
      supabase.from("pagos_nomina").select("*").order("fecha_pago", { ascending: false }).limit(100),
    ]);
    setEmpleados((emps.data as Empleado[]) || []);
    setPagos((pgs.data as PagoNomina[]) || []);
    setCargando(false);
  };
  useEffect(() => {
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Form de empleado ──
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [fNom, setFNom] = useState("");
  const [fPuesto, setFPuesto] = useState("");
  const [fTipo, setFTipo] = useState<"hourly" | "salary" | "commission">("hourly");
  const [fSal, setFSal] = useState(0);
  const [fDed, setFDed] = useState(0);
  const [fPeriodo, setFPeriodo] = useState<"weekly" | "biweekly" | "monthly">("weekly");
  const [fActivo, setFActivo] = useState(true);
  const [guardando, setGuardando] = useState(false);

  const abrirNuevo = () => {
    setEditId(null);
    setFNom("");
    setFPuesto("");
    setFTipo("hourly");
    setFSal(0);
    setFDed(0);
    setFPeriodo("weekly");
    setFActivo(true);
    setShowForm(true);
  };
  const abrirEdit = (e: Empleado) => {
    setEditId(e.id);
    setFNom(e.nom);
    setFPuesto(e.puesto || "");
    setFTipo(e.tipo_pago || "salary");
    setFSal(Number(e.sal) || 0);
    setFDed(Number(e.ded) || 0);
    setFPeriodo(e.periodo || "weekly");
    setFActivo(e.estado === "Active");
    setShowForm(true);
  };
  const guardarEmpleado = async () => {
    if (!fNom.trim() || guardando) return;
    setGuardando(true);
    const payload = {
      nom: fNom.trim(),
      puesto: fPuesto.trim() || null,
      tipo_pago: fTipo,
      sal: fSal,
      ded: fDed,
      periodo: fPeriodo,
      estado: fActivo ? "Active" : "Inactive",
    };
    const q = editId
      ? supabase.from("empleados").update(payload).eq("id", editId)
      : supabase.from("empleados").insert(payload);
    const { error } = await q;
    setGuardando(false);
    if (error) {
      alert("Error: " + error.message);
      return;
    }
    setShowForm(false);
    cargar();
  };
  const borrarEmpleado = async (id: string) => {
    if (!confirm(t("Delete this employee?"))) return;
    const { error } = await supabase.from("empleados").delete().eq("id", id);
    if (error) alert("Error: " + error.message);
    else cargar();
  };

  // ── Run payroll ──
  const hoy = today();
  const hace6 = (() => {
    const d = new Date();
    d.setDate(d.getDate() - 6);
    return d.toISOString().slice(0, 10);
  })();
  const [rDesde, setRDesde] = useState(hace6);
  const [rHasta, setRHasta] = useState(hoy);
  const [horas, setHoras] = useState<Record<string, number>>({});
  const [montosManual, setMontosManual] = useState<Record<string, number | undefined>>({});
  const [corriendo, setCorriendo] = useState(false);

  const activos = empleados.filter((e) => e.estado === "Active");
  const montoDe = (e: Empleado) => {
    if (montosManual[e.id] !== undefined) return montosManual[e.id]!;
    if (e.tipo_pago === "hourly") return Math.max(0, (horas[e.id] ?? 40) * Number(e.sal) - Number(e.ded));
    if (e.tipo_pago === "salary") return Math.max(0, Number(e.sal) - Number(e.ded));
    return 0; // commission: monto manual
  };
  const totalRun = activos.reduce((a, e) => a + montoDe(e), 0);

  const runPayroll = async () => {
    const conMonto = activos.map((e) => ({ e, monto: montoDe(e) })).filter((x) => x.monto > 0);
    if (!conMonto.length || corriendo) return;
    if (!confirm(`${t("Run payroll")}: ${fmt(totalRun)}?`)) return;
    setCorriendo(true);
    try {
      for (const { e, monto } of conMonto) {
        const detalle =
          e.tipo_pago === "hourly"
            ? `${horas[e.id] ?? 40}h × ${fmt(Number(e.sal))}`
            : t(TIPO_PAGO_LABEL[e.tipo_pago] || "Salary");
        const { error } = await supabase.from("pagos_nomina").insert({
          empleado_id: e.id,
          empleado_nom: e.nom,
          desde: rDesde,
          hasta: rHasta,
          detalle,
          monto,
          fecha_pago: hoy,
        });
        if (error) throw error;
        await addGasto({
          categoria: "Payroll",
          descripcion: `${e.nom} · ${fdate(rDesde)}–${fdate(rHasta)}`,
          monto,
          fecha: hoy,
          pagado: true,
          fecha_pago: hoy,
        });
      }
      alert(t("Payroll registered"));
      setMontosManual({});
      await cargar();
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setCorriendo(false);
    }
  };

  const yearStart = `${new Date().getFullYear()}-01-01`;
  const totalYear = pagos.filter((p) => p.fecha_pago >= yearStart).reduce((a, p) => a + Number(p.monto), 0);

  const inputCls =
    "w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring";

  return (
    <Modal title={`💵 ${t("Payroll")}`} onClose={onClose}>
      {cargando ? (
        <Empty text="..." />
      ) : showForm ? (
        <>
          <Field label={t("Name")}>
            <input value={fNom} onChange={(e) => setFNom(e.target.value)} className={inputCls} autoFocus />
          </Field>
          <Field label={t("Position")}>
            <input value={fPuesto} onChange={(e) => setFPuesto(e.target.value)} className={inputCls} />
          </Field>
          <Field label={t("Pay type")}>
            <div className="flex gap-1.5">
              {(["hourly", "salary", "commission"] as const).map((tp) => (
                <button
                  key={tp}
                  onClick={() => setFTipo(tp)}
                  className={`flex-1 px-2 py-2 rounded-xl text-xs font-bold border transition-colors ${
                    fTipo === tp ? "bg-secondary text-secondary-foreground border-primary" : "bg-muted text-muted-foreground border-border"
                  }`}
                >
                  {t(TIPO_PAGO_LABEL[tp])}
                </button>
              ))}
            </div>
          </Field>
          {fTipo !== "commission" && (
            <Field label={`${t("Rate")} ($${fTipo === "hourly" ? ` ${t("per hour")}` : ""})`}>
              <MoneyInput value={fSal} onChange={setFSal} className={inputCls} />
            </Field>
          )}
          {fTipo === "salary" && (
            <Field label={t("Period")}>
              <div className="flex gap-1.5">
                {(["weekly", "biweekly", "monthly"] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setFPeriodo(p)}
                    className={`flex-1 px-2 py-2 rounded-xl text-xs font-bold border transition-colors ${
                      fPeriodo === p ? "bg-secondary text-secondary-foreground border-primary" : "bg-muted text-muted-foreground border-border"
                    }`}
                  >
                    {t(PERIODO_LABEL[p])}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {fTipo !== "commission" && (
            <Field label={t("Deductions")}>
              <MoneyInput value={fDed} onChange={setFDed} className={inputCls} />
            </Field>
          )}
          <Field label={t("Active")}>
            <Switch checked={fActivo} onCheckedChange={setFActivo} />
          </Field>
          <div className="flex gap-2.5 mt-1">
            <button onClick={() => setShowForm(false)} className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}>
              {t("Cancel")}
            </button>
            <button onClick={guardarEmpleado} disabled={guardando || !fNom.trim()} className={`flex-1 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}>
              {guardando ? "..." : t("Save")}
            </button>
          </div>
        </>
      ) : (
        <>
          {/* ── Empleados ── */}
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              {t("Employees")} · {empleados.length}
            </div>
            {!readOnly && (
              <button onClick={abrirNuevo} className="text-[11px] font-bold text-primary">
                ＋ {t("Add employee")}
              </button>
            )}
          </div>
          <div className="border border-border rounded-2xl overflow-hidden mb-4">
            {empleados.length === 0 ? (
              <Empty text="—" />
            ) : (
              empleados.map((e) => (
                <div key={e.id} className={`flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0 ${e.estado !== "Active" ? "opacity-50" : ""}`}>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-bold text-card-foreground">{e.nom}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {[e.puesto, t(TIPO_PAGO_LABEL[e.tipo_pago] || "Salary")].filter(Boolean).join(" · ")}
                      {e.tipo_pago !== "commission" && ` · ${fmt(Number(e.sal))}${e.tipo_pago === "hourly" ? "/h" : ` (${t(PERIODO_LABEL[e.periodo] || "Weekly").toLowerCase()})`}`}
                    </div>
                  </div>
                  {!readOnly && (
                    <>
                      <button onClick={() => abrirEdit(e)} className="text-[11px] font-bold text-primary px-2 py-1">
                        {t("Edit")}
                      </button>
                      <button onClick={() => borrarEmpleado(e.id)} className="text-[11px] font-bold text-red-600 px-1 py-1">
                        ✕
                      </button>
                    </>
                  )}
                </div>
              ))
            )}
          </div>

          {/* ── Run payroll ── */}
          {!readOnly && activos.length > 0 && (
            <>
              <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">{t("Run payroll")}</div>
              <div className="border border-border rounded-2xl p-3 mb-4">
                <div className="flex gap-2 mb-2.5">
                  <label className="flex-1 text-[10px] font-bold text-muted-foreground uppercase">
                    {t("From")}
                    <input type="date" value={rDesde} onChange={(e) => setRDesde(e.target.value)} className={`${inputCls} mt-1 font-normal normal-case`} />
                  </label>
                  <label className="flex-1 text-[10px] font-bold text-muted-foreground uppercase">
                    {t("To")}
                    <input type="date" value={rHasta} onChange={(e) => setRHasta(e.target.value)} className={`${inputCls} mt-1 font-normal normal-case`} />
                  </label>
                </div>
                {activos.map((e) => (
                  <div key={e.id} className="flex items-center gap-2 py-2 border-t border-border">
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-bold text-card-foreground">{e.nom}</div>
                      <div className="text-[9px] text-muted-foreground">{t(TIPO_PAGO_LABEL[e.tipo_pago] || "Salary")}</div>
                    </div>
                    {e.tipo_pago === "hourly" && (
                      <input
                        type="number"
                        inputMode="decimal"
                        value={horas[e.id] ?? 40}
                        onChange={(ev) => setHoras((prev) => ({ ...prev, [e.id]: Number(ev.target.value) || 0 }))}
                        className="w-16 px-2 py-1.5 rounded-lg border border-input bg-card text-card-foreground text-xs text-right outline-none"
                        title={t("Hours")}
                      />
                    )}
                    <MoneyInput
                      value={montoDe(e)}
                      onChange={(n) => setMontosManual((prev) => ({ ...prev, [e.id]: n }))}
                      className="w-24 px-2 py-1.5 rounded-lg border border-input bg-card text-card-foreground text-xs text-right font-bold outline-none"
                    />
                  </div>
                ))}
                <div className="flex items-center justify-between pt-2.5 border-t border-border mt-1">
                  <div className="text-xs font-bold text-card-foreground">{t("Total payroll")}</div>
                  <div className="text-base font-extrabold tabular-nums" style={{ color: "var(--primary)" }}>{fmt(totalRun)}</div>
                </div>
                <button
                  onClick={runPayroll}
                  disabled={corriendo || totalRun <= 0}
                  className={`w-full mt-2.5 px-4 py-2.5 rounded-full font-bold text-sm ${GLASS_BTN_PRIMARY} disabled:opacity-50`}
                >
                  {corriendo ? "..." : `${t("Run payroll")} · ${fmt(totalRun)}`}
                </button>
                <p className="text-[10px] text-muted-foreground text-center mt-2">
                  {t("Each payment is saved as a 'Payroll' expense in the P&L")} · {t("For sales commissions see the Salespeople report")}
                </p>
              </div>
            </>
          )}

          {/* ── Historial ── */}
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">{t("History")}</div>
            <div className="text-[10px] text-muted-foreground">
              {t("This year")}: <span className="font-bold tabular-nums">{fmt(totalYear)}</span>
            </div>
          </div>
          <div className="border border-border rounded-2xl overflow-hidden">
            {pagos.length === 0 ? (
              <Empty text={t("No payroll payments yet")} />
            ) : (
              pagos.slice(0, 15).map((p) => (
                <div key={p.id} className="flex items-center gap-2.5 px-3 py-2 border-b border-border last:border-b-0">
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-card-foreground">{p.empleado_nom}</div>
                    <div className="text-[9px] text-muted-foreground">
                      {fdate(p.desde)}–{fdate(p.hasta)}
                      {p.detalle ? ` · ${p.detalle}` : ""}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-extrabold tabular-nums text-card-foreground">{fmt(Number(p.monto))}</div>
                    <div className="text-[9px] text-muted-foreground">{fdate(p.fecha_pago)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </Modal>
  );
};

// ══════════════════════════════════════════════════════════════════
// Tax Package (2026-07-27): el paquete trimestral/anual para el contador.
// Reutiliza los mismos criterios del P&L (Income Statement accrual + Cash
// Flow) pero empaquetado por trimestre y exportable a Excel (3 hojas:
// resumen, detalle de gastos, cash flow). Boton en el tab P&L.
// ══════════════════════════════════════════════════════════════════
const TaxPackageModal = ({ onClose }: { onClose: () => void }) => {
  const { facturas, productos, gastos, compras, clientes, vendedores } = useData();
  const { t } = useLang();
  const nowY = new Date().getFullYear();
  const [year, setYear] = useState(nowY);
  const [rango, setRango] = useState<"Q1" | "Q2" | "Q3" | "Q4" | "year">(
    () => `Q${Math.floor(new Date().getMonth() / 3) + 1}` as "Q1" | "Q2" | "Q3" | "Q4"
  );
  const [exportando, setExportando] = useState(false);

  const { desde, hasta } = useMemo(() => {
    if (rango === "year") return { desde: `${year}-01-01`, hasta: `${year}-12-31` };
    const q = Number(rango[1]);
    const m0 = (q - 1) * 3;
    const last = new Date(year, m0 + 3, 0).getDate();
    return {
      desde: `${year}-${String(m0 + 1).padStart(2, "0")}-01`,
      hasta: `${year}-${String(m0 + 3).padStart(2, "0")}-${String(last).padStart(2, "0")}`,
    };
  }, [year, rango]);

  const calc = useMemo(() => {
    const enR = (f?: string | null) => !!f && f >= desde && f <= hasta;
    const bySku: Record<string, number> = {};
    const byNom: Record<string, number> = {};
    for (const p of productos) {
      if (p.sku) bySku[`${p.sku.trim().toLowerCase()}|${p.almacen || "palmhills"}`] = Number(p.costo) || 0;
      byNom[p.nom] = Number(p.costo) || 0;
    }
    let invoiced = 0,
      cogs = 0,
      cash = 0;
    for (const f of facturas) {
      for (const pago of f.pagos || []) if (enR(pago.fecha)) cash += Number(pago.monto) || 0;
      if (enR(f.fecha)) {
        invoiced += Number(f.total) || 0;
        for (const l of f.lineas || []) {
          const key = `${(l.sku || "").trim().toLowerCase()}|${l.almacen || "palmhills"}`;
          cogs += Number(l.qty || 0) * (bySku[key] ?? byNom[l.prodNom] ?? 0);
        }
      }
    }
    // Comision de venta (accrual) — mismo criterio que el Income Statement
    const nombresPorVendedor = new Map<string, Set<string>>();
    for (const c of clientes) {
      if (!c.vendedor_id) continue;
      if (!nombresPorVendedor.has(c.vendedor_id)) nombresPorVendedor.set(c.vendedor_id, new Set());
      nombresPorVendedor.get(c.vendedor_id)!.add(c.nom);
    }
    let comVenta = 0;
    for (const v of vendedores) {
      if (v.base_comision !== "venta" && v.base_comision !== "ambas") continue;
      const noms = nombresPorVendedor.get(v.id) || new Set<string>();
      let venta = 0;
      for (const f of facturas) if (noms.has(f.cli) && enR(f.fecha)) venta += Number(f.total) || 0;
      comVenta += venta * (v.comision_venta_pct / 100);
    }
    const gastosRango = gastos.filter((g) => enR(g.fecha));
    const porCategoria = new Map<string, number>();
    for (const g of gastosRango) porCategoria.set(g.categoria, (porCategoria.get(g.categoria) || 0) + Number(g.monto));
    const payroll = porCategoria.get("Payroll") || 0;
    const totalGastos = gastosRango.reduce((a, g) => a + Number(g.monto), 0);
    const otros = totalGastos - payroll;
    const gross = invoiced - cogs;
    const net = gross - totalGastos - comVenta;
    const comprasTotal = compras.filter((c) => enR(c.fecha)).reduce((a, c) => a + Number(c.total), 0);
    const gastosPagados = gastos.filter((g) => g.pagado && enR(g.fecha_pago)).reduce((a, g) => a + Number(g.monto), 0);
    return {
      invoiced,
      cogs,
      gross,
      payroll,
      comVenta,
      otros,
      net,
      cash,
      comprasTotal,
      gastosPagados,
      porCategoria: Array.from(porCategoria.entries()).sort((a, b) => b[1] - a[1]),
      gastosRango,
    };
  }, [facturas, productos, gastos, compras, clientes, vendedores, desde, hasta]);

  const exportar = async () => {
    if (exportando) return;
    setExportando(true);
    try {
      const XLSX = await import("xlsx");
      const inc: (string | number)[][] = [
        [t("Income Statement"), `${fdate(desde)} — ${fdate(hasta)}`],
        [],
        [t("Revenue (invoiced)"), calc.invoiced],
        [t("Cost of goods sold"), -calc.cogs],
        [t("Gross profit"), calc.gross],
        [],
        [t("Payroll"), -calc.payroll],
        [t("Sales commissions"), -calc.comVenta],
        ...calc.porCategoria.filter(([c]) => c !== "Payroll").map(([c, v]): (string | number)[] => [c, -v]),
        [],
        [t("Net income"), calc.net],
      ];
      const cashRows: (string | number)[][] = [
        [t("Cash Flow"), `${fdate(desde)} — ${fdate(hasta)}`],
        [],
        [t("Cash collected"), calc.cash],
        [t("Inventory purchases"), -calc.comprasTotal],
        [t("Expenses paid"), -calc.gastosPagados],
        [t("Net cash flow"), calc.cash - calc.comprasTotal - calc.gastosPagados],
      ];
      const det: (string | number)[][] = [
        [t("Date"), t("Category"), t("Description"), t("Amount"), t("Paid")],
        ...calc.gastosRango.map((g): (string | number)[] => [g.fecha, g.categoria, g.descripcion || "", Number(g.monto), g.pagado ? "Yes" : "No"]),
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(inc), t("Income Statement").slice(0, 31));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cashRows), t("Cash Flow").slice(0, 31));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(det), t("Expenses detail").slice(0, 31));
      XLSX.writeFile(wb, `Tax-Package-${year}-${rango === "year" ? "FY" : rango}.xlsx`);
    } catch (err) {
      alert("Error: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setExportando(false);
    }
  };

  const linea = (label: string, monto: number, opts?: { bold?: boolean; neg?: boolean; accent?: boolean }) => (
    <div className={`flex justify-between py-1.5 text-sm ${opts?.bold ? "font-extrabold" : ""}`}>
      <span className={opts?.bold ? "text-card-foreground" : "text-muted-foreground"}>{label}</span>
      <span className={`tabular-nums ${opts?.accent ? "font-extrabold" : ""}`} style={opts?.accent ? { color: "var(--primary)" } : undefined}>
        {opts?.neg && monto > 0 ? "−" : ""}
        {fmt(Math.abs(monto))}
      </span>
    </div>
  );

  return (
    <Modal title={`🧾 ${t("Tax Package")}`} onClose={onClose}>
      <div className="text-[11px] text-muted-foreground mb-2 -mt-1">{t("For your accountant")}</div>
      <div className="flex gap-1.5 mb-2">
        {[nowY - 1, nowY].map((y) => (
          <button
            key={y}
            onClick={() => setYear(y)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
              year === y ? "bg-secondary text-secondary-foreground border-primary" : "bg-muted text-muted-foreground border-border"
            }`}
          >
            {y}
          </button>
        ))}
      </div>
      <div className="flex gap-1.5 mb-3 flex-wrap">
        {(["Q1", "Q2", "Q3", "Q4", "year"] as const).map((r) => (
          <button
            key={r}
            onClick={() => setRango(r)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
              rango === r ? "bg-secondary text-secondary-foreground border-primary" : "bg-muted text-muted-foreground border-border"
            }`}
          >
            {r === "year" ? t("Year") : r}
          </button>
        ))}
      </div>

      <div className="border border-border rounded-2xl p-3.5 mb-3">
        <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">{t("Income Statement")}</div>
        {linea(t("Revenue (invoiced)"), calc.invoiced)}
        {linea(t("Cost of goods sold"), calc.cogs, { neg: true })}
        <div className="border-t border-border my-1" />
        {linea(t("Gross profit"), calc.gross, { bold: true })}
        {linea(t("Payroll"), calc.payroll, { neg: true })}
        {calc.comVenta > 0.005 && linea(t("Sales commissions"), calc.comVenta, { neg: true })}
        {linea(t("Operating expenses"), calc.otros, { neg: true })}
        <div className="border-t-2 my-1" style={{ borderColor: "var(--primary)" }} />
        {linea(t("Net income"), calc.net, { bold: true, accent: true })}
      </div>

      <div className="border border-border rounded-2xl p-3.5 mb-3.5">
        <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">{t("Cash Flow")}</div>
        {linea(t("Cash collected"), calc.cash)}
        {linea(t("Inventory purchases"), calc.comprasTotal, { neg: true })}
        {linea(t("Expenses paid"), calc.gastosPagados, { neg: true })}
        <div className="border-t border-border my-1" />
        {linea(t("Net cash flow"), calc.cash - calc.comprasTotal - calc.gastosPagados, { bold: true })}
      </div>

      <button
        onClick={exportar}
        disabled={exportando}
        className="w-full px-4 py-2.5 rounded-full font-bold text-sm text-white shadow-md active:scale-[0.97] transition-all disabled:opacity-50"
        style={{ background: "#b09060" }}
      >
        {exportando ? "..." : `📤 ${t("Export Excel")}`}
      </button>
    </Modal>
  );
};

// ══════════════════════════════════════════════════════════════════════════
// REPORTS (2026-08-01) — hub central de reportes
// Reemplaza al tab "P&L" en el bottom nav. El P&L no desaparece: pasa a ser
// un reporte mas dentro del hub, junto a los otros 10 que vivian
// desperdigados (Invoices/Orders/Inventory Tools/Clientes/More/Home) y a los
// reportes de analisis nuevos. Los existentes se ENLAZAN, no se reescriben.
// ══════════════════════════════════════════════════════════════════════════

// Baja un .xlsx con una o mas hojas. Cada reporte arma sus filas como matriz
// y esto hace el resto. xlsx ya venia instalado (Tax Package) y se importa
// dinamico para no cargarlo en el bundle inicial.
const bajarExcel = async (archivo: string, hojas: { nombre: string; filas: (string | number)[][] }[]) => {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  for (const h of hojas) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(h.filas), h.nombre.slice(0, 31));
  XLSX.writeFile(wb, `${archivo}.xlsx`);
};

const BotonExcel = ({ onClick }: { onClick: () => void }) => {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  return (
    <button
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        try { await onClick(); } catch (e) { alert("Export failed: " + (e as Error).message); }
        setBusy(false);
      }}
      disabled={busy}
      className="w-full px-4 py-2.5 rounded-full font-bold text-sm text-white shadow-md active:scale-[0.97] transition-all disabled:opacity-50 mt-3"
      style={{ background: "#b09060" }}
    >
      {busy ? "..." : `📤 ${t("Export Excel")}`}
    </button>
  );
};

// Monto compacto para etiquetas de grafica: $42.4k / $1.2M
const fmtK = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1000000) return "$" + (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  if (a >= 1000) return "$" + (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return fmt0(n);
};

// Las lineas de factura historicas no guardan prodId (solo sku/nombre/almacen),
// asi que para agrupar por marca hay que resolverlas contra el catalogo. Mismo
// criterio que el P&L y calcTopProductos: prodId si existe (lineas nuevas,
// 2026-08-01), luego sku+almacen, y nombre como ultimo respaldo.
const indexarProductos = (productos: Producto[]) => {
  const porId = new Map<string, Producto>();
  const porSku = new Map<string, Producto>();
  const porNom = new Map<string, Producto>();
  for (const p of productos) {
    porId.set(p.id, p);
    if (p.sku) porSku.set(`${p.sku.trim().toLowerCase()}|${p.almacen || "palmhills"}`, p);
    porNom.set(p.nom, p);
  }
  return { porId, porSku, porNom };
};
type IndiceProductos = ReturnType<typeof indexarProductos>;
const resolverProducto = (
  idx: IndiceProductos,
  l: { prodId?: string; sku?: string; prodNom: string; almacen?: string }
) =>
  (l.prodId ? idx.porId.get(l.prodId) : undefined) ||
  idx.porSku.get(`${(l.sku || "").trim().toLowerCase()}|${l.almacen || "palmhills"}`) ||
  idx.porNom.get(l.prodNom);

// Mes "2026-07" -> "Jul 2026"
const nombreMes = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" });
};
// Suma de una factura a nivel linea (para dimensiones de producto). Sin
// impuestos, el total de la factura es la suma de sus lineas.
const montoLinea = (l: LineaFactura) => Number(l.qty || 0) * Number(l.precio || 0);

type DimId = "month" | "product" | "client" | "salesperson" | "brand" | "warehouse";
// nivel "factura": el monto sale de facturas.total (el numero exacto del
// documento). nivel "linea": hay que abrir las lineas para saber a que
// producto/marca/almacen pertenece cada dolar.
const DIMENSIONES: { id: DimId; label: string; nivel: "factura" | "linea" }[] = [
  { id: "month", label: "Month", nivel: "factura" },
  { id: "product", label: "Product", nivel: "linea" },
  { id: "client", label: "Client", nivel: "factura" },
  { id: "salesperson", label: "Salesperson", nivel: "factura" },
  { id: "brand", label: "Brand", nivel: "linea" },
  { id: "warehouse", label: "Warehouse", nivel: "linea" },
];

type FilaAnalisis = { key: string; nom: string; sub?: string; monto: number; qty: number; docs: number };
type CtxAnalisis = {
  idx: IndiceProductos;
  vendedorPorCliente: Map<string, string>; // nombre de cliente -> nombre de vendedor
  codigoPorCliente: Map<string, string>;
  almacenes: Almacen[];
};

// Agrupa las facturas de un rango por la dimension pedida. Se usa dos veces
// por render: una para el periodo elegido y otra para el periodo anterior
// (la comparativa "vs prev"), por eso vive fuera del componente.
const agruparVentas = (
  facturas: Factura[],
  dim: DimId,
  desde: string,
  hasta: string,
  ctx: CtxAnalisis
): Map<string, FilaAnalisis> => {
  const out = new Map<string, FilaAnalisis>();
  const push = (key: string, nom: string, monto: number, qty: number, docs: number, sub?: string) => {
    const prev = out.get(key);
    if (prev) {
      prev.monto += monto;
      prev.qty += qty;
      prev.docs += docs;
    } else {
      out.set(key, { key, nom, sub, monto, qty, docs });
    }
  };
  for (const f of facturas) {
    const fecha = f.fecha || "";
    if (fecha < desde || fecha > hasta) continue;
    const lineas = f.lineas || [];
    const unidades = lineas.reduce((a, l) => a + Number(l.qty || 0), 0);
    if (dim === "month") {
      const ym = fecha.slice(0, 7);
      push(ym, nombreMes(ym), Number(f.total) || 0, unidades, 1);
    } else if (dim === "client") {
      push(f.cli, f.cli, Number(f.total) || 0, unidades, 1, ctx.codigoPorCliente.get(f.cli));
    } else if (dim === "salesperson") {
      const v = ctx.vendedorPorCliente.get(f.cli) || "Unassigned";
      push(v, v, Number(f.total) || 0, unidades, 1);
    } else {
      for (const l of lineas) {
        const monto = montoLinea(l);
        const qty = Number(l.qty || 0);
        if (dim === "product") {
          const key = `${(l.sku || "").trim().toLowerCase()}|${l.prodNom}`;
          push(key, l.prodNom, monto, qty, 1, l.sku || undefined);
        } else if (dim === "brand") {
          const p = resolverProducto(ctx.idx, l);
          const marca = (p?.fabricante || "").trim() || "Other";
          push(marca, marca, monto, qty, 1);
        } else {
          const slug = l.almacen || "palmhills";
          const info = almacenInfo(ctx.almacenes, slug);
          push(slug, `${info.icono} ${info.nombre}`, monto, qty, 1);
        }
      }
    }
  }
  return out;
};

// Rango inmediatamente anterior, del mismo largo — para el "vs prev" de cada
// fila. Funciona con cualquier periodo (mes, trimestre, rango a mano).
const rangoAnterior = (desde: string, hasta: string) => {
  const d = new Date(desde + "T00:00:00");
  const h = new Date(hasta + "T00:00:00");
  const dias = Math.max(1, Math.round((h.getTime() - d.getTime()) / 86400000) + 1);
  const prevHasta = new Date(d.getTime() - 86400000);
  const prevDesde = new Date(prevHasta.getTime() - (dias - 1) * 86400000);
  const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  return { desde: iso(prevDesde), hasta: iso(prevHasta) };
};

// Selector de periodo compartido por los reportes nuevos (mismos presets que
// el P&L, mas un rango a mano que se despliega solo si lo piden).
const SelectorPeriodo = ({
  desde, hasta, setDesde, setHasta,
}: { desde: string; hasta: string; setDesde: (v: string) => void; setHasta: (v: string) => void }) => {
  const { t } = useLang();
  const [abierto, setAbierto] = useState(false);
  const aplicar = (p: "month" | "lastMonth" | "quarter" | "year") => {
    const now = new Date();
    if (p === "month") { setDesde(primerDiaMes(now)); setHasta(today()); }
    else if (p === "lastMonth") {
      const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const ld = new Date(now.getFullYear(), now.getMonth(), 0);
      setDesde(primerDiaMes(lm));
      setHasta(`${ld.getFullYear()}-${String(ld.getMonth() + 1).padStart(2, "0")}-${String(ld.getDate()).padStart(2, "0")}`);
    } else if (p === "quarter") {
      setDesde(primerDiaMes(new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)));
      setHasta(today());
    } else {
      setDesde(`${now.getFullYear()}-01-01`);
      setHasta(today());
    }
  };
  return (
    <div className="mb-3">
      <div className="flex gap-1.5 flex-wrap">
        {([
          { id: "month", label: "This Month" },
          { id: "lastMonth", label: "Last Month" },
          { id: "quarter", label: "This Quarter" },
          { id: "year", label: "This Year" },
        ] as const).map((p) => (
          <button key={p.id} onClick={() => aplicar(p.id)} className="px-3 py-1.5 rounded-full text-xs font-bold bg-muted text-muted-foreground active:scale-95 transition-transform">
            {t(p.label)}
          </button>
        ))}
        <button onClick={() => setAbierto((v) => !v)} className="px-3 py-1.5 rounded-full text-xs font-bold bg-muted text-muted-foreground">
          {abierto ? "⌃" : "⌄"} {t("Custom")}
        </button>
      </div>
      {abierto && (
        <Row2>
          <Field label={t("From")}>
            <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
          </Field>
          <Field label={t("To")}>
            <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring" />
          </Field>
        </Row2>
      )}
      <div className="text-[11px] text-muted-foreground mt-1.5 px-1">
        {fdate(desde)} — {fdate(hasta)}
      </div>
    </div>
  );
};

// Delta porcentual contra el periodo anterior. null = no habia con que comparar.
const Delta = ({ actual, previo }: { actual: number; previo: number }) => {
  if (!previo) return <span className="text-[11px] text-muted-foreground">—</span>;
  const pct = Math.round(((actual - previo) / previo) * 100);
  if (pct === 0) return <span className="text-[11px] text-muted-foreground">0%</span>;
  return (
    <span className={`text-[11.5px] font-extrabold tabular-nums ${pct > 0 ? "text-primary" : "text-destructive"}`}>
      {pct > 0 ? "▲" : "▼"}{Math.abs(pct)}%
    </span>
  );
};

// ── SALES ANALYSIS ────────────────────────────────────────────────────────
// La pieza nueva: una sola pantalla que responde "ventas por mes / SKU /
// cliente / vendedor / marca / almacen" cambiando el agrupador, con la
// grafica de 12 meses arriba (opcion B del mockup, elegida por el usuario).
const SalesAnalysis = () => {
  const { facturas, productos, clientes, vendedores, almacenes } = useData();
  const { t } = useLang();
  const [dim, setDim] = useState<DimId>("month");
  const [desde, setDesde] = useState(primerDiaMes());
  const [hasta, setHasta] = useState(today());
  const [detalle, setDetalle] = useState<FilaAnalisis | null>(null);

  const ctx = useMemo<CtxAnalisis>(() => {
    const vendedorPorId = new Map(vendedores.map((v) => [v.id, v.nombre]));
    const vendedorPorCliente = new Map<string, string>();
    const codigoPorCliente = new Map<string, string>();
    for (const c of clientes) {
      if (c.vendedor_id && vendedorPorId.has(c.vendedor_id)) vendedorPorCliente.set(c.nom, vendedorPorId.get(c.vendedor_id)!);
      if (c.codigo_cliente) codigoPorCliente.set(c.nom, c.codigo_cliente);
    }
    return { idx: indexarProductos(productos), vendedorPorCliente, codigoPorCliente, almacenes };
  }, [productos, clientes, vendedores, almacenes]);

  // Serie de los ultimos 12 meses (independiente del periodo elegido): es la
  // respuesta directa a "quiero ver las ventas de los otros meses".
  const serie12 = useMemo(() => {
    const now = new Date();
    const meses: { ym: string; label: string; monto: number; docs: number }[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      meses.push({ ym, label: d.toLocaleDateString("en-US", { month: "narrow" }), monto: 0, docs: 0 });
    }
    const pos = new Map(meses.map((m, i) => [m.ym, i]));
    for (const f of facturas) {
      const i = pos.get((f.fecha || "").slice(0, 7));
      if (i === undefined) continue;
      meses[i].monto += Number(f.total) || 0;
      meses[i].docs += 1;
    }
    return meses;
  }, [facturas]);

  // El mes destacado en la grafica es el que cae dentro del periodo elegido
  // (el ultimo), asi tocar una barra y cambiar el periodo se sienten lo mismo.
  const mesFoco = hasta.slice(0, 7);
  const idxFoco = serie12.findIndex((m) => m.ym === mesFoco);
  const foco = idxFoco >= 0 ? serie12[idxFoco] : serie12[serie12.length - 1];
  const focoPrev = idxFoco > 0 ? serie12[idxFoco - 1] : null;
  const maxSerie = Math.max(...serie12.map((m) => m.monto), 1);

  const filas = useMemo(() => {
    const act = agruparVentas(facturas, dim, desde, hasta, ctx);
    const prevRango = rangoAnterior(desde, hasta);
    const prev = agruparVentas(facturas, dim, prevRango.desde, prevRango.hasta, ctx);
    const arr = Array.from(act.values()).map((f) => ({ ...f, previo: prev.get(f.key)?.monto || 0 }));
    // El mes se lee en orden de tiempo (lo mas reciente arriba); el resto por
    // dinero, que es lo que se quiere rankear.
    if (dim === "month") arr.sort((a, b) => b.key.localeCompare(a.key));
    else arr.sort((a, b) => b.monto - a.monto);
    return arr;
  }, [facturas, dim, desde, hasta, ctx]);

  const totalPeriodo = filas.reduce((a, f) => a + f.monto, 0);
  const dimActual = DIMENSIONES.find((d) => d.id === dim)!;
  const esLinea = dimActual.nivel === "linea";

  // Desglose de una fila por su dimension secundaria natural.
  const desglose = useMemo(() => {
    if (!detalle) return [];
    const sub: DimId = dim === "client" || dim === "brand" || dim === "warehouse" ? "product" : dim === "product" ? "client" : "client";
    const out = new Map<string, { nom: string; monto: number; qty: number }>();
    for (const f of facturas) {
      const fecha = f.fecha || "";
      if (fecha < desde || fecha > hasta) continue;
      // ¿Esta factura pertenece a la fila que se toco?
      if (dim === "month" && fecha.slice(0, 7) !== detalle.key) continue;
      if (dim === "client" && f.cli !== detalle.key) continue;
      if (dim === "salesperson" && (ctx.vendedorPorCliente.get(f.cli) || "Unassigned") !== detalle.key) continue;
      for (const l of f.lineas || []) {
        if (dim === "product" && `${(l.sku || "").trim().toLowerCase()}|${l.prodNom}` !== detalle.key) continue;
        if (dim === "brand" && ((resolverProducto(ctx.idx, l)?.fabricante || "").trim() || "Other") !== detalle.key) continue;
        if (dim === "warehouse" && (l.almacen || "palmhills") !== detalle.key) continue;
        const nom = sub === "product" ? l.prodNom : f.cli;
        const cur = out.get(nom) || { nom, monto: 0, qty: 0 };
        cur.monto += montoLinea(l);
        cur.qty += Number(l.qty || 0);
        out.set(nom, cur);
      }
    }
    return Array.from(out.values()).sort((a, b) => b.monto - a.monto).slice(0, 20);
  }, [detalle, dim, facturas, desde, hasta, ctx]);

  const exportar = () =>
    bajarExcel(`sales-${dim}-${desde}_${hasta}`, [
      {
        nombre: dimActual.label,
        filas: [
          [t("Sales Analysis"), `${fdate(desde)} — ${fdate(hasta)}`],
          [t("Group by"), t(dimActual.label)],
          [],
          [t(dimActual.label), esLinea ? t("Qty") : t("Invoices"), t("Revenue"), t("% of total"), t("Previous period")],
          ...filas.map((f): (string | number)[] => [
            f.nom + (f.sub ? ` (${f.sub})` : ""),
            esLinea ? f.qty : f.docs,
            Number(f.monto.toFixed(2)),
            totalPeriodo ? Number(((f.monto / totalPeriodo) * 100).toFixed(1)) : 0,
            Number(f.previo.toFixed(2)),
          ]),
          [],
          [t("Total"), "", Number(totalPeriodo.toFixed(2))],
        ],
      },
      {
        nombre: t("Last 12 months"),
        filas: [
          [t("Month"), t("Invoices"), t("Revenue")],
          ...serie12.map((m): (string | number)[] => [nombreMes(m.ym), m.docs, Number(m.monto.toFixed(2))]),
        ],
      },
    ]);

  return (
    <div>
      {/* Grafica de 12 meses: tocar una barra salta a ese mes completo */}
      <div className="bg-card border border-border rounded-3xl p-3.5 mb-3">
        <div className="flex items-start justify-between mb-3">
          <div>
            <div className="text-[22px] font-extrabold tracking-tight tabular-nums text-card-foreground">{fmt0(foco?.monto || 0)}</div>
            <div className="text-[11px] text-muted-foreground font-semibold">
              {foco ? nombreMes(foco.ym) : ""} · {foco?.docs || 0} {t("invoices")}
            </div>
          </div>
          {focoPrev && (
            <div className="text-right">
              <Delta actual={foco?.monto || 0} previo={focoPrev.monto} />
              <div className="text-[10px] text-muted-foreground">{t("vs")} {nombreMes(focoPrev.ym)}</div>
            </div>
          )}
        </div>
        <div className="flex items-end gap-1 h-[104px]">
          {serie12.map((m) => {
            const activo = m.ym === mesFoco;
            return (
              <button
                key={m.ym}
                onClick={() => {
                  const [y, mm] = m.ym.split("-").map(Number);
                  const ld = new Date(y, mm, 0);
                  setDesde(`${m.ym}-01`);
                  setHasta(`${m.ym}-${String(ld.getDate()).padStart(2, "0")}`);
                }}
                className="flex-1 h-full flex flex-col justify-end items-center gap-1 group"
                title={`${nombreMes(m.ym)}: ${fmt0(m.monto)}`}
              >
                <div
                  className={`w-full rounded-t-md transition-colors ${activo ? "bg-primary" : "bg-secondary group-active:bg-primary/40"}`}
                  style={{ height: `${Math.max(2, Math.round((m.monto / maxSerie) * 100))}%` }}
                />
                <span className={`text-[8.5px] font-bold ${activo ? "text-primary" : "text-muted-foreground"}`}>{m.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <SelectorPeriodo desde={desde} hasta={hasta} setDesde={setDesde} setHasta={setHasta} />

      <div className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5 px-1">{t("Group by")}</div>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {DIMENSIONES.map((d) => (
          <button
            key={d.id}
            onClick={() => setDim(d.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors border ${
              dim === d.id ? "bg-primary text-primary-foreground border-primary" : "bg-card text-card-foreground border-border"
            }`}
          >
            {t(d.label)}
          </button>
        ))}
      </div>

      {filas.length ? (
        <div className="bg-card border border-border rounded-3xl overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2.5 border-b-2 border-foreground text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <span className="w-5 text-center shrink-0">#</span>
            <span className="flex-1 min-w-0">{t(dimActual.label)}</span>
            <span className="w-11 text-right shrink-0">{esLinea ? t("Qty") : t("Inv")}</span>
            <span className="w-[72px] text-right shrink-0">{t("Revenue")}</span>
            <span className="w-12 text-right shrink-0">{t("vs prev")}</span>
          </div>
          {filas.map((f, i) => (
            <button
              key={f.key}
              onClick={() => setDetalle(f)}
              className={`w-full flex items-center gap-2 px-3 py-2.5 border-b border-border last:border-b-0 text-left active:bg-secondary/60 transition-colors ${
                i % 2 === 1 ? "bg-secondary/40" : ""
              }`}
            >
              <span className="w-5 text-center text-[11px] font-extrabold text-muted-foreground shrink-0">{i + 1}</span>
              <span className="flex-1 min-w-0">
                <span className={`block text-[13px] font-bold text-card-foreground leading-tight break-words ${esLinea && dim === "product" ? "uppercase" : ""}`}>
                  {f.nom}
                </span>
                {f.sub && <span className="block text-[10px] font-mono text-muted-foreground mt-0.5">{f.sub}</span>}
                {totalPeriodo > 0 && (
                  <span className="block text-[10px] text-muted-foreground mt-0.5">
                    {((f.monto / totalPeriodo) * 100).toFixed(1)}% {t("of total")}
                  </span>
                )}
              </span>
              <span className="w-11 text-right text-[12px] font-bold tabular-nums text-card-foreground shrink-0">
                {esLinea ? f.qty.toLocaleString() : f.docs}
              </span>
              <span className="w-[72px] text-right text-[13px] font-extrabold tabular-nums text-card-foreground shrink-0">{fmt0(f.monto)}</span>
              <span className="w-12 text-right shrink-0"><Delta actual={f.monto} previo={f.previo} /></span>
            </button>
          ))}
          {/* Mismas anchuras de columna que el header y las filas, para que el
              total caiga exactamente debajo de la columna Revenue */}
          <div className="flex items-center gap-2 px-3 py-2.5 border-t-2 border-foreground bg-secondary/60">
            <span className="w-5 shrink-0" />
            <span className="flex-1 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">{t("Total")}</span>
            <span className="w-11 shrink-0" />
            <span className="w-[72px] text-right text-[14px] font-extrabold tabular-nums text-card-foreground shrink-0">{fmt0(totalPeriodo)}</span>
            <span className="w-12 shrink-0" />
          </div>
        </div>
      ) : (
        <Empty text={t("No sales in this period.")} />
      )}

      <BotonExcel onClick={exportar} />

      {detalle && (
        <Modal title={detalle.nom} onClose={() => setDetalle(null)}>
          <div className="text-xs text-muted-foreground mb-3">
            {fmt(detalle.monto)} · {fdate(desde)} — {fdate(hasta)}
          </div>
          {desglose.length ? (
            <div className="border border-border rounded-2xl overflow-hidden">
              {desglose.map((d, i) => (
                <div key={d.nom} className={`flex items-center gap-2 px-3 py-2 border-b border-border last:border-b-0 ${i % 2 === 1 ? "bg-secondary/40" : ""}`}>
                  <span className="flex-1 min-w-0 text-[12px] font-semibold text-card-foreground uppercase break-words leading-tight">{d.nom}</span>
                  <span className="w-10 text-right text-[11px] tabular-nums text-muted-foreground shrink-0">{d.qty}</span>
                  <span className="w-[68px] text-right text-[12px] font-bold tabular-nums text-card-foreground shrink-0">{fmt0(d.monto)}</span>
                </div>
              ))}
            </div>
          ) : (
            <Empty text={t("No detail available.")} />
          )}
        </Modal>
      )}
    </div>
  );
};

// ── Historial de compra por cliente, base de Dormant y Frequency ──────────
type HistCliente = {
  cli: string;
  fechas: string[];      // fechas de factura, ascendente
  total: number;
  ultima: string;
  silencio: number;      // dias desde la ultima compra
  intervalo: number;     // promedio de dias entre compras (0 si compro una vez)
  mensual: number;       // promedio facturado por mes activo
};
const calcHistorialClientes = (facturas: Factura[]): HistCliente[] => {
  const m = new Map<string, { fechas: string[]; total: number }>();
  for (const f of facturas) {
    if (!f.fecha) continue;
    const cur = m.get(f.cli) || { fechas: [], total: 0 };
    cur.fechas.push(f.fecha);
    cur.total += Number(f.total) || 0;
    m.set(f.cli, cur);
  }
  const out: HistCliente[] = [];
  for (const [cli, v] of m) {
    const fechas = v.fechas.sort();
    const ultima = fechas[fechas.length - 1];
    const primera = fechas[0];
    let intervalo = 0;
    if (fechas.length > 1) {
      let suma = 0;
      for (let i = 1; i < fechas.length; i++) {
        suma += (new Date(fechas[i] + "T00:00:00").getTime() - new Date(fechas[i - 1] + "T00:00:00").getTime()) / 86400000;
      }
      intervalo = suma / (fechas.length - 1);
    }
    const meses = Math.max(1, (new Date(ultima + "T00:00:00").getTime() - new Date(primera + "T00:00:00").getTime()) / 86400000 / 30.4);
    out.push({ cli, fechas, total: v.total, ultima, silencio: diasDesde(ultima), intervalo, mensual: v.total / meses });
  }
  return out;
};

// ── DORMANT CLIENTS ───────────────────────────────────────────────────────
const DormantClients = () => {
  const { facturas, clientes, addEvento, readOnly, empresa } = useData();
  const { t } = useLang();
  const [umbral, setUmbral] = useState(60);

  const filas = useMemo(
    () =>
      calcHistorialClientes(facturas)
        .filter((h) => h.silencio >= umbral && h.fechas.length >= 2)
        .sort((a, b) => b.mensual - a.mensual),
    [facturas, umbral]
  );

  const whatsapp = (h: HistCliente) => {
    const cl = clientes.find((c) => c.nom === h.cli);
    const tel = (cl?.tel || "").replace(/\D/g, "");
    if (!tel) { alert(t("This client has no phone number saved")); return; }
    const full = tel.length === 10 ? "1" + tel : tel;
    const msg = `${t("Hello")} ${h.cli}, ${empresa.nombre}. ${t("We haven't heard from you in a while — can we bring you an order this week?")}`;
    window.open(`https://wa.me/${full}?text=${encodeURIComponent(msg)}`, "_blank");
  };

  const agendar = async (h: HistCliente) => {
    const fecha = prompt(`${t("Visit date:")} (YYYY-MM-DD)`, today());
    if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return;
    const cl = clientes.find((c) => c.nom === h.cli);
    try {
      await addEvento({ fecha, tipos: ["visit"], cliente_id: cl?.id ?? null, nota: `${t("Win back")}: ${h.cli}` });
      alert(t("Visit scheduled"));
    } catch (e) {
      alert("Error: " + (e as Error).message);
    }
  };

  return (
    <div>
      <p className="text-[11px] text-muted-foreground mb-3 leading-snug px-1">
        {t("Clients who used to buy regularly and stopped. Sorted by how much they used to spend per month — the biggest loss first.")}
      </p>
      <div className="flex gap-1.5 mb-3">
        {[60, 90, 120].map((d) => (
          <button
            key={d}
            onClick={() => setUmbral(d)}
            className={`flex-1 py-2 rounded-xl text-sm font-bold transition-colors border ${
              umbral === d ? "bg-primary text-primary-foreground border-primary" : "bg-card text-card-foreground border-border"
            }`}
          >
            {d}+ {t("days")}
          </button>
        ))}
      </div>
      {filas.length ? (
        <div className="bg-card border border-border rounded-3xl overflow-hidden">
          {filas.map((h, i) => (
            <div key={h.cli} className={`px-3 py-2.5 border-b border-border last:border-b-0 ${i % 2 === 1 ? "bg-secondary/40" : ""}`}>
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-bold text-card-foreground break-words leading-tight">{h.cli}</div>
                  <div className="text-[10.5px] text-muted-foreground mt-0.5">
                    {t("Last")}: {fdate(h.ultima)} · {h.fechas.length} {t("orders")}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[13px] font-extrabold tabular-nums text-destructive">{h.silencio}d</div>
                  <div className="text-[10.5px] text-muted-foreground tabular-nums">{fmt0(h.mensual)}/{t("mo")}</div>
                </div>
              </div>
              {!readOnly && (
                <div className="flex gap-1.5 mt-2">
                  <button onClick={() => whatsapp(h)} className="flex-1 py-1.5 rounded-full text-[11px] font-bold bg-secondary text-secondary-foreground active:scale-95 transition-transform">
                    💬 {t("WhatsApp")}
                  </button>
                  <button onClick={() => agendar(h)} className="flex-1 py-1.5 rounded-full text-[11px] font-bold bg-secondary text-secondary-foreground active:scale-95 transition-transform">
                    📅 {t("Schedule visit")}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Empty text={t("No dormant clients — everyone is buying.")} />
      )}
      {filas.length > 0 && (
        <BotonExcel
          onClick={() =>
            bajarExcel(`dormant-clients-${umbral}d`, [
              {
                nombre: t("Dormant Clients"),
                filas: [
                  [t("Client"), t("Last order"), t("Days silent"), t("Orders"), t("Was buying (per month)"), t("Lifetime")],
                  ...filas.map((h): (string | number)[] => [h.cli, h.ultima, h.silencio, h.fechas.length, Number(h.mensual.toFixed(2)), Number(h.total.toFixed(2))]),
                ],
              },
            ])
          }
        />
      )}
    </div>
  );
};

// ── BUYING FREQUENCY ──────────────────────────────────────────────────────
const BuyingFrequency = () => {
  const { facturas } = useData();
  const { t } = useLang();
  const filas = useMemo(() => {
    return calcHistorialClientes(facturas)
      .filter((h) => h.fechas.length >= 3) // con menos de 3 compras el promedio no dice nada
      .map((h) => ({ ...h, vence: Math.round(h.intervalo - h.silencio) }))
      .sort((a, b) => a.vence - b.vence);
  }, [facturas]);

  return (
    <div>
      <p className="text-[11px] text-muted-foreground mb-3 leading-snug px-1">
        {t("How often each client buys, and who is already late. Only clients with 3+ orders — with fewer, the average means nothing.")}
      </p>
      {filas.length ? (
        <div className="bg-card border border-border rounded-3xl overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2.5 border-b-2 border-foreground text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
            <span className="flex-1">{t("Client")}</span>
            <span className="w-14 text-right shrink-0">{t("Every")}</span>
            <span className="w-16 text-right shrink-0">{t("Status")}</span>
          </div>
          {filas.map((h, i) => (
            <div key={h.cli} className={`flex items-center gap-2 px-3 py-2.5 border-b border-border last:border-b-0 ${i % 2 === 1 ? "bg-secondary/40" : ""}`}>
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-bold text-card-foreground break-words leading-tight">{h.cli}</div>
                <div className="text-[10.5px] text-muted-foreground mt-0.5">
                  {t("Last")}: {fdate(h.ultima)} · {h.fechas.length} {t("orders")}
                </div>
              </div>
              <div className="w-14 text-right text-[12px] font-bold tabular-nums text-card-foreground shrink-0">
                {Math.round(h.intervalo)}d
              </div>
              <div className="w-16 text-right shrink-0">
                {h.vence < 0 ? (
                  <span className="text-[11px] font-extrabold text-destructive">{Math.abs(h.vence)}d {t("late")}</span>
                ) : h.vence <= 3 ? (
                  <span className="text-[11px] font-extrabold" style={{ color: "#b8722a" }}>{t("due now")}</span>
                ) : (
                  <span className="text-[11px] font-bold text-muted-foreground">{t("in")} {h.vence}d</span>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty text={t("Not enough purchase history yet.")} />
      )}
      {filas.length > 0 && (
        <BotonExcel
          onClick={() =>
            bajarExcel("buying-frequency", [
              {
                nombre: t("Buying Frequency"),
                filas: [
                  [t("Client"), t("Buys every (days)"), t("Last order"), t("Days silent"), t("Orders"), t("Due in (days)")],
                  ...filas.map((h): (string | number)[] => [h.cli, Math.round(h.intervalo), h.ultima, h.silencio, h.fechas.length, h.vence]),
                ],
              },
            ])
          }
        />
      )}
    </div>
  );
};

// ── BEST DAY ──────────────────────────────────────────────────────────────
const BestDay = () => {
  const { facturas } = useData();
  const { t } = useLang();
  const [desde, setDesde] = useState(`${new Date().getFullYear()}-01-01`);
  const [hasta, setHasta] = useState(today());

  const dias = useMemo(() => {
    const nombres = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const acc = nombres.map((n) => ({ nom: n, monto: 0, docs: 0 }));
    for (const f of facturas) {
      const fecha = f.fecha || "";
      if (fecha < desde || fecha > hasta) continue;
      // Fecha local a mediodia: evita que el timezone corra el dia de la semana
      const d = new Date(fecha + "T12:00:00");
      acc[d.getDay()].monto += Number(f.total) || 0;
      acc[d.getDay()].docs += 1;
    }
    return acc;
  }, [facturas, desde, hasta]);

  const total = dias.reduce((a, d) => a + d.monto, 0);
  const max = Math.max(...dias.map((d) => d.monto), 1);
  const mejor = dias.reduce((a, b) => (b.monto > a.monto ? b : a), dias[0]);

  return (
    <div>
      <p className="text-[11px] text-muted-foreground mb-3 leading-snug px-1">
        {t("Which day of the week actually sells. Useful to plan the route and the deliveries.")}
      </p>
      <SelectorPeriodo desde={desde} hasta={hasta} setDesde={setDesde} setHasta={setHasta} />
      {total > 0 ? (
        <>
          <div className="bg-card border border-border rounded-3xl p-3.5 mb-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1">{t("Best day")}</div>
            <div className="text-[22px] font-extrabold tracking-tight text-card-foreground">{t(mejor.nom)}</div>
            <div className="text-[11px] text-muted-foreground mb-3">
              {fmt0(mejor.monto)} · {mejor.docs} {t("invoices")}
            </div>
            <div className="flex items-end gap-1.5 h-24">
              {dias.map((d) => (
                <div key={d.nom} className="flex-1 h-full flex flex-col justify-end items-center gap-1">
                  <div
                    className={`w-full rounded-t-md ${d.nom === mejor.nom ? "bg-primary" : "bg-secondary"}`}
                    style={{ height: `${Math.max(2, Math.round((d.monto / max) * 100))}%` }}
                  />
                  <span className={`text-[9px] font-bold ${d.nom === mejor.nom ? "text-primary" : "text-muted-foreground"}`}>{t(d.nom).slice(0, 3)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-card border border-border rounded-3xl overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2.5 border-b-2 border-foreground text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
              <span className="flex-1">{t("Day")}</span>
              <span className="w-10 text-right shrink-0">{t("Inv")}</span>
              <span className="w-[72px] text-right shrink-0">{t("Revenue")}</span>
              <span className="w-12 text-right shrink-0">%</span>
            </div>
            {dias.map((d, i) => (
              <div key={d.nom} className={`flex items-center gap-2 px-3 py-2.5 border-b border-border last:border-b-0 ${i % 2 === 1 ? "bg-secondary/40" : ""}`}>
                <span className="flex-1 text-[13px] font-bold text-card-foreground">{t(d.nom)}</span>
                <span className="w-10 text-right text-[12px] tabular-nums text-card-foreground shrink-0">{d.docs}</span>
                <span className="w-[72px] text-right text-[13px] font-extrabold tabular-nums text-card-foreground shrink-0">{fmt0(d.monto)}</span>
                <span className="w-12 text-right text-[11px] tabular-nums text-muted-foreground shrink-0">{((d.monto / total) * 100).toFixed(0)}%</span>
              </div>
            ))}
          </div>
          <BotonExcel
            onClick={() =>
              bajarExcel(`best-day-${desde}_${hasta}`, [
                {
                  nombre: t("Best Day"),
                  filas: [
                    [t("Best Day"), `${fdate(desde)} — ${fdate(hasta)}`],
                    [],
                    [t("Day"), t("Invoices"), t("Revenue"), t("% of total")],
                    ...dias.map((d): (string | number)[] => [
                      d.nom,
                      d.docs,
                      Number(d.monto.toFixed(2)),
                      total ? Number(((d.monto / total) * 100).toFixed(1)) : 0,
                    ]),
                  ],
                },
              ])
            }
          />
        </>
      ) : (
        <Empty text={t("No sales in this period.")} />
      )}
    </div>
  );
};

// ── WHO BUYS THIS ─────────────────────────────────────────────────────────
const WhoBuys = () => {
  const { facturas, productos } = useData();
  const { t } = useLang();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Producto | null>(null);

  const encontrados = useMemo(() => {
    if (!q.trim()) return [];
    return flexibleSearch(productos, q, (p) => `${p.nom} ${p.sku || ""} ${p.fabricante || ""}`, (p) => p.nom).slice(0, 20);
  }, [productos, q]);

  const compradores = useMemo(() => {
    if (!sel) return [];
    const skuKey = (sel.sku || "").trim().toLowerCase();
    const m = new Map<string, { cli: string; qty: number; monto: number; veces: number; ultima: string }>();
    for (const f of facturas) {
      for (const l of f.lineas || []) {
        const coincide =
          (l as LineaFactura & { prodId?: string }).prodId === sel.id ||
          (skuKey && (l.sku || "").trim().toLowerCase() === skuKey) ||
          l.prodNom === sel.nom;
        if (!coincide) continue;
        const cur = m.get(f.cli) || { cli: f.cli, qty: 0, monto: 0, veces: 0, ultima: "" };
        cur.qty += Number(l.qty || 0);
        cur.monto += montoLinea(l);
        cur.veces += 1;
        if ((f.fecha || "") > cur.ultima) cur.ultima = f.fecha || "";
        m.set(f.cli, cur);
      }
    }
    return Array.from(m.values()).sort((a, b) => b.qty - a.qty);
  }, [sel, facturas]);

  return (
    <div>
      <p className="text-[11px] text-muted-foreground mb-3 leading-snug px-1">
        {t("Pick a product and see exactly who buys it, how much and when they last did.")}
      </p>
      <input
        value={q}
        onChange={(e) => { setQ(e.target.value); setSel(null); }}
        placeholder={t("Search product by name, SKU or brand")}
        className="w-full px-4 py-2.5 rounded-full border border-input bg-card text-card-foreground text-sm outline-none focus:ring-2 focus:ring-ring mb-3"
      />
      {!sel && encontrados.length > 0 && (
        <div className="bg-card border border-border rounded-3xl overflow-hidden mb-3">
          {encontrados.map((p) => (
            <button key={p.id} onClick={() => { setSel(p); setQ(p.nom); }} className="w-full flex items-center gap-2.5 px-3 py-2.5 border-b border-border last:border-b-0 text-left active:bg-secondary/60">
              <span className="flex-1 min-w-0">
                <span className="block text-[12.5px] font-bold uppercase text-card-foreground break-words leading-tight">{p.nom}</span>
                {p.sku && <span className="block text-[10px] font-mono text-muted-foreground mt-0.5">{p.sku}</span>}
              </span>
              <span className="text-[12px] font-bold tabular-nums text-card-foreground shrink-0">{fmt0(Number(p.precio))}</span>
            </button>
          ))}
        </div>
      )}
      {sel && (
        <>
          <div className="bg-secondary/60 border border-border rounded-2xl px-3.5 py-2.5 mb-3">
            <div className="text-[13px] font-extrabold uppercase text-card-foreground leading-tight break-words">{sel.nom}</div>
            <div className="text-[10.5px] text-muted-foreground mt-0.5 font-mono">{sel.sku || "—"}</div>
          </div>
          {compradores.length ? (
            <div className="bg-card border border-border rounded-3xl overflow-hidden">
              <div className="flex items-center gap-2 px-3 py-2.5 border-b-2 border-foreground text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                <span className="flex-1">{t("Client")}</span>
                <span className="w-10 text-right shrink-0">{t("Qty")}</span>
                <span className="w-[68px] text-right shrink-0">{t("Revenue")}</span>
              </div>
              {compradores.map((c, i) => (
                <div key={c.cli} className={`flex items-center gap-2 px-3 py-2.5 border-b border-border last:border-b-0 ${i % 2 === 1 ? "bg-secondary/40" : ""}`}>
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-bold text-card-foreground break-words leading-tight">{c.cli}</div>
                    <div className="text-[10.5px] text-muted-foreground mt-0.5">
                      {c.veces}× · {t("last")} {fdate(c.ultima)}
                    </div>
                  </div>
                  <span className="w-10 text-right text-[12px] font-bold tabular-nums text-card-foreground shrink-0">{c.qty}</span>
                  <span className="w-[68px] text-right text-[13px] font-extrabold tabular-nums text-card-foreground shrink-0">{fmt0(c.monto)}</span>
                </div>
              ))}
            </div>
          ) : (
            <Empty text={t("Nobody has bought this product yet.")} />
          )}
          {compradores.length > 0 && (
            <BotonExcel
              onClick={() =>
                bajarExcel(`who-buys-${(sel.sku || sel.nom).slice(0, 20)}`, [
                  {
                    nombre: t("Who buys this"),
                    filas: [
                      [sel.nom, sel.sku || ""],
                      [],
                      [t("Client"), t("Qty"), t("Revenue"), t("Times"), t("Last order")],
                      ...compradores.map((c): (string | number)[] => [c.cli, c.qty, Number(c.monto.toFixed(2)), c.veces, c.ultima]),
                    ],
                  },
                ])
              }
            />
          )}
        </>
      )}
    </div>
  );
};

// ── SALES VS COLLECTED ────────────────────────────────────────────────────
const SalesVsCollected = () => {
  const { facturas, clientes, vendedores } = useData();
  const { t } = useLang();
  const [por, setPor] = useState<"salesperson" | "client">("salesperson");
  const [desde, setDesde] = useState(primerDiaMes());
  const [hasta, setHasta] = useState(today());

  const filas = useMemo(() => {
    const vendedorPorId = new Map(vendedores.map((v) => [v.id, v.nombre]));
    const vendedorPorCliente = new Map<string, string>();
    for (const c of clientes) {
      if (c.vendedor_id && vendedorPorId.has(c.vendedor_id)) vendedorPorCliente.set(c.nom, vendedorPorId.get(c.vendedor_id)!);
    }
    const m = new Map<string, { nom: string; facturado: number; cobrado: number; docs: number }>();
    for (const f of facturas) {
      const key = por === "client" ? f.cli : vendedorPorCliente.get(f.cli) || "Unassigned";
      const cur = m.get(key) || { nom: key, facturado: 0, cobrado: 0, docs: 0 };
      if ((f.fecha || "") >= desde && (f.fecha || "") <= hasta) {
        cur.facturado += Number(f.total) || 0;
        cur.docs += 1;
      }
      for (const p of f.pagos || []) {
        if ((p.fecha || "") >= desde && (p.fecha || "") <= hasta) cur.cobrado += Number(p.monto) || 0;
      }
      m.set(key, cur);
    }
    return Array.from(m.values())
      .filter((x) => x.facturado > 0 || x.cobrado > 0)
      .sort((a, b) => b.facturado - a.facturado);
  }, [facturas, clientes, vendedores, por, desde, hasta]);

  const totFact = filas.reduce((a, f) => a + f.facturado, 0);
  const totCob = filas.reduce((a, f) => a + f.cobrado, 0);

  return (
    <div>
      <p className="text-[11px] text-muted-foreground mb-3 leading-snug px-1">
        {t("Invoiced vs actually collected in the period. Selling is not the same as getting paid.")}
      </p>
      <div className="flex gap-1.5 p-1 bg-muted rounded-xl mb-3">
        {([{ id: "salesperson", label: "By salesperson" }, { id: "client", label: "By client" }] as const).map((o) => (
          <button
            key={o.id}
            onClick={() => setPor(o.id)}
            className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${por === o.id ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
          >
            {t(o.label)}
          </button>
        ))}
      </div>
      <SelectorPeriodo desde={desde} hasta={hasta} setDesde={setDesde} setHasta={setHasta} />
      {filas.length ? (
        <>
          <div className="bg-card border border-border rounded-3xl overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2.5 border-b-2 border-foreground text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
              <span className="flex-1">{t(por === "client" ? "Client" : "Salesperson")}</span>
              <span className="w-[68px] text-right shrink-0">{t("Invoiced")}</span>
              <span className="w-[68px] text-right shrink-0">{t("Collected")}</span>
              <span className="w-10 text-right shrink-0">%</span>
            </div>
            {filas.map((f, i) => {
              const pct = f.facturado ? Math.round((f.cobrado / f.facturado) * 100) : 0;
              return (
                <div key={f.nom} className={`flex items-center gap-2 px-3 py-2.5 border-b border-border last:border-b-0 ${i % 2 === 1 ? "bg-secondary/40" : ""}`}>
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-bold text-card-foreground break-words leading-tight">{f.nom}</div>
                    <div className="text-[10.5px] text-muted-foreground mt-0.5">{f.docs} {t("invoices")}</div>
                  </div>
                  <span className="w-[68px] text-right text-[12.5px] font-extrabold tabular-nums text-card-foreground shrink-0">{fmt0(f.facturado)}</span>
                  <span className="w-[68px] text-right text-[12.5px] font-extrabold tabular-nums text-primary shrink-0">{fmt0(f.cobrado)}</span>
                  <span className={`w-10 text-right text-[11px] font-extrabold tabular-nums shrink-0 ${pct >= 80 ? "text-primary" : pct >= 50 ? "text-card-foreground" : "text-destructive"}`}>
                    {pct}%
                  </span>
                </div>
              );
            })}
            <div className="flex items-center gap-2 px-3 py-2.5 border-t-2 border-foreground bg-secondary/60">
              <span className="flex-1 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">{t("Total")}</span>
              <span className="w-[68px] text-right text-[13px] font-extrabold tabular-nums text-card-foreground shrink-0">{fmt0(totFact)}</span>
              <span className="w-[68px] text-right text-[13px] font-extrabold tabular-nums text-primary shrink-0">{fmt0(totCob)}</span>
              <span className="w-10 shrink-0" />
            </div>
          </div>
          <p className="text-[10.5px] text-muted-foreground mt-2 px-1 leading-snug">
            {t("Note: collected counts every payment received in the period, including payments for invoices billed earlier — so the % can go over 100.")}
          </p>
          <BotonExcel
            onClick={() =>
              bajarExcel(`sales-vs-collected-${desde}_${hasta}`, [
                {
                  nombre: t("Sales vs Collected"),
                  filas: [
                    [t("Sales vs Collected"), `${fdate(desde)} — ${fdate(hasta)}`],
                    [],
                    [t(por === "client" ? "Client" : "Salesperson"), t("Invoices"), t("Invoiced"), t("Collected"), "%"],
                    ...filas.map((f): (string | number)[] => [
                      f.nom, f.docs, Number(f.facturado.toFixed(2)), Number(f.cobrado.toFixed(2)),
                      f.facturado ? Math.round((f.cobrado / f.facturado) * 100) : 0,
                    ]),
                    [],
                    [t("Total"), "", Number(totFact.toFixed(2)), Number(totCob.toFixed(2))],
                  ],
                },
              ])
            }
          />
        </>
      ) : (
        <Empty text={t("No sales in this period.")} />
      )}
    </div>
  );
};

// ── TOP PRODUCTS (extraido de Inventario para compartirlo con Reports) ────
const TopProductosModal = ({ onClose }: { onClose: () => void }) => {
  const { facturas, almacenes } = useData();
  const [meses, setMeses] = useState<1 | 3>(1);
  const [almacenFiltro, setAlmacenFiltro] = useState<string>("todos");
  const lista = useMemo(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - meses);
    return calcTopProductos(facturas, d.toISOString().slice(0, 10), 15, almacenFiltro);
  }, [facturas, meses, almacenFiltro]);
  return (
    <Modal title="Top Products" onClose={onClose}>
      <div className="flex gap-1.5 p-1 bg-muted rounded-xl mb-3">
        {([1, 3] as const).map((m) => (
          <button
            key={m}
            onClick={() => setMeses(m)}
            className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${meses === m ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
          >
            {m === 1 ? "This month" : "3 months"}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5 p-1 bg-muted rounded-xl mb-3">
        {[{ id: "todos", label: "All" }, ...almacenes.filter((x) => x.activo).map((x) => ({ id: x.id, label: `${x.icono} ${x.nombre}` }))].map((a) => (
          <button
            key={a.id}
            onClick={() => setAlmacenFiltro(a.id)}
            className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${almacenFiltro === a.id ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
          >
            {a.label}
          </button>
        ))}
      </div>
      {lista.length ? (
        <div className="border border-border rounded-3xl overflow-hidden">
          {lista.map((p, i) => {
            const maxMonto = lista[0]?.monto || 1;
            return (
              <div key={p.sku || p.nom} className="flex items-center gap-2.5 px-4 py-2.5 border-b border-border last:border-b-0">
                <div className="w-5 text-center text-xs font-bold text-muted-foreground shrink-0">{i + 1}</div>
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-card-foreground uppercase break-words leading-tight">{p.nom}</div>
                  {p.sku && <div className="text-[9px] font-mono text-primary/60 truncate leading-none mb-1">{p.sku}</div>}
                  <div className="mt-1 h-1 rounded-full overflow-hidden bg-secondary">
                    <div className="h-full rounded-full" style={{ width: `${Math.round((p.monto / maxMonto) * 100)}%`, background: "var(--primary)" }} />
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xs font-bold text-card-foreground tabular-nums">{fmt(p.monto)}</div>
                  <div className="text-[9px] text-muted-foreground">{p.qty.toLocaleString()} u</div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Empty text="No sales in this period." />
      )}
    </Modal>
  );
};

// ── EL HUB ────────────────────────────────────────────────────────────────
// Opcion A del mockup: cuadros por categoria, mismo lenguaje visual que
// Settings e Inventory Tools. Cada cuadro abre una sub-pantalla (con back),
// una modal ya existente, o navega a una ruta.
type ItemReporte = { id: string; em: string; label: string; tipo: "sub" | "modal" | "ruta"; destacado?: boolean };
const SECCIONES_REPORTES: { titulo: string; items: ItemReporte[] }[] = [
  {
    titulo: "Sales",
    items: [
      { id: "sales", em: "📈", label: "Sales Analysis", tipo: "sub", destacado: true },
      { id: "topprod", em: "🏆", label: "Top Products", tipo: "modal" },
      { id: "topcli", em: "👑", label: "Top Clients", tipo: "modal" },
      { id: "dormant", em: "😴", label: "Dormant Clients", tipo: "sub" },
      { id: "freq", em: "🔁", label: "Buying Frequency", tipo: "sub" },
      { id: "bestday", em: "📅", label: "Best Day", tipo: "sub" },
      { id: "whobuys", em: "🔎", label: "Who Buys This", tipo: "sub" },
    ],
  },
  {
    titulo: "Money",
    items: [
      { id: "pl", em: "📊", label: "Income Statement", tipo: "sub" },
      { id: "cash", em: "💵", label: "Cash Flow", tipo: "sub" },
      { id: "tax", em: "🧾", label: "Tax Package", tipo: "modal" },
      { id: "aging", em: "⏳", label: "Aging Report", tipo: "ruta" },
      { id: "com", em: "🤝", label: "Commissions", tipo: "modal" },
      { id: "vscol", em: "💳", label: "Sales vs Collected", tipo: "sub" },
    ],
  },
  {
    titulo: "Inventory",
    items: [
      { id: "missing", em: "📉", label: "Missing Stock", tipo: "modal" },
      { id: "reorder", em: "🔄", label: "Reorder by Vendor", tipo: "modal" },
      { id: "count", em: "📋", label: "Count Sheet", tipo: "modal" },
      { id: "catalog", em: "📖", label: "Catalog", tipo: "modal" },
    ],
  },
];

const TITULOS_SUB: Record<string, string> = {
  sales: "Sales Analysis",
  dormant: "Dormant Clients",
  freq: "Buying Frequency",
  bestday: "Best Day",
  whobuys: "Who Buys This",
  pl: "Income Statement",
  cash: "Cash Flow",
  vscol: "Sales vs Collected",
};

const Reportes = ({ subInicial }: { subInicial?: string | null }) => {
  const { t } = useLang();
  const router = useRouter();
  const [sub, setSub] = useState<string | null>(subInicial || null);
  const [modal, setModal] = useState<string | null>(null);

  // Un link viejo ?tab=pl entra directo al Income Statement.
  useEffect(() => {
    if (subInicial) setSub(subInicial);
  }, [subInicial]);

  const abrir = (it: ItemReporte) => {
    if (it.tipo === "sub") setSub(it.id);
    else if (it.tipo === "modal") setModal(it.id);
    else if (it.id === "aging") router.push("/reportes/facturas-pendientes");
  };

  if (sub) {
    return (
      <div>
        <button
          onClick={() => setSub(null)}
          className="flex items-center gap-1.5 mb-3 text-sm font-bold text-muted-foreground active:scale-95 transition-transform"
        >
          ‹ {t("Reports")}
        </button>
        <h2 className="text-xl font-extrabold tracking-tight text-foreground mb-3">{t(TITULOS_SUB[sub] || "")}</h2>
        {sub === "sales" && <SalesAnalysis />}
        {sub === "dormant" && <DormantClients />}
        {sub === "freq" && <BuyingFrequency />}
        {sub === "bestday" && <BestDay />}
        {sub === "whobuys" && <WhoBuys />}
        {sub === "vscol" && <SalesVsCollected />}
        {(sub === "pl" || sub === "cash") && <PLReport vistaInicial={sub === "cash" ? "cash" : "income"} />}
      </div>
    );
  }

  return (
    <div>
      {SECCIONES_REPORTES.map((sec) => (
        <div key={sec.titulo} className="mb-4">
          <div className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground mb-2 px-1">{t(sec.titulo)}</div>
          <div className="grid grid-cols-3 gap-2">
            {sec.items.map((it) => (
              <button
                key={it.id}
                onClick={() => abrir(it)}
                className={`rounded-3xl px-1.5 py-3 flex flex-col items-center justify-center gap-1.5 min-h-[86px] border active:scale-95 transition-transform ${
                  it.destacado
                    ? "border-transparent text-white bg-gradient-to-br from-[#82a175] via-primary to-[#3c5536]"
                    : "bg-card border-border text-card-foreground"
                }`}
              >
                <span className="text-[21px] leading-none">{it.em}</span>
                <span className="text-[10.5px] font-bold leading-tight text-center px-0.5">{t(it.label)}</span>
              </button>
            ))}
          </div>
        </div>
      ))}

      {modal === "topprod" && <TopProductosModal onClose={() => setModal(null)} />}
      {modal === "topcli" && <TopClientesModal onClose={() => setModal(null)} />}
      {modal === "tax" && <TaxPackageModal onClose={() => setModal(null)} />}
      {modal === "com" && <VendedoresModal onClose={() => setModal(null)} />}
      {modal === "missing" && <FaltantesModal onClose={() => setModal(null)} />}
      {modal === "reorder" && <ReorderModal onClose={() => setModal(null)} />}
      {modal === "count" && <ConteoModal onClose={() => setModal(null)} />}
      {modal === "catalog" && <CatalogoModal onClose={() => setModal(null)} />}
    </div>
  );
};

// Top Clients: la lista ya existia como componente compartido, aqui solo se
// envuelve en una modal igual que en el tab Clientes.
const TopClientesModal = ({ onClose }: { onClose: () => void }) => {
  const { facturas } = useData();
  return (
    <Modal title="Top 10 Clients" onClose={onClose}>
      <TopClientesLista facturas={facturas} />
    </Modal>
  );
};

const TITLES: Record<string, string> = {
  dash: "Dashboard",
  cal: "Calendar",
  fact: "Invoicing",
  cli: "Clients",
  inv: "Inventory",
  ord: "Orders",
  mej: "Improvements",
  usr: "Manage Users",
  rep: "Reports",
  pl: "P&L Report",
  com: "Purchases",
};

// Gestionar Usuarios component
const GestionarUsuarios = () => {
  const [users, setUsers] = useState<
    Array<{ id: string; email: string; created_at: string; last_sign_in_at: string | null; role: "admin" | "visitante" }>
  >([]);
  const [show, setShow] = useState(false);
  const [form, setForm] = useState({ email: "", password: "", role: "visitante" as "admin" | "visitante" });
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  // Fetch users on mount
  useEffect(() => {
    fetchUsers();
  }, []);

  const fetchUsers = async () => {
    try {
      const res = await fetch("/api/admin/users");
      const data = await res.json();
      if (data.users) setUsers(data.users);
    } catch (e) {
      console.error("[v0] Error fetching users:", e);
    }
  };

  const handleCreateUser = async () => {
    if (!form.email.trim() || !form.password.trim()) {
      alert("Email and password are required");
      return;
    }

    setLoading(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.email, password: form.password, action: "create", role: form.role }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error creating user");

      setMessage(`✓ User created: ${form.email}`);
      setForm({ email: "", password: "", role: "visitante" });
      setShow(false);
      await fetchUsers();
    } catch (e) {
      setMessage(`✗ ${e instanceof Error ? e.message : "Error"}`);
    } finally {
      setLoading(false);
    }
  };

  const handleChangeRole = async (email: string, role: "admin" | "visitante") => {
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, action: "setRole", role }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error changing role");
      await fetchUsers();
    } catch (e) {
      alert("Couldn't change the role:\n\n" + (e instanceof Error ? e.message : "Unknown error"));
    }
  };

  const handleDeleteUser = async (userId: string) => {
    if (!confirm("Are you sure you want to permanently delete this user?")) return;
    
    try {
      console.log("[v0] Attempting to delete user:", userId);
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userId, action: "delete" }),
      });

      const data = await res.json();
      console.log("[v0] Delete response:", { ok: res.ok, data });

      if (!res.ok) {
        const errorMessage = data.error || "Couldn't delete the user";
        console.error("[v0] Delete failed:", errorMessage);
        throw new Error(errorMessage);
      }
      
      console.log("[v0] User deleted successfully, refreshing list");
      await fetchUsers();
      alert("User deleted successfully");
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : "Unknown error deleting user";
      console.error("[v0] Delete user catch error:", errorMessage);
      alert("Couldn't delete the user:\n\n" + errorMessage);
    }
  };

  return (
    <div>
      <div className="grid grid-cols-1 gap-2.5 mb-3.5">
        <div className="bg-card rounded-xl p-3.5 border border-border">
          <div className="text-xs text-muted-foreground mb-1">Active users</div>
          <div className="text-2xl font-bold text-card-foreground">{users.length}</div>
        </div>
      </div>
      <AddPillButton className={ADD_PILL_POS} aria-label="Create user" onClick={() => setShow(true)} />

      <div className="bg-card rounded-3xl p-3.5 border border-border mb-20">
        {users.length === 0 ? (
          <Empty text="No users. Tap the + button to create one." />
        ) : (
          users.map((u) => (
            <div key={u.id} className="bg-background rounded-xl p-2.5 mb-2.5 flex items-center justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="text-sm font-bold text-card-foreground truncate">{u.email}</div>
                <div className="text-xs text-muted-foreground mb-1">
                  Created: {new Date(u.created_at).toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric" })}
                </div>
                <button
                  onClick={() => handleChangeRole(u.email, u.role === "admin" ? "visitante" : "admin")}
                  className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                    u.role === "admin" ? "bg-secondary text-secondary-foreground" : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {u.role === "admin" ? "Admin (full access)" : "Viewer (view only)"} · change
                </button>
              </div>
              <button
                onClick={() => handleDeleteUser(u.email)}
                className="px-2.5 py-1 rounded-lg backdrop-blur-md bg-red-50/80 border border-red-200/60 text-destructive text-xs font-bold shrink-0"
              >
                Delete
              </button>
            </div>
          ))
        )}
      </div>


      {show && (
        <Modal
          title="Create New User"
          onClose={() => {
            setShow(false);
            setForm({ email: "", password: "", role: "visitante" });
            setMessage("");
          }}
        >
          <Field label="Email *">
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="user@example.com"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Password *">
            <input
              type="password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="Strong password"
              className="w-full px-3 py-2.5 rounded-xl border border-input bg-card text-card-foreground text-base outline-none focus:ring-2 focus:ring-ring"
            />
          </Field>
          <Field label="Permissions *">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setForm({ ...form, role: "admin" })}
                className={`flex-1 px-3 py-2.5 rounded-xl text-sm font-bold border ${
                  form.role === "admin"
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-card text-secondary-foreground border-border"
                }`}
              >
                Admin (full access)
              </button>
              <button
                type="button"
                onClick={() => setForm({ ...form, role: "visitante" })}
                className={`flex-1 px-3 py-2.5 rounded-xl text-sm font-bold border ${
                  form.role === "visitante"
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-card text-secondary-foreground border-border"
                }`}
              >
                Viewer (view only)
              </button>
            </div>
          </Field>
          {message && (
            <div className={`text-sm ${message.startsWith("✓") ? "text-green-600" : "text-destructive"}`}>
              {message}
            </div>
          )}
          <div className="flex gap-2.5 mt-3.5">
            <button
              onClick={() => {
                setShow(false);
                setForm({ email: "", password: "", role: "visitante" });
                setMessage("");
              }}
              className={`flex-1 px-4 py-2.5 rounded-full font-medium text-sm ${GLASS_BTN}`}
            >
              Cancel
            </button>
            <button
              onClick={handleCreateUser}
              disabled={loading}
              className="flex-1 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-sm disabled:opacity-50"
            >
              {loading ? "Creating..." : "Create User"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
};

function AppContent() {
  const [tab, setTab] = useState("dash");
  // Sub-reporte con el que abrir el hub de Reports (solo lo usa el redirect
  // de ?tab=pl; entrar por el bottom nav abre el hub en su grid).
  const [repSub, setRepSub] = useState<string | null>(null);
  const { loading, role, refreshAll, empresa } = useData();
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [email, setEmail] = useState("");
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [showVendedoresGlobal, setShowVendedoresGlobal] = useState(false);
  const [showAlmacenesGlobal, setShowAlmacenesGlobal] = useState(false);
  const [showEmpresaGlobal, setShowEmpresaGlobal] = useState(false);
  const [showPlantillasGlobal, setShowPlantillasGlobal] = useState(false);
  const [showAppearanceGlobal, setShowAppearanceGlobal] = useState(false);
  const [showNominaGlobal, setShowNominaGlobal] = useState(false);
  const { theme, setTheme } = useTheme();
  const { t } = useLang();
  const mainRef = useRef<HTMLDivElement>(null);
  const didSyncUrlRef = useRef(false);

  // --- Pull to refresh (jalar hacia abajo desde el tope recarga los datos) ---
  const [pull, setPull] = useState(0); // px que se ha jalado
  const [pulling, setPulling] = useState(false); // dedo abajo (sin animar altura)
  const [refreshing, setRefreshing] = useState(false);
  const pullStartY = useRef<number | null>(null);
  const PULL_THRESHOLD = 80; // menos sensible: hay que jalar mas para disparar

  const onPullStart = (e: React.TouchEvent) => {
    if (refreshing) return;
    if (mainRef.current && mainRef.current.scrollTop <= 0) {
      pullStartY.current = e.touches[0].clientY;
      setPulling(true);
    } else {
      pullStartY.current = null;
    }
  };
  const onPullMove = (e: React.TouchEvent) => {
    if (pullStartY.current === null || refreshing) return;
    if (mainRef.current && mainRef.current.scrollTop > 0) {
      pullStartY.current = null;
      setPull(0);
      setPulling(false);
      return;
    }
    const dy = e.touches[0].clientY - pullStartY.current;
    // Resistencia: la pantalla baja menos que el dedo, como en iOS
    setPull(dy > 0 ? Math.min(dy * 0.35, 110) : 0);
  };
  const onPullEnd = async () => {
    setPulling(false);
    pullStartY.current = null;
    if (pull >= PULL_THRESHOLD && !refreshing) {
      setRefreshing(true);
      setPull(PULL_THRESHOLD);
      try {
        await refreshAll();
      } finally {
        setRefreshing(false);
        setPull(0);
      }
    } else {
      setPull(0);
    }
  };

  // Leer parámetro de URL para establecer el tab. "pl" ya no es una pestaña
  // propia (2026-08-01): los links viejos abren Reports parado en el Income
  // Statement, para no romper screenshots ni enlaces guardados.
  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab");
      if (tabParam === "pl") {
        setTab("rep");
        setRepSub("pl");
      } else if (tabParam && ALL_TAB_IDS.includes(tabParam)) {
        setTab(tabParam);
      }
    }
  }, []);

  // Mantener la URL en sync con la pestaña activa, para que "Back" desde
  // otras paginas regrese a la pestaña correcta. Se omite la primera
  // ejecucion para no pisar el parametro "tab" leido al montar.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!didSyncUrlRef.current) {
      didSyncUrlRef.current = true;
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("tab") !== tab) {
      router.replace(`/?tab=${tab}`, { scroll: false });
    }
  }, [tab, router]);

  // Restaurar la posicion de scroll guardada al entrar/cambiar de pestaña
  useEffect(() => {
    const saved = sessionStorage.getItem(`ph_scroll_${tab}`);
    if (mainRef.current) {
      mainRef.current.scrollTop = saved ? Number(saved) : 0;
    }
  }, [tab]);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email || "")).catch(() => {});
  }, [supabase]);

  // Un visitante no tiene acceso a Usuarios; si quedo esa pestaña activa, regresa a Inicio
  useEffect(() => {
    if (role === "visitante" && tab === "usr") setTab("dash");
  }, [role, tab]);

  // El sub-reporte del redirect ?tab=pl se consume una sola vez: al salir de
  // Reports se olvida, para que volver a la pestaña abra el hub y no rebote
  // al Income Statement cada vez (solo se renderiza el panel activo, asi que
  // salir de la pestaña desmonta Reportes y perderia su estado interno).
  useEffect(() => {
    if (tab !== "rep" && repSub) setRepSub(null);
  }, [tab, repSub]);

  // Los widgets del Home navegan entre tabs con este evento (Dashboard no
  // recibe setTab como prop) — ver goTab en el Dashboard.
  useEffect(() => {
    const fn = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id === "pl") { setTab("rep"); setRepSub("pl"); return; }
      if (ALL_TAB_IDS.includes(id)) setTab(id);
    };
    window.addEventListener("ph:goto-tab", fn);
    return () => window.removeEventListener("ph:goto-tab", fn);
  }, []);

  const signOut = async () => {
    await supabase.auth.signOut();
    router.replace("/auth/login");
  };

  const panels: Record<string, ReactNode> = {
    dash: <Dashboard />,
    cal: <Calendario />,
    fact: <Facturas />,
    cli: <Clientes />,
    inv: <Inventario />,
    ord: <Ordenes />,
    mej: <Mejoras />,
    usr: role === "admin" ? <GestionarUsuarios /> : <Dashboard />,
    rep: <Reportes subInicial={repSub} />,
    com: <Compras />,
  };

  // "More" (⋯) se queda solo con las tablas operativas del negocio (2026-07-24,
  // pedido explicito del usuario: "esas son tablas del app, lo demas son
  // configuraciones") — Appearance/Company Profile/Document Templates/Manage
  // Users se movieron al grid de "Settings" (la ruedita), ver SETTINGS_ITEMS.
  const MORE_ITEMS = [
    { id: "mej", label: t("Improvements"), icon: NAV_ICONS.mej },
    { id: "ven", label: t("Salespeople"), icon: NAV_ICONS.ven },
    // Payroll (2026-07-27): tabla operativa como Salespeople, solo admin —
    // los sueldos son el dato mas sensible de la app.
    ...(role === "admin" ? [{ id: "pay", label: t("Payroll"), icon: NAV_ICONS.pay }] : []),
    { id: "alm", label: t("Warehouses"), icon: NAV_ICONS.alm },
  ];

  const SETTINGS_ITEMS = [
    { id: "thm", label: t("Appearance"), icon: NAV_ICONS.thm },
    ...(role === "admin" ? [{ id: "emp", label: t("Company Profile"), icon: NAV_ICONS.emp }] : []),
    ...(role === "admin" ? [{ id: "tpl", label: t("Document Templates"), icon: NAV_ICONS.tpl }] : []),
    ...(role === "admin" ? [{ id: "usr", label: t("Manage Users"), icon: NAV_ICONS.usr }] : []),
  ];

  return (
    <div className="max-w-[480px] mx-auto min-h-svh flex flex-col bg-background">
      <header
        className="bg-card border-b border-border px-4 py-2.5 flex items-center justify-between sticky top-0 z-[5]"
        style={{ paddingTop: "calc(0.625rem + env(safe-area-inset-top))" }}
      >
        <div className="flex items-center gap-2.5">
          <img
            src={empresa.logo || "/logo.png"}
            alt={empresa.nombre}
            className="w-12 h-12 object-contain"
          />
          <div>
            <div className="text-base font-bold text-primary leading-tight">
              {empresa.nombre}
            </div>
            {empresa.eslogan && (
              <div className="text-xs text-accent font-medium tracking-wide">
                {empresa.eslogan}
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-right hidden xs:block">
            <div className="text-xs text-muted-foreground font-medium">
              {t(TITLES[tab])}
            </div>
            {email && (
              <div className="text-[10px] text-muted-foreground/70 truncate max-w-[120px]">
                {email}
              </div>
            )}
          </div>
          <button
            onClick={() => setShowSettingsMenu(true)}
            aria-label="Settings"
            className="shrink-0 w-9 h-9 rounded-lg border border-border bg-background flex items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              {NAV_ICONS.set.split("|").map((d, i) => <path key={i} d={d} />)}
            </svg>
          </button>
          <div className="relative">
            <button
              onClick={() => setShowMoreMenu((v) => !v)}
              aria-label="More"
              className={`shrink-0 w-9 h-9 rounded-lg border border-border bg-background flex items-center justify-center ${showMoreMenu ? "text-primary" : "text-muted-foreground hover:text-foreground"}`}
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
                <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
              </svg>
            </button>
            {showMoreMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setShowMoreMenu(false)} />
                <div className="absolute right-0 top-full mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg overflow-hidden w-44">
                  {MORE_ITEMS.map((it) => (
                    <button
                      key={it.id}
                      onClick={() => {
                        setShowMoreMenu(false);
                        if (it.id === "ven") setShowVendedoresGlobal(true);
                        else if (it.id === "alm") setShowAlmacenesGlobal(true);
                        else if (it.id === "pay") setShowNominaGlobal(true);
                        else setTab(it.id);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 text-left text-sm hover:bg-muted border-b border-border last:border-b-0 ${tab === it.id ? "font-bold text-primary" : "text-card-foreground"}`}
                    >
                      <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                        {it.icon.split("|").map((d, i) => <path key={i} d={d} />)}
                      </svg>
                      {it.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <button
            onClick={signOut}
            aria-label="Sign out"
            className="shrink-0 w-9 h-9 rounded-lg border border-border bg-background flex items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </div>
      </header>
      {loading && (
        <div className="bg-secondary text-secondary-foreground text-center text-xs py-1.5">
          {t("Loading data...")}
        </div>
      )}
      <main
        ref={mainRef}
        className="flex-1 p-3 pb-24 overflow-y-auto"
        onScroll={(e) => sessionStorage.setItem(`ph_scroll_${tab}`, String(e.currentTarget.scrollTop))}
        onTouchStart={onPullStart}
        onTouchMove={onPullMove}
        onTouchEnd={onPullEnd}
        onTouchCancel={onPullEnd}
      >
        {/* Indicador de pull-to-refresh: empuja el contenido hacia abajo */}
        <div
          className="flex flex-col items-center justify-center overflow-hidden"
          style={{
            height: pull,
            transition: pulling ? "none" : "height 0.25s ease",
          }}
        >
          {/* Spinner estilo iOS con anillo de progreso: el anillo se completa
              exactamente al llegar al umbral — ahi ya puede soltar. */}
          {(() => {
            const progress = Math.min(1, pull / PULL_THRESHOLD);
            const ready = progress >= 1;
            const R = 15;
            const CIRC = 2 * Math.PI * R;
            return (
              <div className="relative flex items-center justify-center" style={{ width: 38, height: 38 }}>
                {!refreshing && (
                  <svg width={38} height={38} viewBox="0 0 38 38" className="absolute inset-0" style={{ opacity: Math.min(1, pull / 20) }}>
                    <circle cx={19} cy={19} r={R} fill="none" stroke="currentColor" strokeWidth={2} className="text-border" />
                    <circle
                      cx={19} cy={19} r={R} fill="none"
                      stroke="currentColor" strokeWidth={2} strokeLinecap="round"
                      className={ready ? "text-primary" : "text-muted-foreground"}
                      strokeDasharray={CIRC}
                      strokeDashoffset={CIRC * (1 - progress)}
                      transform="rotate(-90 19 19)"
                    />
                  </svg>
                )}
                <svg
                  width={22}
                  height={22}
                  viewBox="0 0 24 24"
                  className={refreshing ? "animate-spin" : ""}
                  style={
                    refreshing
                      ? { animationDuration: "0.9s" }
                      : { transform: `rotate(${pull * 2.5}deg) scale(${ready ? 1.15 : 1})`, opacity: Math.min(1, pull / PULL_THRESHOLD), transition: "scale 0.15s" }
                  }
                >
                  {Array.from({ length: 12 }).map((_, i) => (
                    <rect
                      key={i}
                      x={11.25}
                      y={1.5}
                      width={1.5}
                      height={6}
                      rx={0.75}
                      fill="currentColor"
                      className={!refreshing && pull >= PULL_THRESHOLD ? "text-primary" : "text-muted-foreground"}
                      opacity={(i + 1) / 12}
                      transform={`rotate(${i * 30} 12 12)`}
                    />
                  ))}
                </svg>
              </div>
            );
          })()}
        </div>
        {panels[tab]}
      </main>
      <BottomNav active={tab} onSelect={setTab} hiddenTabs={role === "visitante" ? ["usr"] : []} />
      {showVendedoresGlobal && <VendedoresModal onClose={() => setShowVendedoresGlobal(false)} />}
      {showNominaGlobal && <NominaModal onClose={() => setShowNominaGlobal(false)} />}
      {showAlmacenesGlobal && <AlmacenesModal onClose={() => setShowAlmacenesGlobal(false)} />}
      {showEmpresaGlobal && <EmpresaModal onClose={() => setShowEmpresaGlobal(false)} />}
      {showPlantillasGlobal && <PlantillasModal onClose={() => setShowPlantillasGlobal(false)} />}
      {showAppearanceGlobal && <AppearanceModal theme={theme} setTheme={setTheme} onClose={() => setShowAppearanceGlobal(false)} />}
      {showSettingsMenu && (
        <SettingsModal
          items={SETTINGS_ITEMS}
          onClose={() => setShowSettingsMenu(false)}
          onSelect={(id) => {
            setShowSettingsMenu(false);
            if (id === "emp") setShowEmpresaGlobal(true);
            else if (id === "tpl") setShowPlantillasGlobal(true);
            else if (id === "thm") setShowAppearanceGlobal(true);
            else setTab(id);
          }}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <DataProvider>
      <AppContent />
    </DataProvider>
  );
}
