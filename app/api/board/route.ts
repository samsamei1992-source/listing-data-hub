import { NextResponse } from "next/server";

import { loadBoard } from "@/lib/desk";

export async function GET() {
  try {
    const body = await loadBoard();
    return NextResponse.json(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the database";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
