import { connection, NextResponse } from "next/server";

import { loadBoardSeries, MAX_SERIES_TOKENS } from "@/lib/board-series";
import { FRESH_DATA_HEADERS, NO_STORE_HEADERS } from "@/lib/api-response";

export const maxDuration = 60;

export async function GET(request: Request) {
  await connection();
  const symbols = [...new Set((new URL(request.url).searchParams.get("tokens") ?? "").split(",").map((value) => value.trim()).filter(Boolean))];
  if (symbols.length > MAX_SERIES_TOKENS) {
    return NextResponse.json({ error: `At most ${MAX_SERIES_TOKENS} chart tokens per request` }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    return NextResponse.json(await loadBoardSeries(symbols), { headers: FRESH_DATA_HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read listing history";
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
