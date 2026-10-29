"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { SiteNav } from "@/components/site-nav";
import { Button } from "@/components/ui/button";
import { COLUMNS, EXCHANGES, marketLabel } from "@/lib/columns";
import { formatDate, formatTimestamp } from "@/lib/format";
import { listingSourceName } from "@/lib/listing-sources";
import type { OverviewResponse } from "@/lib/types";

const MARKETS = ["spot", "futures", "margin", "alpha", "convert"];

const MARKET_HEADERS: Record<string, { name: string; subtitle: string | null }> = {
  spot: { name: "spot", subtitle: null },
  futures: { name: "futures", subtitle: null },
  margin: { name: "margin", subtitle: "تعهدی" },
  alpha: { name: "alpha", subtitle: null },
  convert: { name: "convert", subtitle: null },
};

export function OverviewBoard() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/overview", { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "The overview could not be loaded");
        return body as OverviewResponse;
      })
      .then((body) => {
        setData(body);
        setError(null);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "The overview could not be loaded");
        setLoading(false);
      });
    return () => controller.abort();
  }, [attempt]);

  const offered = new Set(COLUMNS.map((column) => `${column.exchange}|${column.market}`));

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <SiteNav />
          <p className="mt-3 text-xs font-medium tracking-[0.18em] text-primary uppercase">token-listing-tracker</p>
          <h1 className="font-heading text-4xl font-medium tracking-tight">Coverage</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Listed tokens by exchange and market, new listings over 7 and 30 days, and the last
            successful collect for each source. All markets counts each token once per exchange,
            across spot, futures, margin, alpha and convert. In a market cell, the large number is
            distinct tokens and the smaller gray number beside it is markets.
          </p>
        </div>
        <div className="text-sm text-muted-foreground sm:text-right">
          <div>Snapshot {data?.asOf ? formatDate(data.asOf) : "—"}</div>
          {data && data.markets.length > 0 ? (
            <div data-testid="overview-unique-total">
              {data.totalTokens.toLocaleString("en-US")} unique tokens across {data.exchanges.length} exchanges
            </div>
          ) : null}
        </div>
      </header>

      {loading ? (
        <div className="grid gap-2 rounded-xl border bg-card p-4" data-testid="overview-loading">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-10 animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border bg-card px-4 py-8" data-testid="overview-error">
          <p className="font-medium">The overview didn&apos;t load.</p>
          <p className="mt-1 text-sm text-muted-foreground">{error}</p>
          <Button
            type="button"
            className="mt-4"
            onClick={() => {
              setLoading(true);
              setError(null);
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : data && data.markets.length === 0 ? (
        <div className="rounded-xl border bg-card px-4 py-8 text-sm" data-testid="overview-empty">
          <p className="font-medium">No snapshot in the database yet.</p>
          <p className="mt-1 text-muted-foreground">
            Seed the book or run the collector. This matrix fills from the same active listings as the desk.
          </p>
        </div>
      ) : (
        <div className="overflow-auto rounded-xl border bg-card" data-testid="overview-matrix">
          <table className="w-full min-w-[1100px] border-collapse text-left">
            <thead>
              <tr className="border-b text-[11px] tracking-wide text-muted-foreground uppercase">
                <th className="px-3 py-2 font-medium">Exchange</th>
                <th className="px-3 py-2 font-medium">All markets</th>
                {MARKETS.map((market) => {
                  const header = MARKET_HEADERS[market] ?? { name: market, subtitle: null };
                  return (
                    <th key={market} className="px-3 py-2 font-medium">
                      <span className="block">{header.name}</span>
                      {header.subtitle ? (
                        <span className="block font-normal tracking-normal normal-case">{header.subtitle}</span>
                      ) : null}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {EXCHANGES.map((exchange) => (
                <tr key={exchange} className="border-b last:border-b-0 align-top">
                  <th className="px-3 py-3 text-left font-medium">
                    <div>{exchange}</div>
                    <Link
                      href={`/announcements?exchange=${encodeURIComponent(exchange)}`}
                      className="mt-1 block text-[11px] font-normal tracking-normal text-muted-foreground normal-case hover:text-foreground hover:underline"
                      data-testid={`overview-announcements-${exchange}`}
                    >
                      Announcements (7d){" "}
                      {(
                        data?.announcements7d?.find((item) => item.exchange === exchange)?.count ?? 0
                      ).toLocaleString("en-US")}
                    </Link>
                  </th>
                  <td className="px-3 py-3" data-testid={`overview-tokens-${exchange}`}>
                    <div className="font-mono text-lg text-foreground">
                      {(data?.exchanges.find((item) => item.exchange === exchange)?.tokens ?? 0).toLocaleString("en-US")}
                    </div>
                    <div className="text-[12px] text-muted-foreground">unique tokens</div>
                  </td>
                  {MARKETS.map((market) => {
                    const key = `${exchange}|${market}`;
                    if (!offered.has(key)) {
                      return (
                        <td key={key} className="px-3 py-3 text-muted-foreground/50">
                          —
                        </td>
                      );
                    }
                    const cell = data?.markets.find((item) => item.exchange === exchange && item.market === market);
                    const source = listingSourceName(exchange, market);
                    const collected = data?.sources.find((item) => item.source === source);
                    const seeded = data?.sources.find((item) => item.source === "seed csv");
                    const href = `/?q=${encodeURIComponent(`listed:${exchange}:${market}`)}`;
                    const product = marketLabel(exchange, market);
                    const productLine =
                      product.subtitle && market !== "margin"
                        ? product.name === market
                          ? product.subtitle
                          : `${product.name} · ${product.subtitle}`
                        : null;
                    const collectedLabel = collected?.collectedAt
                      ? formatTimestamp(collected.collectedAt)
                      : seeded?.collectedAt
                        ? `Seeded ${formatTimestamp(seeded.collectedAt)}`
                        : "No successful collect";
                    return (
                      <td key={key} className="px-2 py-2">
                        <Link
                          href={href}
                          className="block rounded-lg px-2 py-2 hover:bg-primary/10"
                          data-testid={`overview-${exchange}-${market}`}
                        >
                          {productLine ? (
                            <div className="text-[12px] text-foreground">{productLine}</div>
                          ) : null}
                          <div className="flex items-baseline gap-1.5">
                            <span className="font-mono text-lg text-foreground">
                              {(cell?.listed ?? 0).toLocaleString("en-US")}
                            </span>
                            <span className="font-mono text-xs text-muted-foreground" data-testid={`overview-pairs-${exchange}-${market}`}>
                              {(cell?.pairs ?? 0).toLocaleString("en-US")}
                            </span>
                          </div>
                          <div className="text-[12px] text-muted-foreground">
                            <span>{(cell?.new7 ?? 0).toLocaleString("en-US")}</span>
                            <span className="text-[11px] text-muted-foreground/80">
                              {" "}
                              {(cell?.new7Pairs ?? 0).toLocaleString("en-US")}
                            </span>
                            {" in 7d · "}
                            <span>{(cell?.new30 ?? 0).toLocaleString("en-US")}</span>
                            <span className="text-[11px] text-muted-foreground/80">
                              {" "}
                              {(cell?.new30Pairs ?? 0).toLocaleString("en-US")}
                            </span>
                            {" in 30d"}
                          </div>
                          <div className="mt-1 text-[11px] text-muted-foreground">{collectedLabel}</div>
                        </Link>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
