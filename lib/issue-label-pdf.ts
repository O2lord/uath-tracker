// Issue label: stuck on the bottle (or its bag) when it is handed out. It shows the patient's hospital
// number, every investigation the bottle serves, the bottle's own serial as a Code 128 barcode so it can
// be scanned back in on return (architecture 7.4 step 4), then the date and who collected it.

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { code128Png } from "./barcode.ts";

const MM = 72 / 25.4;
// The page is exactly as wide as the label stock (50 mm), so the driver prints it 1:1. It used to be 75 mm wide, which the
// print dialog then shrank to fit the 50 mm stock (about two thirds), leaving the text and barcode small.
const PAGE_W = 50 * MM;
// The label is as tall as its content. Content is laid out on a tall scratch page, then the page is cut down to fit.
const SCRATCH_H = 150 * MM;
const MARGIN = 3 * MM;
// Keeps the first line clear of the top edge. Kept small because the printer feeds the label a little low: if the
// last line gets cut off, lower this.
const TOP_MARGIN = 1 * MM;
// Everything on the label (text, gaps, barcode) is drawn at the largest fraction of its full size, up to this value,
// that still fits MAX_HEIGHT. A label with more investigations on it is drawn smaller so it still fits the stock.
const MAX_SCALE = 1;
const MIN_SCALE = 0.45;
// The stock is 22 mm tall; stay a little under it. Raise it for taller stock, lower it if the bottom gets cut off.
const MAX_HEIGHT = 21.5 * MM;
const MAX_REFERENCES = 5;

export interface IssueLabelData {
  serial: string;
  patientHospitalNo: string | null;
  references: { type: string; ref: string; testCode: string | null }[];
  issuedAt: Date;
  collectorType: string | null;
  collectorName: string | null;
  locationName: string;
  patientName: string | null;
}

/** Helvetica in pdf-lib only draws Latin-1; anything else would throw, so swap it for "?". */
function safe(text: string): string {
  return text.replace(/[^\x20-\x7e\u00a0-\u00ff]/g, "?");
}

export async function renderIssueLabelPdf(label: IssueLabelData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([PAGE_W, SCRATCH_H]);
  const inner = PAGE_W - 2 * MARGIN;

  const shown = label.references.slice(0, MAX_REFERENCES);
  const extra = label.references.length - shown.length;
  const image = await pdf.embedPng(await code128Png(label.serial, { height: 10 }));
  const barcodeMaxH = image.height * (inner / image.width);
  const barcodeH = (s: number) => Math.min(9 * MM * s, barcodeMaxH);
  // Who collected it: the patient's own name when the patient did, otherwise the collector as recorded.
  const collector =
    label.collectorType === "PATIENT" && !label.collectorName && label.patientName
      ? label.patientName
      : [label.collectorType, label.collectorName].filter(Boolean).join(": ");

  // Height of the finished label at scale s: the same steps as the drawing below, then the bottom margin.
  const heightAt = (s: number) => {
    let h = (11 + 2) * s; // patient number
    h += shown.length * (8 + 1) * s; // investigation lines
    if (extra > 0) h += (7 + 1) * s;
    h += 2 * s + barcodeH(s) + 9 * s; // barcode, then date and collector
    return h + MARGIN + TOP_MARGIN;
  };
  let SCALE = MAX_SCALE;
  while (SCALE > MIN_SCALE && heightAt(SCALE) > MAX_HEIGHT) SCALE = Math.round((SCALE - 0.01) * 100) / 100;

  let y = SCRATCH_H - TOP_MARGIN;
  const line = (text: string, size: number, font = regular, gap = 1.5) => {
    const s = size * SCALE;
    y -= s;
    page.drawText(safe(text), { x: MARGIN, y, size: s, font, maxWidth: inner });
    y -= gap * SCALE;
  };

  line(label.patientHospitalNo ?? label.locationName, 11, bold, 2);

  for (const r of shown) line(r.testCode ? `${r.ref}  ${r.testCode}` : r.ref, 8, regular, 1);
  if (extra > 0) {
    line(`+ ${extra} more`, 7, regular, 1);
  }


  const height = barcodeH(SCALE);
  const width = image.width * (height / image.height);
  // The barcode sits just under the details and the date and collector under it, so the label takes only the space it fills.
  const barcodeY = y - 2 * SCALE - height;
  const footerY = barcodeY - 9 * SCALE;
  page.drawImage(image, { x: MARGIN, y: barcodeY, width: Math.min(width, inner), height });
  // One line only: a long name is shortened rather than wrapped off the label.
  const footerSize = 8 * SCALE;
  let footer = safe([label.issuedAt.toLocaleDateString("en-GB"), collector].filter(Boolean).join("  "));
  while (footer && bold.widthOfTextAtSize(footer, footerSize) > inner) footer = footer.slice(0, -1);
  page.drawText(footer, { x: MARGIN, y: footerY, size: footerSize, font: bold, color: rgb(0, 0, 0) });

  // Cut the page down: move everything down so the last line sits one margin above the bottom edge, then shorten.
  const unused = footerY - MARGIN;
  page.translateContent(0, -unused);
  page.setSize(PAGE_W, SCRATCH_H - unused);

  return pdf.save();
}
