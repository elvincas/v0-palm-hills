// Test del PDF de remito: npx tsx scripts/test-remito.ts
// Genera uno corto y uno largo (varias hojas) y verifica el contenido.
import { writeFileSync } from "fs";
import { renderRemitoPdf } from "../lib/pdf/cuenta-pdf";
import { PDFParse } from "pdf-parse";

async function main() {
  const base = { num: 5123, ordenNum: 412, fecha: "12/16/2026", cliente: "Viva Pharmacy", almacen: "Castillo", empresaNombre: "Palm Hills", mensaje: "Thank you!" };
  const corto = await renderRemitoPdf({ ...base, lineas: [{ prodNom: "Bronquina caja", sku: "BT-056", qty: 6 }, { prodNom: "Nutrisse 51U", qty: 2 }] });
  const largo = await renderRemitoPdf({ ...base, lineas: Array.from({ length: 70 }, (_, i) => ({ prodNom: `Producto ${i + 1}`, sku: `SK-${i + 1}`, qty: 1 })) });
  writeFileSync("scripts/test-remito-corto.pdf", corto);
  writeFileSync("scripts/test-remito-largo.pdf", largo);
  for (const [nom, buf] of [["corto", corto], ["largo", largo]] as const) {
    const r = await new PDFParse({ data: new Uint8Array(buf) }).getText();
    const t = r.text;
    const ok = (c: boolean, m: string) => { if (!c) { console.error(`FAIL ${nom}: ${m}`); process.exitCode = 1; } };
    ok(t.includes("REMITO #5123"), "titulo");
    ok(t.includes("VIVA PHARMACY"), "cliente");
    ok(t.includes("Received by"), "firma");
    ok(!t.includes("$"), "no debe llevar precios");
    console.log(`${nom}: ${r.pages.length} hoja(s), total units ${nom === "corto" ? 8 : 70}: ${t.includes(nom === "corto" ? "8" : "70")}`);
  }
}
main();
