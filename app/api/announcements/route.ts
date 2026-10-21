import { NextResponse } from "next/server";

import { parseAnnouncementQuery } from "@/lib/announcements/filter";
import { loadAnnouncements } from "@/lib/announcements/query";

export async function GET(request: Request) {
  try {
    const filter = parseAnnouncementQuery(new URL(request.url).searchParams);
    return NextResponse.json(await loadAnnouncements(filter));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read announcements";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
