import { zipSync } from "fflate";
import { NextResponse } from "next/server";

import { buildListingBundle } from "@/lib/alpha/bundle";
import { loadListingContext } from "@/lib/alpha/listing-store";
import { ensureSchema } from "@/lib/collector/store";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("sel")?.trim() ?? "";
  if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
  try {
    await ensureSchema();
    const listing = await loadListingContext(id);
    if (!listing) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const built = buildListingBundle({
      selectionId: listing.selectionId,
      batchName: listing.name,
      chainMap: listing.chainMap,
      form: listing.form,
      tokens: listing.inputs,
    });
    if (!("bundle" in built)) {
      return NextResponse.json({ error: "Listing bundle is not ready", reasons: built.reasons }, { status: 409 });
    }
    const zip = zipSync(built.bundle.files, { level: 6 });
    return new NextResponse(Buffer.from(zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="listing-bundle-${id}.zip"`,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not build the listing bundle";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
