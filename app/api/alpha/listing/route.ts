import { NextResponse } from "next/server";

import { parseChainMap, parseListingForm } from "@/lib/alpha/bundle";
import { loadListingContext, saveChainMap, saveListingForm } from "@/lib/alpha/listing-store";
import { ensureSchema } from "@/lib/collector/store";
import { getSelection } from "@/lib/logos/store";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("sel")?.trim() ?? "";
  if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
  try {
    await ensureSchema();
    const listing = await loadListingContext(id);
    if (!listing) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    return NextResponse.json({
      selectionId: listing.selectionId,
      name: listing.name,
      chainMap: listing.chainMap,
      chains: listing.chains,
      form: listing.form,
      tokens: listing.inputs.map((token) => ({
        canonical: token.canonical,
        exchangeName: token.exchangeName,
        faName: token.faName,
        faSource: token.faSource,
        hasPng: Boolean(token.png),
        hasStoredSvg: Boolean(token.svg),
        chains: token.contracts.map((row) => ({
          id: row.chainId,
          name: row.chainName,
          kind: row.kind,
          decimals: row.decimals,
          ambiguous: row.ambiguous,
          contractAddress: row.contractAddress,
        })),
      })),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the listing form";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  let body: { selectionId?: unknown; chainMap?: unknown; form?: unknown };
  try {
    body = (await request.json()) as { selectionId?: unknown; chainMap?: unknown; form?: unknown };
  } catch {
    return NextResponse.json({ error: "Expected JSON" }, { status: 400 });
  }
  const id = typeof body.selectionId === "string" ? body.selectionId.trim() : "";
  if (!id) return NextResponse.json({ error: "Missing selection" }, { status: 400 });
  const form = parseListingForm(body.form);
  if (!form) return NextResponse.json({ error: "Listing form is not valid" }, { status: 400 });
  try {
    await ensureSchema();
    const selection = await getSelection(id);
    if (!selection) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const allowed = new Set(selection.canonicals);
    form.tokens = Object.fromEntries(Object.entries(form.tokens).filter(([symbol]) => allowed.has(symbol)));
    const chainMap = await saveChainMap(parseChainMap(body.chainMap));
    await saveListingForm(id, form);
    return NextResponse.json({ ok: true, chainMap, form });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save the listing form";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
