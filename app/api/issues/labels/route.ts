import { NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { apiFailure, guard } from "@/server/auth/api-guard";
import { worksAtOwnLocationOnly } from "@/server/auth/permissions";
import { getIssueLabelData } from "@/server/services/issue.service";
import { renderIssueLabelPdf } from "@/lib/issue-label-pdf";

// GET /api/issues/labels?serials=A,B  -> the issue labels of several bottles in one PDF, one label per page, so they
// print in one go. Same rules as /api/issues/<serial>/label.

const MAX_LABELS = 20;

export async function GET(request: Request) {
  const auth = await guard("issue", "return", "view_reports");
  if (auth.error) return auth.error;
  const { session } = auth;

  const serials = [...new Set((new URL(request.url).searchParams.get("serials") ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
  if (serials.length === 0 || serials.length > MAX_LABELS) {
    return NextResponse.json({ error: `Give between 1 and ${MAX_LABELS} bottle serials` }, { status: 400 });
  }

  try {
    const all = await PDFDocument.create();
    for (const serial of serials) {
      const data = await getIssueLabelData(serial);
      if (worksAtOwnLocationOnly(session.role) && data.locationId !== session.homeLocationId) {
        return NextResponse.json({ error: "Bottle not found" }, { status: 404 });
      }
      const one = await PDFDocument.load(await renderIssueLabelPdf(data));
      for (const page of await all.copyPages(one, one.getPageIndices())) all.addPage(page);
    }
    return new Response((await all.save()) as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'inline; filename="issue-labels.pdf"',
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return apiFailure(err);
  }
}
