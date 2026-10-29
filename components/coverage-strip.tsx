"use client";

import {
  COVERAGE_GROUPS,
  cellAt,
  exchangeAbbrev,
  marketShape,
  type MarketShape,
} from "@/lib/board-view";
import { marketLabel, marketsFor } from "@/lib/columns";
import { formatDate, formatUsd } from "@/lib/format";
import type { Cell, TokenRow } from "@/lib/types";

const SHAPE: Record<MarketShape, string> = {
  circle: "rounded-full",
  square: "rounded-none",
  diamond: "rotate-45 rounded-[1px]",
  rounded: "rounded-sm",
  ring: "rounded-full bg-transparent ring-2 ring-inset ring-violet-600",
};

const FILLED: Record<string, string> = {
  spot: "bg-emerald-700",
  futures: "bg-sky-700",
  alpha: "bg-amber-600",
  margin: "bg-teal-700",
  convert: "bg-violet-700",
};

function tip(exchange: string, market: string, cell: Cell | undefined): string {
  const label = marketLabel(exchange, market);
  const place = `${exchange} ${label.name}`;
  if (!cell) return `${place}: not listed`;
  const symbol = cell.symbols.find(Boolean) ?? "—";
  const volume = cell.volumeUsd == null ? "—" : formatUsd(cell.volumeUsd);
  const date = cell.listingDate ? formatDate(cell.listingDate) : "—";
  return `${place}: ${symbol} · ${volume} · ${date}`;
}

function Dot({ listed, market }: { listed: boolean; market: string }) {
  const shape = marketShape(market);
  const outline =
    shape === "diamond" ? "rotate-45 rounded-[1px]" : shape === "square" ? "rounded-none" : shape === "rounded" ? "rounded-sm" : "rounded-full";
  if (!listed) {
    return <span className={`inline-block size-2 shrink-0 border border-muted-foreground/40 ${outline}`} />;
  }
  if (shape === "ring") {
    return <span className={`inline-block size-2 shrink-0 ${SHAPE.ring}`} />;
  }
  return <span className={`inline-block size-2 shrink-0 ${SHAPE[shape]} ${FILLED[market] ?? "bg-foreground"}`} />;
}

export function CoverageStrip({ row }: { row: TokenRow }) {
  return (
    <div className="flex flex-nowrap items-center gap-3" data-testid={`coverage-${row.token}`}>
      {COVERAGE_GROUPS.map((group) => (
        <div key={group.id} className="flex gap-1.5 border-l border-border/80 pl-2 first:border-l-0 first:pl-0">
          {group.exchanges.map((exchange) => (
            <div key={exchange} className="flex w-max min-w-8 flex-col items-center gap-0.5">
              <span className="text-[9px] leading-none tracking-wide text-muted-foreground uppercase">
                {exchangeAbbrev(exchange)}
              </span>
              <span className="flex h-3 items-center gap-0.5">
                {marketsFor(exchange).map((market) => {
                  const cell = cellAt(row, exchange, market);
                  return (
                    <span key={market} title={tip(exchange, market, cell)} data-listed={cell ? "yes" : "no"}>
                      <Dot listed={!!cell} market={market} />
                    </span>
                  );
                })}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function CoverageLegend() {
  const items: { market: string; label: string }[] = [
    { market: "spot", label: "Spot" },
    { market: "futures", label: "Futures" },
    { market: "alpha", label: "Alpha" },
    { market: "margin", label: "Margin" },
    { market: "convert", label: "Convert" },
  ];
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {items.map((item) => (
        <li key={item.market} className="inline-flex items-center gap-1.5">
          <Dot listed market={item.market} />
          {item.label}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <Dot listed={false} market="spot" />
        Not listed
      </li>
    </ul>
  );
}
