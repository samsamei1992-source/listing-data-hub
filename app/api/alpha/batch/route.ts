import { zipSync } from "fflate";
import { NextResponse } from "next/server";

import { buildBatchFolder } from "@/lib/alpha/bundle";
import { loadListingContext } from "@/lib/alpha/listing-store";
import { ensureSchema } from "@/lib/collector/store";

/** The listing-cli batch folder (tokens.csv, settings.yaml, logos/) for one selection, or 409 with the reasons. */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("sel")?.trim() ?? "";
  if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
  try {
    await ensureSchema();
    const listing = await loadListingContext(id);
    if (!listing) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const built = buildBatchFolder({ chainMap: listing.chainMap, form: listing.form, tokens: listing.inputs });
    if (!("folder" in built)) {
      return NextResponse.json({ error: "Batch folder is not ready", reasons: built.reasons }, { status: 409 });
    }
    const zip = zipSync(built.folder.files, { level: 6 });
    return new NextResponse(Buffer.from(zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="listing-batch-${id}.zip"`,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not build the batch folder";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
