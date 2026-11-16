import { connection, NextResponse } from "next/server";

import { parseAnnouncementQuery } from "@/lib/announcements/filter";
import { loadAnnouncements } from "@/lib/announcements/query";
import { FRESH_DATA_HEADERS, NO_STORE_HEADERS } from "@/lib/api-response";

export async function GET(request: Request) {
  await connection();
  try {
    const filter = parseAnnouncementQuery(new URL(request.url).searchParams);
    return NextResponse.json(await loadAnnouncements(filter), { headers: FRESH_DATA_HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read announcements";
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
