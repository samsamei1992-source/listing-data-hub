"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { SiteNav } from "@/components/site-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { BatchReadiness, TokenReadiness } from "@/lib/alpha/batch-readiness";
import type { Checklist, ChecklistRow, Tri } from "@/lib/alpha/types";
import { alphaNetworkSupported, rangoAssessmentReasons, type RangoTradeQuote } from "@/lib/alpha/policy";
import { taxAssessmentReasons } from "@/lib/alpha/trade-tax";

async function downloadBatchFolder(selectionId: string): Promise<{ ok: boolean; error?: string }> {
  const response = await fetch(`/api/alpha/batch?sel=${encodeURIComponent(selectionId)}`);
  if (response.status === 409) {
    return { ok: false, error: "No tokens are ready to export yet" };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: body.error || "Could not download the batch folder" };
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `listing-batch-${selectionId}.zip`;
  link.click();
  URL.revokeObjectURL(url);
  return { ok: true };
}

const BADGE: Record<Tri, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  pass: { label: "Pass", variant: "default" },
  warn: { label: "Warn", variant: "outline" },
  fail: { label: "Fail", variant: "destructive" },
  unchecked: { label: "Unchecked", variant: "secondary" },
};

function TriBadge({ value }: { value: Tri }) {
  const badge = BADGE[value];
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

function sourceLabel(source: string): string {
  if (source === "generated") return "Generated";
  if (source === "reviewed") return "Reviewed";
  if (source === "nobitex") return "Nobitex";
  if (source === "wallex") return "Wallex";
  if (source === "bitpin") return "Bitpin";
  if (source === "tabdeal") return "Tabdeal";
  return source;
}

function shortAddress(value: string): string {
  if (value.length <= 18) return value || "—";
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

function checkedLabel(value: string): string {
  if (!value) return "Not checked";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-GB", { hour12: false });
}

export function AlphaChecklist() {
  const search = useSearchParams();
  const selectionId = search.get("sel")?.trim() ?? "";
  const [data, setData] = useState<Checklist | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(selectionId));
  const [busy, setBusy] = useState<"run" | "reset" | null>(null);
  const [progress, setProgress] = useState("");
  const [bundleError, setBundleError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectionId) return;
    const controller = new AbortController();
    fetch(`/api/alpha/checklist?sel=${encodeURIComponent(selectionId)}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as Checklist & { error?: string };
        if (!response.ok) throw new Error(body.error || "Could not read the checklist");
        return body;
      })
      .then((body) => {
        setData(body);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "Could not read the checklist");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [selectionId]);

  async function run(reset: boolean) {
    const cycleStartedAt = Date.now();
    if (!selectionId) return;
    setBusy(reset ? "reset" : "run");
    setError(null);
    try {
      let first = true;
      let cooldowns = 0;
      for (let guard = 0; guard < 2000; guard += 1) {
        const response = await fetch("/api/alpha/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ selectionId, reset: first && reset, cycleStartedAt }),
        });
        const body = (await response.json()) as Checklist & { error?: string; checkedNow?: number };
        if (!response.ok) throw new Error(body.error || "Could not run the checklist");
        first = false;
        setData(body);
        const done = body.total - body.pending;
        setProgress(`${done.toLocaleString("en-US")} of ${body.total.toLocaleString("en-US")} checked`);
        if (body.pending === 0) break;
        if (body.retryAfterMs && body.retryAfterMs > 0) {
          if (++cooldowns > 3) throw new Error("Rango is still busy. Checks are saved; run checks again later to resume.");
          setProgress(`${body.retryReason || "Waiting for Rango"}. Retrying in ${Math.ceil(body.retryAfterMs / 1000)} seconds…`);
          await new Promise(resolve => setTimeout(resolve, body.retryAfterMs));
          continue;
        }
        cooldowns = 0;
        if (!body.checkedNow) throw new Error("This batch did not finish a row. Run checks again.");
      }
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Could not run the checklist");
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto grid max-w-[1600px] gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <SiteNav />
          <h1 className="mt-3 font-heading text-3xl font-medium">Alpha checklist</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Check listing readiness and compare networks. Alpha supports Ethereum, BSC, and Base.
            Each market needs Rango buy and sell quotes for $1,000 with no more than 3% price impact,
            verified DexScreener pool liquidity, and 0% buy and sell tax.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" render={<Link href={selectionId ? `/?sel=${encodeURIComponent(selectionId)}` : "/"} />}>
            Back to desk
          </Button>
          <Button type="button" data-testid="alpha-run" disabled={!selectionId || busy != null || loading} onClick={() => run(false)}>
            {busy === "run" ? "Checking…" : "Run checks"}
          </Button>
          <Button type="button" variant="outline" disabled={!selectionId || busy != null || loading} onClick={() => run(true)}>
            {busy === "reset" ? "Rechecking…" : "Recheck"}
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="batch-folder-download"
            disabled={!selectionId || loading || busy !== null || !data?.batchReadiness?.readyCount}
            onClick={() => {
              if (!selectionId) return;
              void downloadBatchFolder(selectionId).then((result) => {
                setBundleError(result.ok ? null : result.error ?? "Could not download the batch folder");
              });
            }}
          >
            Download batch folder
          </Button>
        </div>
      </header>

      {!selectionId ? (
        <div className="rounded-xl border bg-card px-4 py-8 text-sm text-muted-foreground">
          Open a selection from the desk. Tick the tokens there, then use Alpha checklist.
        </div>
      ) : null}
      {loading ? <p className="text-sm text-muted-foreground">Loading the selection…</p> : null}
      {error ? (
        <p className="text-sm text-destructive" data-testid="alpha-error">
          {error}
        </p>
      ) : null}
      {selectionId ? <BatchReadinessPanel readiness={data?.batchReadiness ?? null} /> : null}
      {bundleError ? <p className="text-sm text-destructive">{bundleError}</p> : null}
      {data ? (
        <div className="grid gap-3">
          <p className="text-sm" data-testid="alpha-summary">
            <span className="font-medium">{data.name || "Untitled selection"}</span>
            <span className="text-muted-foreground">
              {" "}
              · {data.total.toLocaleString("en-US")} rows · {data.pending.toLocaleString("en-US")} still to check
              {progress ? ` · ${progress}` : ""}
            </span>
          </p>
          {data.catalogError ? <p className="text-sm text-muted-foreground">{data.catalogError}</p> : null}
          {data.rows.length === 0 ? (
            <div className="rounded-xl border bg-card px-4 py-8 text-sm text-muted-foreground">This selection has no tokens.</div>
          ) : (
            <div className="overflow-auto rounded-xl border bg-card" data-testid="alpha-table">
              <table className="w-full min-w-[1240px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b text-[11px] tracking-wide text-muted-foreground uppercase">
                    <th className="px-3 py-2 font-medium">Token</th>
                    <th className="px-3 py-2 font-medium">Network</th>
                    <th className="px-3 py-2 font-medium">Contract</th>
                    <th className="px-3 py-2 font-medium">Dec</th>
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Persian</th>
                    <th className="px-3 py-2 font-medium">Logo</th>
                    <th className="px-3 py-2 font-medium">Info</th>
                    <th className="px-3 py-2 font-medium">DEX</th>
                    <th className="px-3 py-2 font-medium">Price impact · $1,000</th>
                    <th className="px-3 py-2 font-medium">Liquidity</th>
                    <th className="px-3 py-2 font-medium">Tax</th>
                    <th className="px-3 py-2 font-medium">Checked</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <ChecklistLine key={`${row.canonical}|${row.network}|${row.contractAddress}`} row={row} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </main>
  );
}

function BatchReadinessPanel({ readiness }: { readiness: BatchReadiness | null }) {
  if (!readiness) return null;
  const tokensBySymbol = new Map(readiness.tokens.map(token => [token.canonical, token]));
  return (
    <section className="grid gap-3 rounded-xl border bg-card p-4" data-testid="batch-readiness">
      <h2 className="font-heading text-xl font-medium">Listing batch</h2>
      <p className="text-sm" data-testid="batch-readiness-counts">
        <span className="font-medium">{readiness.readyCount.toLocaleString("en-US")} ready</span>
        <span className="text-muted-foreground">, {readiness.notReadyCount.toLocaleString("en-US")} not ready</span>
      </p>
      <p className="text-sm text-muted-foreground">
        Recommended networks have the lowest higher-of-buy/sell price impact. DexScreener liquidity, known fees, and volume resolve ties.
        Quotes and tax checks must be less than 3 days old when exported; the quote currency matches the Alpha market.
      </p>
      {readiness.tokens.some((token) => token.ready && token.picked) ? (
        <ul className="grid gap-2 text-sm" data-testid="batch-ready">
          {readiness.tokens
            .filter((token) => token.ready && token.picked)
            .map((token) => (
              <li key={token.canonical} className="rounded-lg border px-3 py-2">
                <span className="font-medium">{token.canonical}</span>
                <span className="text-muted-foreground">
                  {" "}
                  — {token.picked!.chainId}, ${token.picked!.liquidityUsd.toLocaleString("en-US")} liquidity
                  {" · "}{impactLabel(token.picked!.worstImpactPct)} worst price impact
                </span>
                <NetworkComparison token={token} />
              </li>
            ))}
        </ul>
      ) : null}
      {readiness.notReady.length ? (
        <ul className="grid gap-2 text-sm" data-testid="batch-not-ready">
          {readiness.notReady.map((token) => (
            <li key={token.canonical} className="rounded-lg border px-3 py-2">
              <div className="font-medium">{token.canonical}</div>
              <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                {token.rows.flatMap((row) =>
                  row.reasons.map((reason) => (
                    <li key={`${row.network}-${reason}`}>
                      {row.network ? `${row.network}: ` : ""}
                      {reason}
                    </li>
                  )),
                )}
              </ul>
              <NetworkComparison token={tokensBySymbol.get(token.canonical)!} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Every token in this selection is ready.</p>
      )}
    </section>
  );
}

function impactLabel(value: string | null | undefined): string {
  return value != null && value !== "" && Number.isFinite(Number(value)) ? `${Number(value).toFixed(2)}%` : "—";
}

function moneyLabel(value: number | null | undefined): string {
  return value != null && Number.isFinite(value)
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value) : "—";
}

function NetworkComparison({ token }: { token: TokenReadiness }) {
  if (!token.alternatives?.length) return null;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-sm">Compare {token.alternatives.length} network options</summary>
      <div className="mt-2 overflow-auto">
        <table className="w-full min-w-[850px] text-left text-xs">
          <caption className="sr-only">Network options for {token.canonical}</caption>
          <thead><tr className="border-b">
            {["Network / contract", "Buy impact", "Sell impact", "Pool liquidity", "24h volume", "Buy + sell fees", "Result"].map(label => <th key={label} className="p-2 font-medium">{label}</th>)}
          </tr></thead>
          <tbody>{token.alternatives.map(option => (
            <tr key={`${option.chainId}-${option.contractAddress}`} className="border-b align-top">
              <td className="p-2">{option.chainName}<div className="font-mono">{shortAddress(option.contractAddress)}</div></td>
              <td className="p-2">{impactLabel(option.rangoQuote?.buy?.impactPct)}</td>
              <td className="p-2">{impactLabel(option.rangoQuote?.sell?.impactPct)}</td>
              <td className="p-2">{moneyLabel(option.liquidityUsd)}</td>
              <td className="p-2">{moneyLabel(option.volume24hUsd)}</td>
              <td className="p-2">{option.rangoQuote?.buy?.feeUsd != null && option.rangoQuote.sell?.feeUsd != null
                ? moneyLabel(Number(option.rangoQuote.buy.feeUsd) + Number(option.rangoQuote.sell.feeUsd)) : "—"}</td>
              <td className="max-w-80 p-2">{option.eligible
                ? token.picked?.chainId === option.chainId && token.picked.contractAddress === option.contractAddress ? "Recommended" : "Eligible alternative"
                : option.reasons.join("; ")}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}

function TradeImpact({ side, trade }: { side: string; trade: RangoTradeQuote | null | undefined }) {
  return <div>{side}: {impactLabel(trade?.impactPct)}{trade ? <span className="text-muted-foreground"> · {moneyLabel(Number(trade.inputUsd))}</span> : null}</div>;
}

function TaxStatus({ row }: { row: ChecklistRow }) {
  if (!row.checkedAt) return <TriBadge value="unchecked" />;
  const reasons = taxAssessmentReasons(row.network, row.contractAddress, row.taxCheck);
  const status: Tri = reasons.some(reason => reason === "honeypot detected" || reason.startsWith("token has trade tax")) ? "fail"
    : reasons.length ? "warn" : "pass";
  const tax = row.taxCheck;
  return (
    <>
      <TriBadge value={status} />
      <div className="mt-1 text-muted-foreground">
        {tax?.verified ? `buy ${tax.buyTax ?? "—"}% · sell ${tax.sellTax ?? "—"}%` : tax?.error || "Tax check required"}
        {tax?.source ? ` · ${tax.source === "goplus" ? "GoPlus" : "Honeypot.is"}` : ""}
      </div>
    </>
  );
}

function ChecklistLine({ row }: { row: ChecklistRow }) {
  const testId = `alpha-row-${row.canonical}-${row.network || "none"}-${row.contractAddress || "native"}`;
  const supported = alphaNetworkSupported(row.network);
  const impactReasons = rangoAssessmentReasons(row.network, row.contractAddress, row.rangoQuote);
  const impactStatus: Tri = !supported || impactReasons.some(reason => reason.includes("exceeds 3%")) ? "fail" : impactReasons.length ? "warn" : "pass";
  return (
    <tr className="border-b align-top last:border-0" data-testid={testId}>
      <td className="px-3 py-2 font-medium">
        <Link href={`/token/${encodeURIComponent(row.canonical)}`} className="hover:underline">
          {row.canonical}
        </Link>
        {row.ambiguous ? <div className="text-xs text-muted-foreground">Ambiguous contract</div> : null}
      </td>
      <td className="px-3 py-2">{row.network || "—"}<div className="mt-1"><Badge variant={supported ? "secondary" : "outline"}>{supported ? "Alpha supported" : "Alpha unsupported"}</Badge></div></td>
      <td className="px-3 py-2 font-mono text-xs">
        {row.explorerUrl ? (
          <a href={row.explorerUrl} className="hover:underline" target="_blank" rel="noreferrer">
            {shortAddress(row.contractAddress)}
          </a>
        ) : (
          shortAddress(row.contractAddress)
        )}
      </td>
      <td className="px-3 py-2 font-mono text-xs">{row.decimals || "—"}</td>
      <td className="px-3 py-2">
        <div>{row.exchangeName || row.name || "—"}</div>
        <div className="text-xs text-muted-foreground">
          {row.onchainSymbol || "no on-chain symbol"}
          {row.name && row.name !== row.exchangeName ? ` · ${row.name}` : ""}
        </div>
      </td>
      <td className="px-3 py-2" data-testid={`alpha-fa-${row.canonical}-${row.network || "none"}-${row.contractAddress || "native"}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span dir="rtl">{row.faName || "—"}</span>
          {row.faSource ? (
            <Badge variant={row.faSource === "generated" ? "outline" : "secondary"}>{sourceLabel(row.faSource)}</Badge>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span dir="rtl">{row.faSymbol || "—"}</span>
          {row.faSymbolSource ? <Badge variant="outline">{sourceLabel(row.faSymbolSource)}</Badge> : null}
        </div>
      </td>
      <td className="px-3 py-2 text-xs">{row.logoStatus || "—"}{row.logoPath ? ` · ${row.logoPath}` : ""}</td>
      <td className="px-3 py-2"><TriBadge value={row.info} /></td>
      <td className="px-3 py-2">
        <TriBadge value={row.dex} />
        <div className="mt-1 flex flex-wrap gap-2 text-xs">
          {row.rangoUrl ? (
            <a href={row.rangoUrl} className="hover:underline" target="_blank" rel="noreferrer">
              Rango route {row.rangoRoute || "unknown"}
            </a>
          ) : (
            <span>Rango route {row.rangoRoute || "unknown"}</span>
          )}
          {row.kyberUrl ? (
            <a href={row.kyberUrl} className="hover:underline" target="_blank" rel="noreferrer">
              Kyber {row.kyberRoute || "—"}
              {row.kyberImpact1k ? ` ${row.kyberImpact1k}%` : ""}
            </a>
          ) : (
            <span>Kyber {row.kyberRoute || "—"}</span>
          )}
        </div>
      </td>
      <td className="px-3 py-2 text-xs">
        <TriBadge value={impactStatus} />
        <div className="mt-1"><TradeImpact side="Buy" trade={row.rangoQuote?.buy} /><TradeImpact side="Sell" trade={row.rangoQuote?.sell} /></div>
        {row.rangoQuote ? <div className="mt-1 text-muted-foreground">Quote: {row.rangoQuote.quoteSymbol}{" · "}{checkedLabel(row.rangoQuote.buy?.checkedAt ?? row.rangoQuote.sell?.checkedAt ?? "")}</div> : null}
        <div className="mt-1 max-w-64 text-muted-foreground">{supported ? impactReasons.join("; ") : "This network cannot be exported to Alpha"}</div>
      </td>
      <td className="px-3 py-2">
        <TriBadge value={row.screen} />
        <div className="mt-1 text-xs">
          {row.liquiditySource === "geckoterminal" ? <div className="text-muted-foreground">GeckoTerminal fallback</div> : row.liquiditySource === "dexscreener" ? <div className="text-muted-foreground">DexScreener</div> : null}
          {row.dexscreenerTopPairUrl ? (
            <a href={row.dexscreenerTopPairUrl} className="hover:underline" target="_blank" rel="noreferrer">
              {row.dexscreenerPairs || "0"} pairs
              {row.dexscreenerTopDex ? ` · ${row.dexscreenerTopDex}` : ""}
            </a>
          ) : row.dexscreenerUrl ? (
            <a href={row.dexscreenerUrl} className="hover:underline" target="_blank" rel="noreferrer">
              {row.dexscreenerPairs || "—"} pairs
            </a>
          ) : (
            <span>{row.dexscreenerPairs || "—"}</span>
          )}
        </div>
      </td>
      <td className="px-3 py-2 text-xs">
        <TaxStatus row={row} />
      </td>
      <td className="px-3 py-2 text-xs text-muted-foreground">
        {checkedLabel(row.checkedAt)}
        {row.flags ? <div className="mt-1 max-w-56 break-words">{row.flags}</div> : null}
      </td>
    </tr>
  );
}
