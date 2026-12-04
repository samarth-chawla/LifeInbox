import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { extractFile } from "../../server/uploads/extract.ts";

const require = createRequire(import.meta.url);
assert.ok(GlobalFonts.registerFromPath(require.resolve("pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf"), "LifeInboxFixture"));

function pdfStream(dictionary, bytes) {
  const data = Buffer.from(bytes);
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`), data, Buffer.from("\nendstream")]);
}

function pdfFixture(pageResources, drawing, resource) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 180] /Resources << ${pageResources} >> /Contents 4 0 R >>`,
    pdfStream("", drawing), resource,
  ];
  const parts = [Buffer.from("%PDF-1.4\n")];
  const offsets = ["0000000000 65535 f \n"];
  let length = parts[0].length;
  for (const [index, object] of objects.entries()) {
    const part = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(object), Buffer.from("\nendobj\n")]);
    offsets.push(`${String(length).padStart(10, "0")} 00000 n \n`);
    parts.push(part);
    length += part.length;
  }
  parts.push(Buffer.from(`xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function screenshot() {
  const canvas = createCanvas(900, 220);
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "black";
  context.font = "bold 64px LifeInboxFixture";
  context.fillText("PRIVATE RECEIPT", 45, 135);
  return canvas;
}

test("normalizes UTF-8 text and bounds stored output", async () => {
  assert.equal(await extractFile(Buffer.from("  First\t line\r\nSecond line  "), "text/plain"), "First line\nSecond line");
  assert.equal((await extractFile(Buffer.from("x".repeat(220_000)), "text/plain")).length, 200_000);
});

test("extracts a PDF text layer", async () => {
  const pdf = pdfFixture("/Font << /F1 5 0 R >>", "BT /F1 24 Tf 50 90 Td (Private invoice 1234) Tj ET",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  assert.equal(await extractFile(pdf, "application/pdf"), "Private invoice 1234");
});

test("runs OCR locally on a screenshot and a scanned PDF", { timeout: 60_000 }, async () => {
  const image = screenshot();
  assert.match(await extractFile(image.toBuffer("image/png"), "image/png"), /PRIVATE RECEIPT/i);
  const resource = pdfStream(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height}` +
    " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", image.toBuffer("image/jpeg"));
  const scan = pdfFixture("/XObject << /Im1 5 0 R >>", "q 720 0 0 176 0 0 cm /Im1 Do Q", resource);
  assert.match(await extractFile(scan, "application/pdf"), /PRIVATE RECEIPT/i);
});

test("returns safe failures for corrupt files and blank images", { timeout: 45_000 }, async () => {
  await assert.rejects(extractFile(Buffer.from("%PDF-1.4\ncorrupt"), "application/pdf"), { code: "FILE_INVALID_CONTENT" });
  const blank = createCanvas(200, 200);
  const context = blank.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, 200, 200);
  await assert.rejects(extractFile(blank.toBuffer("image/png"), "image/png"), { code: "NO_TEXT" });
});
