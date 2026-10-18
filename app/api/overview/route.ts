import { NextResponse } from "next/server";

import { loadOverview } from "@/lib/overview";

export async function GET() {
  try {
    return NextResponse.json(await loadOverview());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the overview";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
