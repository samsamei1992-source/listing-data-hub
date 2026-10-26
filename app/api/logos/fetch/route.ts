import { NextResponse } from "next/server";

import { fetchLogos } from "@/lib/logos/store";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { canonicals?: unknown };
    const canonicals = Array.isArray(body.canonicals) ? body.canonicals.map((item) => String(item)) : [];
    return NextResponse.json(await fetchLogos(canonicals));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not fetch logos";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
