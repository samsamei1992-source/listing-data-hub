import { NextResponse } from "next/server";

import { runChecklistBatch } from "@/lib/alpha/store";
import { loadBatchContext } from "@/lib/alpha/listing-store";
import { ensureSchema } from "@/lib/collector/store";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { selectionId?: string; reset?: boolean; cycleStartedAt?: number };
    const id = (body.selectionId ?? "").trim();
    if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
    await ensureSchema();
    const now = Date.now();
    const cycleStartedAt = typeof body.cycleStartedAt === "number" && Number.isFinite(body.cycleStartedAt) && body.cycleStartedAt >= now - 24 * 60 * 60 * 1000
      ? Math.min(body.cycleStartedAt, now) : now;
    const checklist = await runChecklistBatch(id, body.reset === true, cycleStartedAt);
    if (!checklist) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const batch = await loadBatchContext(id, checklist);
    if (!batch) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    return NextResponse.json({ ...checklist, rows: batch.checklistRows, batchReadiness: batch.readiness });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not run the checklist";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
