import { NextResponse } from "next/server";

import { getSelection, updateSelection } from "@/lib/logos/store";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const selection = await getSelection(id);
    if (!selection) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    return NextResponse.json(selection);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the selection";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const body = (await request.json()) as { name?: string; canonicals?: unknown };
    const selection = await updateSelection(id, body);
    if (!selection) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    return NextResponse.json(selection);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not update the selection";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
