import { NextResponse } from "next/server";

import { loadBatchContext } from "@/lib/alpha/listing-store";
import { loadChecklist } from "@/lib/alpha/store";
import { ensureSchema } from "@/lib/collector/store";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("sel")?.trim() ?? "";
  if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
  try {
    await ensureSchema();
    const checklist = await loadChecklist(id);
    if (!checklist) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const batch = await loadBatchContext(id, checklist);
    if (!batch) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    return NextResponse.json({ ...checklist, rows: batch.checklistRows, batchReadiness: batch.readiness });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the checklist";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
