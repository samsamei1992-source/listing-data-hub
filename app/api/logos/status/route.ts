import { NextResponse } from "next/server";

import { logoStatus } from "@/lib/logos/store";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { canonicals?: unknown };
    const canonicals = Array.isArray(body.canonicals) ? body.canonicals.map((item) => String(item)) : [];
    return NextResponse.json({ results: await logoStatus(canonicals) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read logo status";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
