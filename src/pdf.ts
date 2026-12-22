/**
 * roam-ui-fly — PDF export.
 *
 * Assembles one full-bleed JPEG page per captured slide frame into a
 * multi-page PDF, written by hand: every page carries a single DCTDecode
 * image XObject drawn across its MediaBox. No dependencies.
 *
 * Page size follows the captured frame's natural pixel dimensions (read
 * from the JPEG header), so Retina-scale captures still render undistorted.
 */

import { readFile, writeFile } from "node:fs/promises";
import { imageSize } from "./frames.ts";

export interface PdfOptions {
  /** Absolute JPEG paths, one per page, in order. */
  images: string[];
  /** Absolute output path (…/slides.pdf). */
  outFile: string;
  /** Document title (PDF metadata). */
  title: string;
}

export interface PdfResult {
  file: string;
  pages: number;
  width: number;
  height: number;
}

/** PDF string escaping for literal strings. */
function pdfStr(s: string): string {
  return `(${s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")})`;
}

export async function buildPdf(opts: PdfOptions): Promise<PdfResult> {
  const { images, outFile, title } = opts;
  if (images.length === 0) throw new Error("no images for PDF");

  const buffers = await Promise.all(images.map((f) => readFile(f)));
  // All frames share one capture size; page 1 defines the page box.
  const [pageW, pageH] = imageSize(buffers[0]);

  // Object numbering:
  //   1 Catalog, 2 Pages, 3 Info, then 4..N pages, then per page
  //   [content, image] pairs. The Info dict must be an indirect object.
  const pageObj = (i: number) => 4 + i;
  const contentObj = (i: number) => 4 + images.length + i * 2;
  const imageObj = (i: number) => 5 + images.length + i * 2;
  const count = 3 + images.length * 3;

  const objects: Array<{ num: number; body: string }> = [];
  objects.push({
    num: 1,
    body:
      `<< /Type /Catalog /Pages 2 0 R ` +
      `/ViewerPreferences << /FitWindow true /DisplayDocTitle true >> ` +
      `/PageMode /UseNone >>`,
  });
  objects.push({
    num: 2,
    body:
      `<< /Type /Pages /Kids [${images.map((_, i) => `${pageObj(i)} 0 R`).join(" ")}] ` +
      `/Count ${images.length} >>`,
  });
  objects.push({ num: 3, body: `<< /Title ${pdfStr(title)} /Creator (roam-ui-fly) >>` });

  buffers.forEach((buf, i) => {
    objects.push({
      num: pageObj(i),
      body:
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
        `/Resources << /XObject << /Im0 ${imageObj(i)} 0 R >> /ProcSet [/PDF /ImageC] >> ` +
        `/Contents ${contentObj(i)} 0 R >>`,
    });
    const stream = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
    objects.push({
      num: contentObj(i),
      body: `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    });
    objects.push({
      num: imageObj(i),
      body:
        `<< /Type /XObject /Subtype /Image /Width ${pageW} /Height ${pageH} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ` +
        `/Length ${buf.length} >>\nstream\n`,
      // JPEG bytes are appended raw after the stream keyword (binary blob).
      binary: buf,
    } as PdfObject);
  });

  // ---- serialize with xref -----------------------------------------------
  let head = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  let tail = "";
  const offsets: number[] = [];
  const bodyParts: Buffer[] = [];
  let pos = Buffer.byteLength(head);

  for (const obj of objects) {
    const num: number = obj.num;
    const body: string = obj.body;
    const binary: Buffer | undefined = (obj as PdfObject).binary;
    offsets[num - 1] = pos;
    const header = Buffer.from(`${num} 0 obj\n${body}`, "latin1");
    bodyParts.push(header);
    pos += header.length;
    if (binary) {
      bodyParts.push(binary);
      pos += binary.length;
      const end = Buffer.from("\nendstream\nendobj\n", "latin1");
      bodyParts.push(end);
      pos += end.length;
    } else {
      const end = Buffer.from("endobj\n", "latin1");
      bodyParts.push(end);
      pos += end.length;
    }
  }

  const xrefPos = pos;
  let xref = `xref\n0 ${count + 1}\n0000000000 65535 f \n`;
  for (let i = 0; i < count; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  tail =
    xref +
    `trailer\n<< /Size ${count + 1} /Root 1 0 R /Info 3 0 R >>\n` +
    `startxref\n${xrefPos}\n%%EOF\n`;

  await writeFile(outFile, Buffer.concat([Buffer.from(head, "latin1"), ...bodyParts, Buffer.from(tail, "latin1")]));

  return { file: outFile, pages: images.length, width: pageW, height: pageH };
}

interface PdfObject {
  num: number;
  body: string;
  binary?: Buffer;
}
