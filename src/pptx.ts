/**
 * roam-ui-fly — PowerPoint export.
 *
 * Builds a minimal but valid .pptx from the captured slide frames: one
 * full-bleed JPEG picture per slide on a 16:9 slide, hand-written OOXML
 * parts zipped in pure Node (zlib deflate + CRC32). No dependencies.
 */

import { readFile, writeFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { imageSize } from "./frames.ts";

export interface PptxOptions {
  /** Absolute JPEG paths, one per slide, in order. */
  images: string[];
  /** Absolute output path (…/slides.pptx). */
  outFile: string;
  /** Deck title. */
  title: string;
}

export interface PptxResult {
  file: string;
  slides: number;
  width: number;
  height: number;
}

const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
};
const REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const xml = (s: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`;

/** Standard 16:9 slide width in EMUs; height derived from the frame aspect. */
const SLIDE_CX = 12_192_000;

const EMPTY_GROUP = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;

function contentTypes(n: number): string {
  return xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="jpg" ContentType="image/jpeg"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
${Array.from({ length: n }, (_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("\n")}
</Types>`);
}

function theme(): string {
  return xml(`<a:theme xmlns:a="${NS.a}" name="roam-ui-fly">
<a:themeElements>
<a:clrScheme name="roam-ui-fly">
<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="1F2937"/></a:dk2>
<a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
<a:accent1><a:srgbClr val="4F8CFF"/></a:accent1>
<a:accent2><a:srgbClr val="22D3EE"/></a:accent2>
<a:accent3><a:srgbClr val="A78BFA"/></a:accent3>
<a:accent4><a:srgbClr val="34D399"/></a:accent4>
<a:accent5><a:srgbClr val="FBBF24"/></a:accent5>
<a:accent6><a:srgbClr val="F472B6"/></a:accent6>
<a:hlink><a:srgbClr val="4F8CFF"/></a:hlink>
<a:folHlink><a:srgbClr val="A855F7"/></a:folHlink>
</a:clrScheme>
<a:fontScheme name="roam-ui-fly">
<a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
</a:fontScheme>
<a:fmtScheme name="roam-ui-fly">
<a:fillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:tint val="65000"/></a:schemeClr></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill>
</a:fillStyleLst>
<a:lnStyleLst>
<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>
<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>
<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>
</a:lnStyleLst>
<a:effectStyleLst>
<a:effectStyle><a:effectLst/></a:effectStyle>
<a:effectStyle><a:effectLst/></a:effectStyle>
<a:effectStyle><a:effectLst/></a:effectStyle>
</a:effectStyleLst>
<a:bgFillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:tint val="65000"/></a:schemeClr></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill>
</a:bgFillStyleLst>
</a:fmtScheme>
</a:themeElements>
</a:theme>`);
}

function slideMaster(): string {
  return xml(`<p:sldMaster xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}">
<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="0B0E14"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
<p:spTree>${EMPTY_GROUP}</p:spTree></p:cSld>
<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`);
}

function slideLayout(): string {
  return xml(`<p:sldLayout xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" type="blank" preserve="1">
<p:cSld name="Blank"><p:spTree>${EMPTY_GROUP}</p:spTree></p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`);
}

function presentation(n: number, slideCy: number): string {
  return xml(`<p:presentation xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}">
<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
<p:sldIdLst>
${Array.from({ length: n }, (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("\n")}
</p:sldIdLst>
<p:sldSz cx="${SLIDE_CX}" cy="${slideCy}"/>
<p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`);
}

function slide(i: number, name: string, slideCy: number): string {
  return xml(`<p:sld xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}">
<p:cSld><p:spTree>
${EMPTY_GROUP}
<p:pic>
<p:nvPicPr>
<p:cNvPr id="2" name="${name.replace(/[<>&"]/g, " ")}" descr="Slide ${i + 1}"/>
<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
<p:nvPr/>
</p:nvPicPr>
<p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
<p:spPr>
<a:xfrm><a:off x="0" y="0"/><a:ext cx="${SLIDE_CX}" cy="${slideCy}"/></a:xfrm>
<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
</p:spPr>
</p:pic>
</p:spTree></p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`);
}

/* ------------------------------------------------------------- zip writer */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

/** Zip the parts (deflate) with local headers, central directory and EOCD. */
function zip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const dosTime = 0x6020; // fixed timestamp (2026-01-01) — deterministic output
  const dosDate = 0x5a61;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(0, 30); // extra + comment lengths
    cd.writeUInt16LE(0, 34); // disk number
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0, 38); // external attrs
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);

    offset += 30 + name.length + compressed.length;
  }

  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

/* ------------------------------------------------------------------ build */

export async function buildPptx(opts: PptxOptions): Promise<PptxResult> {
  const { images, outFile, title } = opts;
  if (images.length === 0) throw new Error("no images for PPTX");

  const buffers = await Promise.all(images.map((f) => readFile(f)));
  const [w, h] = imageSize(buffers[0]);
  const slideCy = Math.round((SLIDE_CX * h) / w);

  const rels = (rels: Array<[string, string, string]>) =>
    xml(`<Relationships xmlns="${REL}">${rels
      .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL.replace("package/2006", "officeDocument/2006")}/${type}" Target="${target}"/>`)
      .join("")}</Relationships>`);

  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes(images.length), "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rels([["rId1", "officeDocument", "ppt/presentation.xml"]]), "utf8") },
    {
      name: "ppt/presentation.xml",
      data: Buffer.from(presentation(images.length, slideCy), "utf8"),
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: Buffer.from(
        rels([
          ["rId1", "slideMaster", "slideMasters/slideMaster1.xml"],
          ...images.map((_, i): [string, string, string] => [`rId${i + 2}`, "slide", `slides/slide${i + 1}.xml`]),
        ]),
        "utf8",
      ),
    },
    { name: "ppt/theme/theme1.xml", data: Buffer.from(theme(), "utf8") },
    { name: "ppt/slideMasters/slideMaster1.xml", data: Buffer.from(slideMaster(), "utf8") },
    {
      name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      data: Buffer.from(
        rels([
          ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
          ["rId2", "theme", "../theme/theme1.xml"],
        ]),
        "utf8",
      ),
    },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: Buffer.from(slideLayout(), "utf8") },
    {
      name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      data: Buffer.from(rels([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]), "utf8"),
    },
  ];
  images.forEach((_, i) => {
    entries.push({
      name: `ppt/slides/slide${i + 1}.xml`,
      data: Buffer.from(slide(i, `${title} — slide ${i + 1}`, slideCy), "utf8"),
    });
    entries.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      data: Buffer.from(rels([["rId1", "image", `../media/image${i + 1}.jpg`]]), "utf8"),
    });
    entries.push({ name: `ppt/media/image${i + 1}.jpg`, data: buffers[i] });
  });

  await writeFile(outFile, zip(entries));
  return { file: outFile, slides: images.length, width: w, height: h };
}
