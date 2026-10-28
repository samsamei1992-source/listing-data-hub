"use client";

import { useEffect, useRef, useState } from "react";

import { CoverageLegend, CoverageStrip } from "@/components/coverage-strip";
import { Sparkline } from "@/components/sparkline";
import { TokenMark } from "@/components/token-mark";
import { Badge } from "@/components/ui/badge";
import {
  chainBadges,
  displayName,
  firstTier1Listing,
  nobitexStatus,
  nobitexStatusLabel,
  venueCounts,
  type NobitexStatus,
} from "@/lib/board-view";
import { cellKey, marketLabel, tierLabel, type Column } from "@/lib/columns";
import { cellHighlighted, type Condition } from "@/lib/filter";
import { formatDate, formatFullUsd, formatLeverage, formatUsd } from "@/lib/format";
import { competitorLag, isThinDex, momentumRatio, scoreBreakdown, scoreForRow } from "@/lib/listing-score";
import { marketUrl, pickAlphaContract, tradeBase } from "@/lib/links";
import type { TokenRow } from "@/lib/types";

const ROW_PX = 72;

function tradeHref(row: TokenRow, exchange: string, market: string): string | null {
  const entry = row.cells[cellKey(exchange, market)];
  if (!entry) return null;
  const alpha = exchange === "Binance" && market === "alpha" ? pickAlphaContract(row.networks) : null;
  return marketUrl(exchange, market, {
    base: tradeBase(entry, row.token),
    quote: entry.quote,
    chain: alpha?.chain,
    contract: alpha?.contract,
  });
}

function useVirtualWindow(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(640);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setHeight(node.clientHeight || 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const start = Math.max(0, Math.floor(scrollTop / ROW_PX) - 8);
  const end = Math.min(count, start + Math.ceil(height / ROW_PX) + 16);
  return { ref, start, end, setScrollTop };
}

function Identity({ row, onOpen }: { row: TokenRow; onOpen: (token: string) => void }) {
  const name = displayName(row.token, row.name);
  const badges = chainBadges(row.networks, 3);
  return (
    <button
      type="button"
      className="grid h-16 w-60 grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-x-2 overflow-hidden text-left"
      onClick={() => onOpen(row.token)}
      data-testid={`open-${row.token}`}
    >
      <TokenMark token={row.token} logoPart={row.logoPart} />
      <span className="min-w-0">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 font-medium">{row.token}</span>
          <span className="truncate text-xs text-muted-foreground">{name ?? "—"}</span>
        </span>
        <span className="block h-4 truncate text-xs leading-4 text-foreground/80">
          {row.faName ?? ""}
        </span>
        <span className="flex h-4 items-center gap-1 overflow-hidden">
          {badges.shown.map((badge) => (
            <Badge key={badge.chain} variant={badge.ambiguous ? "outline" : "secondary"} className="h-4 px-1 py-0 text-[10px] leading-4">
              {badge.chain}
            </Badge>
          ))}
          {badges.extra > 0 ? <span className="shrink-0 text-[10px] text-muted-foreground">+{badges.extra}</span> : null}
        </span>
      </span>
    </button>
  );
}

function DecisionCells({ row, volumes }: { row: TokenRow; volumes: Array<number | null> | undefined }) {
  const venues = venueCounts(row);
  const status = nobitexStatus(row);
  const score = scoreForRow(row, momentumRatio(volumes));
  const lag = competitorLag(row);
  const risks = [
    row.delistingAnnounced ? "Delisting" : null,
    venues.tier1 + venues.tier2 + venues.iranian === 1 ? "One venue" : null,
    isThinDex(row.dexLiquidityUsd) ? "Thin DEX" : null,
    row.openReview ? "Review" : null,
  ].filter((item): item is string => !!item);
  const tone: Record<NobitexStatus, string> = {
    listed: "text-foreground",
    "convert-only": "text-violet-800",
    "not-listed": "text-muted-foreground",
  };
  return (
    <>
      <td className="px-3 whitespace-nowrap tabular-nums" title={scoreBreakdown(score)} data-testid={`score-${row.token}`}>
        <span className="font-medium">{score.total}</span>
        <span className="ml-1 text-[10px] text-muted-foreground">est.</span>
      </td>
      <td className="px-3 whitespace-nowrap tabular-nums">
        {row.volumeKnown === false ? "—" : formatUsd(row.totalVolumeUsd)}
      </td>
      <td className="px-3">
        <Sparkline values={volumes} />
      </td>
      <td className="px-3 whitespace-nowrap text-xs tabular-nums" title="Tier 1 · tier 2 · Iranian">
        {venues.tier1} · {venues.tier2} · {venues.iranian}
      </td>
      <td className="px-3 whitespace-nowrap text-muted-foreground">{formatDate(firstTier1Listing(row))}</td>
      <td className={`px-3 whitespace-nowrap text-xs ${tone[status]}`}>
        <div>{nobitexStatusLabel(status)}</div>
        <div className="text-[10px] font-normal text-muted-foreground" title={lag ? `${lag.exchange} listed ${lag.days} days before Nobitex` : undefined}>
          {lag ? `${lag.exchange} ${lag.days}d before` : "—"}
        </div>
      </td>
      <td className="px-3 whitespace-nowrap text-[10px]">
        {risks.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          risks.map((risk) => (
            <Badge key={risk} variant={risk === "Delisting" ? "destructive" : "outline"} className="mr-1">
              {risk}
            </Badge>
          ))
        )}
      </td>
    </>
  );
}

function SelectBox({
  checked,
  indeterminate,
  label,
  testId,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  label: string;
  testId?: string;
  onChange: () => void;
}) {
  return (
    <input
      type="checkbox"
      className="size-4 accent-primary"
      checked={checked}
      ref={(node) => {
        if (node) node.indeterminate = !!indeterminate && !checked;
      }}
      onChange={onChange}
      aria-label={label}
      data-testid={testId}
    />
  );
}

export function TokenTable({
  rows,
  columns,
  conditions,
  view,
  selected,
  onToggle,
  allSelected,
  someSelected,
  onToggleAll,
  onOpen,
  onVisible,
  volumes,
  onSortScore,
}: {
  rows: TokenRow[];
  columns: Column[];
  conditions: Condition[];
  view: "coverage" | "grid";
  selected: Set<string>;
  onToggle: (token: string) => void;
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll: () => void;
  onOpen: (token: string) => void;
  onVisible: (tokens: string[]) => void;
  volumes: Record<string, Array<number | null>>;
  onSortScore: () => void;
}) {
  const { ref, start, end, setScrollTop } = useVirtualWindow(rows.length);
  const visible = rows.slice(start, end);
  const visibleKey = visible.map((row) => row.token).join("|");

  useEffect(() => {
    onVisible(visible.map((row) => row.token));
    // The parent stores this for the logo bar. The key is the window, not the callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey]);

  const groups: { exchange: string; tier: Column["tier"]; columns: Column[] }[] = [];
  for (const column of columns) {
    const last = groups[groups.length - 1];
    if (last && last.exchange === column.exchange) last.columns.push(column);
    else groups.push({ exchange: column.exchange, tier: column.tier, columns: [column] });
  }

  const topPad = start * ROW_PX;
  const bottomPad = Math.max(0, (rows.length - end) * ROW_PX);
  const colSpan = view === "coverage" ? 9 : 8 + columns.length;

  return (
    <div className="grid gap-2">
      {view === "coverage" ? <CoverageLegend /> : null}
      <div
        ref={ref}
        className="max-h-[70vh] overflow-auto rounded-xl border bg-card"
        data-testid="token-table"
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <table className="w-max min-w-full border-collapse text-left text-sm">
          <thead className="sticky top-0 z-20 bg-card">
            <tr className="border-b text-[11px] tracking-wide text-muted-foreground uppercase">
              <th className="sticky left-0 z-30 w-72 min-w-72 bg-card px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>
                <label className="inline-flex items-center gap-2">
                  <SelectBox
                    checked={allSelected}
                    indeterminate={someSelected}
                    label="Select every token in this filter"
                    testId="select-all-filter"
                    onChange={onToggleAll}
                  />
                  Token
                </label>
              </th>
              {view === "coverage" ? (
                <th className="px-3 py-2">Coverage</th>
              ) : null}
              <th className="px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>
                <button type="button" className="uppercase" onClick={onSortScore}>
                  Score
                </button>
              </th>
              <th className="px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>24h volume</th>
              <th className="px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>7d</th>
              <th className="px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>Venues</th>
              <th className="px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>Tier-1 listed</th>
              <th className="px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>Nobitex</th>
              <th className="px-3 py-2" rowSpan={view === "grid" ? 2 : 1}>Risk</th>
              {view === "grid"
                ? groups.map((group) => (
                    <th key={group.exchange} colSpan={group.columns.length} className="border-l px-3 py-2 text-center">
                      <span className="block text-foreground">{group.exchange}</span>
                      <span className="font-normal tracking-normal normal-case">{tierLabel(group.tier)}</span>
                    </th>
                  ))
                : null}
            </tr>
            {view === "grid" ? (
              <tr className="border-b text-[11px] text-muted-foreground">
                {columns.map((column) => {
                  const label = marketLabel(column.exchange, column.market);
                  return (
                    <th
                      key={cellKey(column.exchange, column.market)}
                      className="border-l px-3 py-1.5 font-medium whitespace-nowrap"
                      title={label.subtitle ? `${column.exchange} ${label.name} · ${label.subtitle}` : `${column.exchange} ${column.market}`}
                    >
                      <span className="block">{label.name}</span>
                      {label.subtitle ? (
                        <span className="block font-normal tracking-normal normal-case">{label.subtitle}</span>
                      ) : null}
                    </th>
                  );
                })}
              </tr>
            ) : null}
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={colSpan} className="px-3 py-10 text-sm text-muted-foreground">
                  No tokens match.
                </td>
              </tr>
            ) : (
              <>
                {topPad > 0 ? (
                  <tr aria-hidden>
                    <td colSpan={colSpan} style={{ height: topPad, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
                {visible.map((row) => (
                  <tr key={row.token} className="border-b last:border-b-0 hover:bg-muted/40" style={{ height: ROW_PX }}>
                    <th className="sticky left-0 z-10 w-72 min-w-72 bg-card px-3 text-left font-medium">
                      <span className="flex items-center gap-2">
                        <SelectBox
                          checked={selected.has(row.token)}
                          label={`Select ${row.token}`}
                          testId={`select-${row.token}`}
                          onChange={() => onToggle(row.token)}
                        />
                        <Identity row={row} onOpen={onOpen} />
                      </span>
                    </th>
                    {view === "coverage" ? (
                      <td className="px-3">
                        <CoverageStrip row={row} />
                      </td>
                    ) : null}
                    <DecisionCells row={row} volumes={volumes[row.token]} />
                    {view === "grid"
                      ? columns.map((column) => {
                          const key = cellKey(column.exchange, column.market);
                          const entry = row.cells[key];
                          const hot = cellHighlighted(column.exchange, column.market, conditions);
                          const href = tradeHref(row, column.exchange, column.market);
                          const sourceLabel =
                            entry?.listingSource === "exchange"
                              ? "exchange"
                              : entry?.listingSource === "first_seen"
                                ? "first seen"
                                : null;
                          const leverage = formatLeverage(entry?.maxLeverage);
                          return (
                            <td
                              key={key}
                              className={`border-l px-3 align-middle whitespace-nowrap ${hot ? "bg-primary/10" : ""}`}
                              title={
                                entry
                                  ? `${entry.symbols.filter(Boolean).join(", ") || "—"} · ${entry.volumeUsd == null ? "—" : formatFullUsd(entry.volumeUsd)} · ${formatDate(entry.listingDate)}`
                                  : "Not listed"
                              }
                            >
                              {entry ? (
                                <div className="leading-tight">
                                  <div className="font-mono text-[12px]">{entry.volumeUsd == null ? "—" : formatUsd(entry.volumeUsd)}</div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {formatDate(entry.listingDate)}
                                    {sourceLabel ? ` · ${sourceLabel}` : ""}
                                  </div>
                                  {leverage ? <div className="font-mono text-[11px] text-muted-foreground">{leverage}</div> : null}
                                  {href ? (
                                    <a href={href} target="_blank" rel="noreferrer" className="text-[11px] text-primary underline-offset-2 hover:underline">
                                      Trade
                                    </a>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="text-muted-foreground/40">—</span>
                              )}
                            </td>
                          );
                        })
                      : null}
                  </tr>
                ))}
                {bottomPad > 0 ? (
                  <tr aria-hidden>
                    <td colSpan={colSpan} style={{ height: bottomPad, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
              </>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
