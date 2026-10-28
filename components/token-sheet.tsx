"use client";

import Link from "next/link";

import { TokenMark } from "@/components/token-mark";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  chainBadges,
  displayName,
  firstTier1Listing,
  nobitexStatus,
  nobitexStatusLabel,
  venueCounts,
} from "@/lib/board-view";
import { COLUMNS, cellKey, marketLabel } from "@/lib/columns";
import { formatDate, formatLeverage, formatUsd } from "@/lib/format";
import { marketUrl, pickAlphaContract, tradeBase } from "@/lib/links";
import type { TokenRow } from "@/lib/types";

export function TokenSheet({ row, onClose }: { row: TokenRow | null; onClose: () => void }) {
  const name = row ? displayName(row.token, row.name) : null;
  const badges = chainBadges(row?.networks, 8);
  const venues = row ? venueCounts(row) : null;
  const status = row ? nobitexStatus(row) : null;
  const listed = row ? COLUMNS.filter((column) => row.cells[cellKey(column.exchange, column.market)]) : [];

  return (
    <Dialog open={row != null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="top-0 right-0 left-auto flex h-dvh max-h-dvh w-full max-w-md translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-md">
        {row && status && venues ? (
          <>
            <DialogHeader className="border-b px-4 py-4 pr-12">
              <div className="flex items-start gap-3">
                <TokenMark token={row.token} logoPart={row.logoPart} />
                <div className="min-w-0">
                  <DialogTitle className="text-xl">{row.token}</DialogTitle>
                  <DialogDescription>
                    {name ?? "—"}
                    {row.faName ? <span className="mt-0.5 block text-foreground" dir="rtl">{row.faName}</span> : null}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <div className="flex-1 overflow-y-auto px-4 py-4">
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">24h volume</dt>
                  <dd className="mt-0.5 font-medium">{row.volumeKnown === false ? "—" : formatUsd(row.totalVolumeUsd)}</dd>
                </div>
                <div>
                  <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">Venues</dt>
                  <dd className="mt-0.5 font-medium">{venues.tier1} · {venues.tier2} · {venues.iranian}</dd>
                </div>
                <div>
                  <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">First tier-1</dt>
                  <dd className="mt-0.5">{formatDate(firstTier1Listing(row))}</dd>
                </div>
                <div>
                  <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">Nobitex</dt>
                  <dd className="mt-0.5">{nobitexStatusLabel(status)}</dd>
                </div>
              </dl>

              <div className="mt-4 flex flex-wrap gap-1">
                {badges.shown.length === 0 ? (
                  <span className="text-xs text-muted-foreground">No chain on file.</span>
                ) : (
                  badges.shown.map((badge) => (
                    <Badge key={badge.chain} variant={badge.ambiguous ? "outline" : "secondary"}>
                      {badge.chain}
                      {badge.ambiguous ? " · check" : ""}
                    </Badge>
                  ))
                )}
              </div>

              {row.bases.some((base) => base !== row.token) ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  Also {row.bases.filter((base) => base !== row.token).join(" · ")}
                </p>
              ) : null}

              <h3 className="mt-5 text-[11px] tracking-wide text-muted-foreground uppercase">Listings</h3>
              {listed.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">No active market in this snapshot.</p>
              ) : (
                <ul className="mt-2 divide-y rounded-xl border">
                  {listed.map((column) => {
                    const entry = row.cells[cellKey(column.exchange, column.market)];
                    if (!entry) return null;
                    const label = marketLabel(column.exchange, column.market);
                    const alpha = column.exchange === "Binance" && column.market === "alpha" ? pickAlphaContract(row.networks ?? []) : null;
                    const href = marketUrl(column.exchange, column.market, {
                      base: tradeBase(entry, row.token),
                      quote: entry.quote,
                      chain: alpha?.chain,
                      contract: alpha?.contract,
                    });
                    const leverage = formatLeverage(entry.maxLeverage);
                    return (
                      <li key={cellKey(column.exchange, column.market)} className="px-3 py-2 text-sm">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="font-medium">
                            {column.exchange} {label.name}
                            {label.subtitle ? <span className="ml-1 font-normal text-muted-foreground">{label.subtitle}</span> : null}
                          </span>
                          <span className="font-mono text-xs">{entry.volumeUsd == null ? "—" : formatUsd(entry.volumeUsd)}</span>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {entry.symbols.filter(Boolean).join(", ") || "—"}
                          {" · "}
                          {formatDate(entry.listingDate)}
                          {entry.listingSource === "exchange" ? " · exchange" : entry.listingSource === "first_seen" ? " · first seen" : ""}
                          {leverage ? ` · ${leverage}` : ""}
                        </p>
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer" className="text-xs text-primary underline-offset-2 hover:underline">
                            Trade
                          </a>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}

              <Link
                href={`/token/${encodeURIComponent(row.token)}`}
                className="mt-4 inline-flex text-sm text-primary underline-offset-2 hover:underline"
              >
                Open the full {row.token} page
              </Link>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
