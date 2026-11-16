import { connection, NextResponse } from "next/server";

import { loadBoard } from "@/lib/desk";
import { FRESH_DATA_HEADERS, NO_STORE_HEADERS } from "@/lib/api-response";

export async function GET() {
  await connection();
  try {
    const body = await loadBoard();
    return NextResponse.json(body, { headers: FRESH_DATA_HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the database";
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
