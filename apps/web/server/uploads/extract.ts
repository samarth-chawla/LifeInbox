import "server-only";
import { createRequire } from "node:module";
import { dirname, sep } from "node:path";
import type { Worker } from "tesseract.js";
import { matchesFileSignature } from "./validation.ts";

const require = createRequire(import.meta.url);
const maxTextLength = 200_000;
const maxImagePixels = 16_000_000;
const maxPdfPages = 60;
const maxScannedPages = 5;

export class FileExtractionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function normalize(text: string) {
  return text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\t\n]/gu, " ")
    .replace(/[^\S\n]+/gu, " ").replace(/^ | $/gm, "")
    .replace(/\n{3,}/g, "\n\n").trim().normalize("NFC").slice(0, maxTextLength).toWellFormed();
}

async function readImage(bytes: Buffer) {
  const { default: sharp } = await import("sharp");
  const image = sharp(bytes, { limitInputPixels: maxImagePixels, failOn: "error" });
  try {
    const { width, height } = await image.metadata();
    if (!width || !height) throw new FileExtractionError("FILE_INVALID_CONTENT");
    if (width * height > maxImagePixels) throw new FileExtractionError("FILE_LIMIT_EXCEEDED");
    return await image.autoOrient().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" }).grayscale().png().toBuffer();
  } catch (error) {
    if (error instanceof FileExtractionError) throw error;
    const exceedsPixels = error instanceof Error && error.message.includes("exceeds pixel limit");
    throw new FileExtractionError(exceedsPixels ? "FILE_LIMIT_EXCEEDED" : "FILE_INVALID_CONTENT");
  }
}

async function readPdf(bytes: Buffer, recognize: (png: Buffer) => Promise<string>) {
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = await import("@napi-rs/canvas");
  const assets = dirname(require.resolve("pdfjs-dist/package.json")).split(sep).join("/");
  const task = pdf.getDocument({
    data: Uint8Array.from(bytes), stopAtErrors: true, enableXfa: false, useWorkerFetch: false,
    verbosity: pdf.VerbosityLevel.ERRORS,
    maxImageSize: maxImagePixels, canvasMaxAreaInBytes: maxImagePixels * 4,
    cMapUrl: `${assets}/cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${assets}/standard_fonts/`, wasmUrl: `${assets}/wasm/`,
  });
  try {
    const document = await task.promise;
    if (document.numPages > maxPdfPages) throw new FileExtractionError("FILE_LIMIT_EXCEEDED");
    let scannedPages = 0;
    let text = "";
    for (let number = 1; number <= document.numPages && text.length < maxTextLength; number++) {
      const page = await document.getPage(number);
      try {
        const content = await page.getTextContent();
        let pageText = normalize(content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join(""));
        if (!pageText) {
          if (++scannedPages > maxScannedPages) throw new FileExtractionError("FILE_LIMIT_EXCEEDED");
          const original = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: Math.min(2.5, 2400 / Math.max(original.width, original.height)) });
          const width = Math.ceil(viewport.width);
          const height = Math.ceil(viewport.height);
          if (width < 1 || height < 1 || !Number.isFinite(width * height)) throw new FileExtractionError("FILE_INVALID_CONTENT");
          const canvas = createCanvas(width, height);
          try {
            await page.render({
              canvas: canvas as unknown as HTMLCanvasElement, viewport, annotationMode: pdf.AnnotationMode.DISABLE,
            }).promise;
            pageText = await recognize(canvas.toBuffer("image/png"));
          } finally {
            canvas.width = 1;
            canvas.height = 1;
          }
        }
        if (pageText) text += `${pageText}\n\n`;
      } finally {
        page.cleanup();
      }
    }
    return normalize(text);
  } catch (error) {
    if (error instanceof FileExtractionError) throw error;
    throw new FileExtractionError("FILE_INVALID_CONTENT");
  } finally {
    await task.destroy();
  }
}

export async function extractFile(bytes: Buffer, mime: string) {
  if (!await matchesFileSignature(bytes, mime)) throw new FileExtractionError("FILE_INVALID_CONTENT");
  let worker: Worker | undefined;
  async function recognize(png: Buffer) {
    try {
      if (!worker) {
        const { createWorker, OEM } = await import("tesseract.js");
        const langPath = dirname(require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
        worker = await createWorker("eng", OEM.LSTM_ONLY, { langPath, cacheMethod: "none" });
      }
      const { data } = await worker.recognize(png);
      return normalize(data.text);
    } catch {
      throw new FileExtractionError("FILE_PROCESSOR_UNAVAILABLE");
    }
  }

  try {
    let text;
    if (mime === "text/plain") text = normalize(new TextDecoder().decode(bytes));
    else if (mime === "application/pdf") text = await readPdf(bytes, recognize);
    else if (mime === "image/png" || mime === "image/jpeg" || mime === "image/webp") text = await recognize(await readImage(bytes));
    else throw new FileExtractionError("FILE_INVALID_CONTENT");
    if (!text) throw new FileExtractionError("NO_TEXT");
    return text;
  } finally {
    await worker?.terminate();
  }
}
