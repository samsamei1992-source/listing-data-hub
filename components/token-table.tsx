"use client";

import { cellKey, tierLabel, type Column } from "@/lib/columns";
import { cellHighlighted, type Condition } from "@/lib/filter";
import { formatDate, formatFullUsd, formatUsd } from "@/lib/format";
import type { TokenRow } from "@/lib/types";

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
            {columns.map((column) => (
              <th
                key={cellKey(column.exchange, column.market)}
                className="border-l px-3 py-1.5 font-medium whitespace-nowrap"
                title={
                  column.exchange === "Bybit" && column.market === "futures"
                    ? "Bybit linear perpetuals"
                    : `${column.exchange} ${column.market}`
                }
              >
                {column.market}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {pageRows.length === 0 ? (
            <tr>
              <td colSpan={2 + columns.length} className="px-3 py-10 text-sm text-muted-foreground">
                No tokens match all of these conditions.
              </td>
            </tr>
          ) : (
            pageRows.map((row) => {
              const aliases = row.bases.filter((base) => base !== row.token);
              return (
                <tr key={row.token} className="border-b last:border-b-0 hover:bg-muted/40">
                  <th className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium whitespace-nowrap">
                    <div>{row.token}</div>
                    {aliases.length > 0 ? (
                      <div className="text-[11px] font-normal text-muted-foreground">
                        {aliases.join(" · ")}
                      </div>
                    ) : null}
                  </th>
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                    {formatDate(row.newest)}
                  </td>
                  {columns.map((column) => {
                    const key = cellKey(column.exchange, column.market);
                    const entry = row.cells[key];
                    const hot = cellHighlighted(column.exchange, column.market, conditions);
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
                            </div>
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
