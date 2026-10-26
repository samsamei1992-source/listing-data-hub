import { NextResponse } from "next/server";

import { createSelection } from "@/lib/logos/store";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { name?: string; canonicals?: unknown };
    return NextResponse.json(await createSelection(body));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save the selection";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
