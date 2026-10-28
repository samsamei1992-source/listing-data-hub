"use client";

import { useState } from "react";

import { FilterBuilder, type SavedFilter } from "@/components/filter-builder";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { COVERAGE_GROUPS } from "@/lib/board-view";
import { EMPTY_DESK_FILTER, type DeskFilter } from "@/lib/board-filters";
import { COLUMNS, marketLabel } from "@/lib/columns";
import type { Condition } from "@/lib/filter";

function toggleValue<T>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export function FilterSidebar({
  filter,
  chains,
  conditions,
  saved,
  onChange,
  onConditions,
  onSave,
  onDelete,
  onApplySaved,
  onSaveView,
}: {
  filter: DeskFilter;
  chains: string[];
  conditions: Condition[];
  saved: SavedFilter[];
  onChange: (filter: DeskFilter) => void;
  onConditions: (conditions: Condition[]) => void;
  onSave: (name: string) => void;
  onDelete: (id: string) => void;
  onApplySaved: (filter: SavedFilter) => void;
  onSaveView: (name: string) => void;
}) {
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");
  const chainNames = [...new Set(chains)].sort((a, b) => a.localeCompare(b));

  return (
    <aside className="grid gap-4" data-testid="filter-sidebar">
      <div>
        <h2 className="font-heading text-lg font-medium tracking-tight">Filter</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Tiers, markets, chain, volume, age, and Nobitex. A saved view stays in this browser.
        </p>
      </div>

      <fieldset className="grid gap-2">
        <legend className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Tiers</legend>
        <div className="flex flex-wrap gap-2">
          {COVERAGE_GROUPS.map((group) => {
            const tier = Number(group.id) as 1 | 2 | 3;
            const on = filter.tiers.includes(tier);
            return (
              <Button
                key={group.id}
                type="button"
                size="sm"
                variant={on ? "secondary" : "outline"}
                aria-pressed={on}
                onClick={() => onChange({ ...filter, tiers: toggleValue(filter.tiers, tier).sort() })}
              >
                {group.label}
              </Button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Markets</legend>
        <div className="max-h-48 space-y-2 overflow-auto rounded-xl border bg-card p-2">
          {COVERAGE_GROUPS.map((group) => (
            <div key={group.id}>
              <p className="px-1 text-[11px] text-muted-foreground">{group.label}</p>
              {group.exchanges.map((exchange) => (
                <div key={exchange} className="mt-1">
                  <p className="px-1 text-xs font-medium">{exchange}</p>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 px-1 pb-1">
                    {COLUMNS.filter((column) => column.exchange === exchange).map((column) => {
                      const key = `${column.exchange}|${column.market}`;
                      const label = marketLabel(column.exchange, column.market);
                      return (
                        <label key={key} className="inline-flex items-center gap-1.5 text-xs">
                          <input
                            type="checkbox"
                            className="size-3.5 accent-primary"
                            checked={filter.markets.includes(key)}
                            onChange={() => onChange({ ...filter, markets: toggleValue(filter.markets, key) })}
                          />
                          {label.name}
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-1">
        <Label htmlFor="filter-chain">Chain</Label>
        <select
          id="filter-chain"
          className="h-8 rounded-lg border bg-card px-2 text-sm"
          value={filter.chain}
          onChange={(event) => onChange({ ...filter, chain: event.target.value })}
        >
          <option value="">Any chain</option>
          {chainNames.map((chain) => (
            <option key={chain} value={chain}>
              {chain}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="grid gap-1">
          <Label htmlFor="volume-min">Volume min</Label>
          <Input
            id="volume-min"
            inputMode="decimal"
            placeholder="USD"
            value={filter.volumeMin ?? ""}
            onChange={(event) => onChange({ ...filter, volumeMin: numberOrNull(event.target.value) })}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="volume-max">Volume max</Label>
          <Input
            id="volume-max"
            inputMode="decimal"
            placeholder="USD"
            value={filter.volumeMax ?? ""}
            onChange={(event) => onChange({ ...filter, volumeMax: numberOrNull(event.target.value) })}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="grid gap-1">
          <Label htmlFor="listing-age">Listed within days</Label>
          <Input
            id="listing-age"
            inputMode="numeric"
            placeholder="Any"
            value={filter.ageDays ?? ""}
            onChange={(event) => onChange({ ...filter, ageDays: numberOrNull(event.target.value) })}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="iranian-min">Iranian venues</Label>
          <Input
            id="iranian-min"
            inputMode="numeric"
            placeholder="Any"
            value={filter.iranianMin ?? ""}
            onChange={(event) => onChange({ ...filter, iranianMin: numberOrNull(event.target.value) })}
          />
        </div>
      </div>

      <div className="grid gap-1">
        <Label htmlFor="nobitex-status">Nobitex</Label>
        <select
          id="nobitex-status"
          className="h-8 rounded-lg border bg-card px-2 text-sm"
          value={filter.nobitex}
          onChange={(event) => onChange({ ...filter, nobitex: event.target.value as DeskFilter["nobitex"] })}
        >
          <option value="">Any</option>
          <option value="listed">Listed</option>
          <option value="convert-only">Convert only</option>
          <option value="not-listed">Not listed</option>
        </select>
      </div>

      <label className="inline-flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={filter.delisting}
          onChange={(event) => onChange({ ...filter, delisting: event.target.checked })}
        />
        Delisting announced
      </label>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setName("");
            setSaveOpen(true);
          }}
        >
          Save view
        </Button>
        <Button type="button" variant="ghost" onClick={() => onChange(EMPTY_DESK_FILTER)}>
          Clear sidebar
        </Button>
      </div>

      <details className="rounded-xl border bg-card p-3" data-testid="advanced-filter">
        <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
        <div className="mt-3">
          <FilterBuilder
            conditions={conditions}
            saved={saved}
            chains={chains}
            showExamples={false}
            onChange={onConditions}
            onSave={onSave}
            onDelete={onDelete}
            onApplySaved={onApplySaved}
          />
        </div>
      </details>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save this view</DialogTitle>
            <DialogDescription>
              The name, sidebar, and advanced conditions stay in this browser. Nothing is written to the database.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="view-name">Name</Label>
            <Input id="view-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Home gap, liquid" />
          </div>
          <DialogFooter>
            <Button
              type="button"
              disabled={name.trim().length === 0}
              onClick={() => {
                onSaveView(name.trim());
                setSaveOpen(false);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}

function numberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const number = Number(trimmed.replace(/,/g, ""));
  if (!Number.isFinite(number) || number < 0) return null;
  return number;
}
