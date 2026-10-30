import { NextResponse } from "next/server";

import { cronAuthorized } from "@/lib/collector/auth";
import { ensureSchema } from "@/lib/collector/store";
import { runUcidFillStep } from "@/lib/v3/cmc-ucid";

export const maxDuration = 60;

async function handle(request: Request) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    await ensureSchema();
    const summary = await runUcidFillStep();
    return NextResponse.json(summary, { status: 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "ucid fill failed";
    console.error(`[cron ucid] ${message}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export function GET(request: Request) {
  return handle(request);
}

export function POST(request: Request) {
  return handle(request);
}
