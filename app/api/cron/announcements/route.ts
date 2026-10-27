import { NextResponse } from "next/server";

import { runAnnouncements } from "@/lib/announcements/run";
import { cronAuthorized } from "@/lib/collector/auth";
import { ensureSchema } from "@/lib/collector/store";
import { withV3Refresh } from "@/lib/v3/refresh";

export const maxDuration = 60;

async function handle(request: Request) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    await ensureSchema();
    const summary = await withV3Refresh(await runAnnouncements(), ["announcements"]);
    const status = summary.okSources > 0 ? 200 : 500;
    return NextResponse.json(summary, { status });
  } catch (error) {
    const message = error instanceof Error ? error.message : "announcement collect failed";
    console.error(`[cron announcements] ${message}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export function GET(request: Request) {
  return handle(request);
}

export function POST(request: Request) {
  return handle(request);
}
