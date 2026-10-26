import { NextResponse } from "next/server";

import { toChecklistCsv } from "@/lib/alpha/text";
import { loadChecklist } from "@/lib/alpha/store";
import { ensureSchema } from "@/lib/collector/store";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("sel")?.trim() ?? "";
  if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
  try {
    await ensureSchema();
    const checklist = await loadChecklist(id);
    if (!checklist) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const csv = toChecklistCsv(checklist.rows);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="alpha-checklist-${id}.csv"`,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not export the checklist";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
