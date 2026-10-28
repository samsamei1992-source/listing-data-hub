import { NextResponse } from "next/server";

import { loadBoardSeries } from "@/lib/board-series";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  try {
    return NextResponse.json(await loadBoardSeries());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read listing history";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
