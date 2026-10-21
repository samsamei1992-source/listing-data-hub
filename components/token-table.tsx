"use client";

import Link from "next/link";

import { cellKey, marketLabel, tierLabel, type Column } from "@/lib/columns";
import { cellHighlighted, type Condition } from "@/lib/filter";
import { formatDate, formatFullUsd, formatLeverage, formatUsd } from "@/lib/format";
import { marketUrl, pickAlphaContract, tradeBase } from "@/lib/links";
import type { TokenRow } from "@/lib/types";

function chainLabel(row: TokenRow): { text: string; ambiguous: boolean } {
  const networks = row.networks ?? [];
  const clean = networks.filter((network) => !network.ambiguous);
  const shownFrom = clean.length > 0 ? clean : networks;
  const names: string[] = [];
  for (const network of shownFrom) {
    if (!names.includes(network.chain)) names.push(network.chain);
  }
  const ambiguous = networks.some((network) => network.ambiguous);
  if (names.length === 0) return { text: "", ambiguous };
  const shown = names.slice(0, 3).join(" · ");
  const extra = names.length > 3 ? ` +${names.length - 3}` : "";
  return { text: `${shown}${extra}`, ambiguous };
}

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

export function TokenTable({
  rows,
  columns,
  conditions,
  page,
  pageSize,
}: {
  rows: TokenRow[];
  columns: Column[];
  conditions: Condition[];
  page: number;
  pageSize: number;
}) {
  const pageRows = rows.slice(page * pageSize, page * pageSize + pageSize);
  const groups: { exchange: string; tier: Column["tier"]; columns: Column[] }[] = [];
  for (const column of columns) {
    const last = groups[groups.length - 1];
    if (last && last.exchange === column.exchange) last.columns.push(column);
    else groups.push({ exchange: column.exchange, tier: column.tier, columns: [column] });
  }

  return (
    <div className="overflow-auto rounded-xl border bg-card" data-testid="token-table">
      <table className="w-max min-w-full border-collapse text-left">
        <thead className="sticky top-0 z-20 bg-card">
          <tr className="border-b text-[11px] tracking-wide text-muted-foreground uppercase">
            <th className="sticky left-0 z-30 bg-card px-3 py-2" rowSpan={2}>
              Token
            </th>
            <th className="px-3 py-2" rowSpan={2}>
              Newest
            </th>
            <th className="px-3 py-2" rowSpan={2}>
              Chains
            </th>
            {groups.map((group) => (
              <th
                key={group.exchange}
                colSpan={group.columns.length}
                className="border-l px-3 py-2 text-center"
              >
                <span className="block text-foreground">{group.exchange}</span>
                <span className="font-normal tracking-normal normal-case">{tierLabel(group.tier)}</span>
              </th>
            ))}
          </tr>
          <tr className="border-b text-[11px] text-muted-foreground">
            {columns.map((column) => {
              const label = marketLabel(column.exchange, column.market);
              return (
                <th
                  key={cellKey(column.exchange, column.market)}
                  className="border-l px-3 py-1.5 font-medium whitespace-nowrap"
                  title={
                    label.subtitle
                      ? `${column.exchange} ${label.name} · ${label.subtitle}`
                      : column.exchange === "Bybit" && column.market === "futures"
                        ? "Bybit linear perpetuals"
                        : `${column.exchange} ${column.market}`
                  }
                >
                  <span className="block">{label.name}</span>
                  {label.subtitle ? (
                    <span className="block font-normal tracking-normal normal-case">{label.subtitle}</span>
                  ) : null}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {pageRows.length === 0 ? (
            <tr>
              <td colSpan={3 + columns.length} className="px-3 py-10 text-sm text-muted-foreground">
                No tokens match all of these conditions.
              </td>
            </tr>
          ) : (
            pageRows.map((row) => {
              const aliases = row.bases.filter((base) => base !== row.token);
              const chains = chainLabel(row);
              return (
                <tr key={row.token} className="border-b last:border-b-0 hover:bg-muted/40">
                  <th className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium whitespace-nowrap">
                    <Link href={`/token/${encodeURIComponent(row.token)}`} className="hover:underline">
                      {row.token}
                    </Link>
                    {aliases.length > 0 ? (
                      <div className="text-[11px] font-normal text-muted-foreground">
                        {aliases.join(" · ")}
                      </div>
                    ) : null}
                  </th>
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                    {formatDate(row.newest)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-[12px] text-muted-foreground">
                    {chains.text ? (
                      <span title={chains.ambiguous ? "Two contracts share a chain" : chains.text}>
                        {chains.text}
                        {chains.ambiguous ? " · check" : ""}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/50">—</span>
                    )}
                  </td>
                  {columns.map((column) => {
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
                        className={`border-l px-3 py-2 align-top whitespace-nowrap ${hot ? "bg-primary/10" : ""}`}
                        title={
                          entry
                            ? `${entry.symbols.join(", ")} · ${formatFullUsd(entry.volumeUsd ?? 0)}`
                            : "Not listed"
                        }
                      >
                        {entry ? (
                          <div className="leading-tight">
                            <div className="font-mono text-[12px] text-foreground">
                              {formatUsd(entry.volumeUsd)}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {formatDate(entry.listingDate)}
                              {sourceLabel ? ` · ${sourceLabel}` : ""}
                            </div>
                            {leverage ? (
                              <div className="font-mono text-[11px] text-muted-foreground">{leverage}</div>
                            ) : null}
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[11px] text-primary underline-offset-2 hover:underline"
                              >
                                Trade
                              </a>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
