import { NextResponse } from "next/server";

import { exportSelection } from "@/lib/logos/store";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { selectionId?: string };
    const id = (body.selectionId ?? "").trim();
    if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
    const result = await exportSelection(id);
    if (!result) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    if ("pending" in result) {
      return NextResponse.json(
        { error: "Find logos before downloading. Some tokens are still unchecked.", pending: result.pending },
        { status: 409 },
      );
    }
    return new NextResponse(new Uint8Array(result.zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${result.filename}"`,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not build the logo package";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
