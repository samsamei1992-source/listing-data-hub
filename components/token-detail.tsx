"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import { SiteNav } from "@/components/site-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { COLUMNS, cellKey, marketLabel } from "@/lib/columns";
import { formatDate, formatLeverage, formatUsd } from "@/lib/format";
import { marketUrl, pickAlphaContract, tradeBase } from "@/lib/links";
import type { TokenRow } from "@/lib/types";

type Payload = { asOf: string | null; token: TokenRow };

function NetworkTable({
  title,
  rows,
  extra = 0,
}: {
  title: string;
  rows: NonNullable<TokenRow["networks"]>;
  extra?: number;
}) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {title === "Confirmed" ? "No confirmed contract yet." : "No ambiguous matches."}
      </p>
    );
  }
  return (
    <div className="overflow-auto rounded-xl border bg-card">
      <p className="border-b px-3 py-2 text-[11px] tracking-wide text-muted-foreground uppercase">{title}</p>
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b text-[11px] tracking-wide text-muted-foreground uppercase">
            <th className="px-3 py-2 font-medium">Chain</th>
            <th className="px-3 py-2 font-medium">Contract</th>
            <th className="px-3 py-2 font-medium">Source</th>
            <th className="px-3 py-2 font-medium">Decimals</th>
            <th className="px-3 py-2 font-medium">Match</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((network) => (
            <tr
              key={`${network.chain}-${network.contractAddress}-${network.source}`}
              className="border-b last:border-b-0"
            >
              <td className="px-3 py-2 whitespace-nowrap">{network.chain}</td>
              <td className="px-3 py-2 font-mono text-[12px] break-all">{network.contractAddress || "native"}</td>
              <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{network.source}</td>
              <td
                className="px-3 py-2 whitespace-nowrap"
                data-testid={`decimals-${network.chain}-${network.contractAddress || "native"}`}
              >
                {network.decimals != null ? (
                  <span>
                    {network.decimals}
                    {network.decimalsNote ? (
                      <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">{network.decimalsNote}</span>
                    ) : null}
                  </span>
                ) : (
                  <span className="text-muted-foreground">{network.decimalsNote || "Not read yet"}</span>
                )}
              </td>
              <td className="px-3 py-2">
                {network.ambiguous ? <Badge variant="outline">ambiguous</Badge> : "contract"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {extra > 0 ? (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          {extra} more ambiguous contracts are stored. Same ticker, different projects.
        </p>
      ) : null}
    </div>
  );
}

export function TokenDetail() {
  const params = useParams<{ token: string }>();
  const raw = params.token ?? "";
  const token = decodeURIComponent(Array.isArray(raw) ? raw[0] : raw);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/token/${encodeURIComponent(token)}`, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "The token could not be loaded");
        return body as Payload;
      })
      .then((body) => {
        setData(body);
        setError(null);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "The token could not be loaded");
        setLoading(false);
      });
    return () => controller.abort();
  }, [token, attempt]);

  const row = data?.token;
  const aliases = row?.bases.filter((base) => base !== row.token) ?? [];
  const networks = row?.networks ?? [];
  const alpha = pickAlphaContract(networks);
  const listed = COLUMNS.filter((column) => row?.cells[cellKey(column.exchange, column.market)]);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="border-b pb-5">
        <SiteNav />
        <p className="mt-3 text-xs font-medium tracking-[0.18em] text-primary uppercase">token</p>
        <h1 className="font-heading text-4xl font-medium tracking-tight">{token}</h1>
        {aliases.length > 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">Also seen as {aliases.join(", ")}</p>
        ) : null}
        <p className="mt-2 text-sm text-muted-foreground">
          <Link href="/" className="underline-offset-2 hover:underline">
            Back to the desk
          </Link>
          {" · "}
          <Link
            href={`/announcements?token=${encodeURIComponent(token)}`}
            className="underline-offset-2 hover:underline"
          >
            Announcements
          </Link>
          {data?.asOf ? ` · snapshot ${formatDate(data.asOf)}` : ""}
        </p>
      </header>

      {loading ? (
        <div className="grid gap-2 rounded-xl border bg-card p-4" data-testid="token-loading">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="h-8 animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border bg-card px-4 py-8" data-testid="token-error">
          <p className="font-medium">This token didn&apos;t load.</p>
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
      ) : row ? (
        <>
          <section className="grid gap-3" data-testid="token-networks">
            <div>
              <h2 className="font-heading text-lg font-medium">Networks</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Contract addresses from Binance Alpha, Gate, Bitget, and CoinGecko. An ambiguous row
                means two different contracts were seen on the same chain.
              </p>
            </div>
            {networks.length === 0 ? (
              <div className="rounded-xl border bg-card px-4 py-6 text-sm text-muted-foreground">
                No contract mapping yet. The networks cron fills this after the listing snapshot exists.
              </div>
            ) : (
              <div className="grid gap-4">
                <NetworkTable title="Confirmed" rows={networks.filter((network) => !network.ambiguous)} />
                <NetworkTable
                  title="Ambiguous"
                  rows={networks.filter((network) => network.ambiguous).slice(0, 8)}
                  extra={Math.max(0, networks.filter((network) => network.ambiguous).length - 8)}
                />
              </div>
            )}
          </section>

          <section className="grid gap-3" data-testid="token-markets">
            <div>
              <h2 className="font-heading text-lg font-medium">Markets</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                One listing date per exchange and market. Exchange means the venue published the date.
                First seen means the tracker&apos;s first snapshot.
              </p>
            </div>
            {listed.length === 0 ? (
              <div className="rounded-xl border bg-card px-4 py-6 text-sm text-muted-foreground">
                Not listed on a tracked market in the latest snapshot.
              </div>
            ) : (
              <div className="overflow-auto rounded-xl border bg-card">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b text-[11px] tracking-wide text-muted-foreground uppercase">
                      <th className="px-3 py-2 font-medium">Exchange</th>
                      <th className="px-3 py-2 font-medium">Market</th>
                      <th className="px-3 py-2 font-medium">Volume</th>
                      <th className="px-3 py-2 font-medium">Leverage</th>
                      <th className="px-3 py-2 font-medium">Listed</th>
                      <th className="px-3 py-2 font-medium">Trade</th>
                    </tr>
                  </thead>
                  <tbody>
                    {listed.map((column) => {
                      const entry = row.cells[cellKey(column.exchange, column.market)];
                      if (!entry) return null;
                      const href = marketUrl(column.exchange, column.market, {
                        base: tradeBase(entry, row.token),
                        quote: entry.quote,
                        chain: column.market === "alpha" ? alpha?.chain : null,
                        contract: column.market === "alpha" ? alpha?.contract : null,
                      });
                      const source =
                        entry.listingSource === "exchange"
                          ? "exchange"
                          : entry.listingSource === "first_seen"
                            ? "first seen"
                            : null;
                      const label = marketLabel(column.exchange, column.market);
                      const leverage = formatLeverage(entry.maxLeverage);
                      return (
                        <tr key={cellKey(column.exchange, column.market)} className="border-b last:border-b-0">
                          <td className="px-3 py-2">{column.exchange}</td>
                          <td className="px-3 py-2">
                            <span className="block">{label.name}</span>
                            {label.subtitle ? (
                              <span className="block text-[11px] text-muted-foreground">{label.subtitle}</span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2 font-mono">{formatUsd(entry.volumeUsd)}</td>
                          <td className="px-3 py-2 font-mono">{leverage ?? "—"}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {formatDate(entry.listingDate)}
                            {source ? <span className="text-muted-foreground"> · {source}</span> : null}
                          </td>
                          <td className="px-3 py-2">
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noreferrer"
                                className="text-primary underline-offset-2 hover:underline"
                              >
                                Trade
                              </a>
                            ) : (
                              <span className="text-muted-foreground/50">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
