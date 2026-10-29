import { NextResponse } from "next/server";

import { cronAuthorized } from "@/lib/collector/auth";
import { ensureSchema } from "@/lib/collector/store";
import { postTelegramQueue } from "@/lib/telegram/post";

export const maxDuration = 60;

async function handle(request: Request) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    await ensureSchema();
    const summary = await postTelegramQueue();
    return NextResponse.json(summary);
  } catch (error) {
    const message = error instanceof Error ? error.message : "telegram post failed";
    console.error(`[cron telegram] ${message}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export function GET(request: Request) {
  return handle(request);
}

export function POST(request: Request) {
  return handle(request);
}
