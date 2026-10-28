"use client";

import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EXCHANGES, marketLabel, marketsFor } from "@/lib/columns";
import {
  PRESETS,
  conditionLabel,
  withIds,
  type Condition,
  type ConditionType,
} from "@/lib/filter";

export type SavedFilter = {
  id: string;
  name: string;
  conditions: Condition[];
};

const TYPES: { value: ConditionType; label: string }[] = [
  { value: "listed", label: "Listed on" },
  { value: "not_listed", label: "Not listed on" },
  { value: "volume_above", label: "Volume above" },
  { value: "on_chain", label: "On chain" },
  { value: "listed_within", label: "Listed within" },
];

const FALLBACK_CHAINS = ["Ethereum", "BSC", "Base", "Solana", "Arbitrum", "Tron"];

function Choice({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  const items = Object.fromEntries(options.map((option) => [option.value, option.label]));
  return (
    <Select items={items} value={value} onValueChange={(next) => next && onChange(String(next))}>
      <SelectTrigger aria-label={label} className="w-full min-w-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function FilterBuilder({
  conditions,
  saved,
  chains,
  onChange,
  onSave,
  onDelete,
  onApplySaved,
  showExamples = true,
}: {
  conditions: Condition[];
  saved: SavedFilter[];
  chains: string[];
  onChange: (conditions: Condition[]) => void;
  onSave: (name: string) => void;
  onDelete: (id: string) => void;
  onApplySaved: (filter: SavedFilter) => void;
  showExamples?: boolean;
}) {
  const [type, setType] = useState<ConditionType>("listed");
  const [exchange, setExchange] = useState("Binance");
  const [market, setMarket] = useState("alpha");
  const [usd, setUsd] = useState("100000");
  const [chain, setChain] = useState("BSC");
  const [days, setDays] = useState("7");
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");

  const marketOptions = useMemo(() => {
    return [
      { value: "any", label: "Any market" },
      ...marketsFor(exchange).map((item) => {
        const label = marketLabel(exchange, item);
        return { value: item, label: label.subtitle ? `${label.name} · ${label.subtitle}` : label.name };
      }),
    ];
  }, [exchange]);

  const marketValue = marketOptions.some((option) => option.value === market) ? market : "any";

  const chainOptions = useMemo(() => {
    const names = new Set([...FALLBACK_CHAINS, ...chains]);
    return [...names].sort((a, b) => a.localeCompare(b)).map((item) => ({ value: item, label: item }));
  }, [chains]);
  const chainValue = chainOptions.some((option) => option.value === chain) ? chain : (chainOptions[0]?.value ?? "BSC");

  function addCondition() {
    const parsedUsd = Number(usd.replace(/,/g, ""));
    const parsedDays = Number(days);
    if (type === "volume_above" && (!Number.isFinite(parsedUsd) || parsedUsd < 0)) return;
    if (type === "listed_within" && (!Number.isFinite(parsedDays) || parsedDays < 0)) return;
    const next: Condition =
      type === "on_chain"
        ? { id: crypto.randomUUID(), type, exchange: "", market: "", chain: chainValue }
        : {
            id: crypto.randomUUID(),
            type,
            exchange,
            market: marketValue === "any" ? "" : marketValue,
            ...(type === "volume_above" ? { usd: parsedUsd } : {}),
            ...(type === "listed_within" ? { days: parsedDays } : {}),
          };
    onChange([...conditions, next]);
  }

  return (
    <section className="flex flex-col gap-4" data-testid="filter-builder">
      {showExamples ? (
      <div>
        <h2 className="font-heading text-lg font-medium tracking-tight">Filter</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Every condition has to hold. Mix listing, recency, chain, absence, and USD volume.
        </p>
      </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Every condition has to hold, on top of the sidebar.
        </p>
      )}

      {showExamples ? <div className="grid gap-2">
        <Label>Example queries</Label>
        {PRESETS.map((preset) => (
          <Button
            key={preset.id}
            type="button"
            variant="outline"
            className="h-auto justify-start px-3 py-2 text-left whitespace-normal"
            data-testid={`preset-${preset.id}`}
            onClick={() => onChange(withIds(preset.conditions))}
          >
            <span>
              <span className="block text-sm font-medium">{preset.name}</span>
              <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                {preset.description}
              </span>
            </span>
          </Button>
        ))}
      </div> : null}

      <div className="grid gap-2 rounded-xl border bg-card p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <Choice
            label="Condition"
            value={type}
            onChange={(value) => setType(value as ConditionType)}
            options={TYPES}
          />
          {type === "on_chain" ? (
            <Choice label="Chain" value={chainValue} onChange={setChain} options={chainOptions} />
          ) : (
            <>
              <Choice
                label="Exchange"
                value={exchange}
                onChange={(value) => {
                  setExchange(value);
                  setMarket("any");
                }}
                options={EXCHANGES.map((item) => ({ value: item, label: item }))}
              />
              <Choice label="Market" value={marketValue} onChange={setMarket} options={marketOptions} />
            </>
          )}
          {type === "listed_within" ? (
            <div className="grid gap-1">
              <Label htmlFor="listed-days">Days</Label>
              <Input
                id="listed-days"
                inputMode="numeric"
                value={days}
                onChange={(event) => setDays(event.target.value)}
                aria-label="Listed within days"
              />
            </div>
          ) : null}
          {type === "volume_above" ? (
            <div className="grid gap-1">
              <Label htmlFor="volume-usd">USD volume</Label>
              <Input
                id="volume-usd"
                inputMode="decimal"
                value={usd}
                onChange={(event) => setUsd(event.target.value)}
                aria-label="Minimum USD volume"
              />
            </div>
          ) : null}
        </div>
        <Button type="button" onClick={addCondition} data-testid="add-condition">
          Add condition
        </Button>
      </div>

      <div className="grid gap-2" data-testid="condition-list">
        {conditions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No conditions yet. The table shows every token in the latest snapshot.
          </p>
        ) : (
          conditions.map((condition, index) => (
            <div key={condition.id} className="grid gap-1">
              {index > 0 ? (
                <span className="px-1 text-[11px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                  and
                </span>
              ) : null}
              <div className="flex items-start justify-between gap-2 rounded-lg border bg-card px-2.5 py-2">
                <span className="text-sm leading-snug">{conditionLabel(condition)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => onChange(conditions.filter((item) => item.id !== condition.id))}
                >
                  Remove
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={conditions.length === 0}
          onClick={() => {
            setName("");
            setSaveOpen(true);
          }}
        >
          Save filter
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={conditions.length === 0}
          onClick={() => onChange([])}
        >
          Clear
        </Button>
      </div>

      {saved.length > 0 ? (
        <div className="grid gap-2">
          <Label>Saved in this browser</Label>
          {saved.map((filter) => (
            <div key={filter.id} className="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-w-0 flex-1 justify-start"
                onClick={() => onApplySaved(filter)}
              >
                <span className="truncate">{filter.name}</span>
                <Badge variant="secondary">{filter.conditions.length}</Badge>
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={() => onDelete(filter.id)}>
                Delete
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save this filter</DialogTitle>
            <DialogDescription>
              The name stays in this browser, along with the conditions currently applied.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="filter-name">Name</Label>
            <Input
              id="filter-name"
              value={name}
              placeholder="Alpha names missing at home"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              disabled={name.trim().length === 0}
              onClick={() => {
                onSave(name.trim());
                setSaveOpen(false);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
