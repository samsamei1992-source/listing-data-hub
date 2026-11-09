import { zipSync } from "fflate";
import { NextResponse } from "next/server";

import { buildBatchFolder } from "@/lib/alpha/bundle";
import { prepareExportAssets } from "@/lib/alpha/export-assets";
import { inputsForExport, readyTokens } from "@/lib/alpha/batch-readiness";
import { loadBatchContext } from "@/lib/alpha/listing-store";
import { ensureSchema } from "@/lib/collector/store";

export const maxDuration = 60;

/** The listing-cli batch folder (tokens.csv, settings.yaml, logos/) for ready tokens only. */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("sel")?.trim() ?? "";
  if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
  try {
    await ensureSchema();
    const context = await loadBatchContext(id);
    if (!context) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const ready = readyTokens(context.readiness);
    if (ready.size === 0) {
      return NextResponse.json(
        {
          error: "No tokens are ready to export",
          readiness: context.readiness,
        },
        { status: 409 },
      );
    }
    const tokens = await prepareExportAssets(inputsForExport(context.inputs, context.readiness));
    const built = buildBatchFolder({ tokens });
    if (!("folder" in built)) {
      return NextResponse.json({ error: "Batch folder could not be built", reasons: built.reasons }, { status: 500 });
    }
    const zip = zipSync(built.folder.files, { level: 9 });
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
