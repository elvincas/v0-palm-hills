// PDF del remito. Mismo patron que /api/notas-credito/[id]/pdf: se genera en
// el servidor porque window.print() no funciona en Safari de iPhone.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { renderRemitoPdf, LineaRemito } from "@/lib/pdf/cuenta-pdf";
import { EMPRESA_DEFAULT, empresaContacto } from "@/lib/empresa";
import { almacenInfo, type Almacen } from "@/lib/almacenes";

export const runtime = "nodejs";

const fdate = (s?: string | null) => {
  if (!s) return "";
  const [y, m, d] = s.split("-");
  return `${m}/${d}/${y}`;
};

interface LineaGuardada {
  prodNom?: string;
  sku?: string;
  qty?: number;
  qtyEnviada?: number;
  almacen?: string;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: r, error } = await supabase.from("remitos").select("*").eq("id", id).single();
  if (error || !r) {
    return NextResponse.json({ error: "Remito not found" }, { status: 404 });
  }

  const [{ data: empresaRow }, { data: almacenes }] = await Promise.all([
    supabase.from("empresa").select("*").eq("id", 1).maybeSingle(),
    supabase.from("almacenes").select("*").order("orden"),
  ]);
  const empresa = empresaRow || EMPRESA_DEFAULT;

  let logo: Buffer | undefined;
  try {
    if (empresa.logo) {
      logo = Buffer.from(empresa.logo.split(",")[1] || "", "base64");
    } else {
      const logoRes = await fetch(new URL("/logo.png", request.url));
      if (logoRes.ok) logo = Buffer.from(await logoRes.arrayBuffer());
    }
  } catch { /* sin logo */ }

  const guardadas = (r.lineas || []) as LineaGuardada[];
  // Mismo orden que la pantalla: SKU A-Z (numerico), luego nombre.
  const lineas: LineaRemito[] = [...guardadas]
    .sort(
      (a, b) =>
        (a.sku || "").localeCompare(b.sku || "", "en", { numeric: true }) ||
        (a.prodNom || "").localeCompare(b.prodNom || "", "en"),
    )
    .map((l) => ({
      prodNom: l.prodNom || "",
      sku: l.sku || undefined,
      qty: Number(l.qtyEnviada ?? l.qty ?? 0),
    }));

  const pdf = await renderRemitoPdf({
    num: r.num,
    ordenNum: r.orden_num,
    fecha: fdate(r.fecha),
    cliente: r.cli || "",
    almacen: almacenInfo((almacenes || []) as Almacen[], guardadas[0]?.almacen).nombre,
    lineas,
    mensaje: empresa.mensaje_remito || undefined,
    logo,
    empresaNombre: empresa.nombre,
    empresaContacto: empresaContacto(empresa) || undefined,
  });

  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="Remito-${r.num}.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}
