import { connection, NextResponse } from "next/server";

import { loadOverview } from "@/lib/overview";
import { FRESH_DATA_HEADERS, NO_STORE_HEADERS } from "@/lib/api-response";

export async function GET() {
  await connection();
  try {
    return NextResponse.json(await loadOverview(), { headers: FRESH_DATA_HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the overview";
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
