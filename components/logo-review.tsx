"use client";

import { useEffect, useState } from "react";

import { SiteNav } from "@/components/site-nav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ManualLogo } from "@/lib/logos/review";

export function LogoReview() {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<ManualLogo[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    const handle = setTimeout(() => {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      fetch(`/api/logos/review?${params}`)
        .then(async (response) => {
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "Could not load the review list");
          return body as { rows: ManualLogo[]; total: number };
        })
        .then((body) => {
          setRows(body.rows);
          setTotal(body.total);
          setError(null);
        })
        .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load the review list"));
    }, 200);
    return () => clearTimeout(handle);
  }, [query]);

  async function act(symbol: string, action: "skip" | "pick", imageUrl?: string) {
    setBusy(symbol);
    setError(null);
    setNote(null);
    try {
      const response = await fetch("/api/logos/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, symbol, imageUrl }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "That action failed");
      setNote(action === "skip" ? `${symbol} marked skip.` : `${symbol} saved.`);
      setRows((current) => current.filter((row) => row.symbol !== symbol));
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "That action failed");
    } finally {
      setBusy(null);
    }
  }

  async function upload(symbol: string, file: File | undefined) {
    if (!file) return;
    setBusy(symbol);
    setError(null);
    try {
      const form = new FormData();
      form.set("symbol", symbol);
      form.set("file", file);
      const response = await fetch("/api/logos/review", { method: "POST", body: form });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Upload failed");
      setNote(`${symbol} saved from the upload.`);
      setRows((current) => current.filter((row) => row.symbol !== symbol));
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Upload failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-6 sm:px-6">
      <header className="border-b pb-5">
        <SiteNav />
        <h1 className="mt-3 font-heading text-4xl font-medium tracking-tight">Logo review</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          These tokens were not fetched automatically. Pick a candidate, upload a PNG, or mark skip. A PNG is fitted to 256×256 and must stay under 150 KB.
        </p>
      </header>
      <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter by symbol or reason" aria-label="Filter review rows" />
      <p className="text-xs text-muted-foreground">{total.toLocaleString("en-US")} need a person. Showing {rows.length}.</p>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      <ul className="grid gap-3">
        {rows.map((row) => (
          <li key={row.symbol} className="rounded-xl border bg-card px-4 py-3" data-testid="logo-review-row">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium">{row.symbol}</span>
              <span className="text-sm text-muted-foreground">{row.name}</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{row.nextAction}</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              {row.binanceAlphaIcon ? (
                <Button type="button" variant="outline" disabled={busy != null} onClick={() => act(row.symbol, "pick", row.binanceAlphaIcon)}>
                  Use Binance Alpha icon
                </Button>
              ) : null}
              <label className="text-xs text-muted-foreground">
                Upload PNG
                <input
                  className="mt-1 block text-sm"
                  type="file"
                  accept="image/png"
                  disabled={busy != null}
                  onChange={(event) => upload(row.symbol, event.target.files?.[0])}
                />
              </label>
              <Button type="button" variant="ghost" disabled={busy != null} onClick={() => act(row.symbol, "skip")}>
                {busy === row.symbol ? "Working…" : "Skip"}
              </Button>
            </div>
            {row.coingeckoIds.length ? (
              <p className="mt-2 text-[11px] text-muted-foreground">CoinGecko candidates: {row.coingeckoIds.join(", ")}</p>
            ) : null}
          </li>
        ))}
      </ul>
      {rows.length === 0 && !error ? <p className="text-sm text-muted-foreground">Nothing matches this filter.</p> : null}
    </div>
  );
}
