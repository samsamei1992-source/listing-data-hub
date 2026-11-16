import { NextResponse } from "next/server";

import { logoAsset } from "@/lib/logos/store";
import { LOGO_HEADERS, NO_STORE_HEADERS } from "@/lib/api-response";

export async function GET(request: Request, { params }: { params: Promise<{ canonical: string }> }) {
  const { canonical } = await params;
  const part = new URL(request.url).searchParams.get("part");
  if (part !== "png" && part !== "svg") {
    return NextResponse.json({ error: "part must be png or svg" }, { status: 400 });
  }
  try {
    const file = await logoAsset(decodeURIComponent(canonical).trim().toUpperCase(), part);
    if (!file) return NextResponse.json({ error: "Logo file not found" }, { status: 404, headers: NO_STORE_HEADERS });
    return new NextResponse(new Uint8Array(file.body), {
      headers: { "Content-Type": file.type, ...LOGO_HEADERS },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the logo file";
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
