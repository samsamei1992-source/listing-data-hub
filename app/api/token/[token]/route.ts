import { NextResponse } from "next/server";

import { loadBoard } from "@/lib/desk";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const canonical = decodeURIComponent(token).trim();
  if (!canonical) return NextResponse.json({ error: "Missing token" }, { status: 400 });
  try {
    const board = await loadBoard(canonical);
    const row = board.tokens.find((item) => item.token === canonical);
    if (!row) return NextResponse.json({ error: `${canonical} is not in the latest snapshot` }, { status: 404 });
    return NextResponse.json({ asOf: board.asOf, token: row });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the token";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
