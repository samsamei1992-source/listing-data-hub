"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import {
  FILTER_PRESETS,
  activePreset,
  matchesDeskFilter,
  parseDeskFilter,
  writeDeskFilter,
  type DeskFilter,
  type SavedView,
} from "@/lib/board-filters";
import {
  hiddenCounts,
  junkHidden,
  junkKinds,
  parseShownJunk,
  serializeShownJunk,
  type JunkKind,
} from "@/lib/board-view";
import { type SavedFilter } from "@/components/filter-builder";
import { FilterSidebar } from "@/components/filter-sidebar";
import { LogoBar } from "@/components/logo-bar";
import { SiteNav } from "@/components/site-nav";
import { TokenSheet } from "@/components/token-sheet";
import { TokenTable } from "@/components/token-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { COLUMNS, type Column } from "@/lib/columns";
import { downloadCsv, toCsv } from "@/lib/csv";
import {
  compareTokens,
  matchesConditions,
  matchesQuery,
  parseConditions,
  serializeConditions,
  type Condition,
  type SortKey,
} from "@/lib/filter";
import { formatDate, formatRate } from "@/lib/format";
import { scoreForRow } from "@/lib/listing-score";
import type { BoardSeries } from "@/lib/board-series";
import type { BoardResponse } from "@/lib/types";

const STORAGE_KEY = "listing-desk.saved-filters";
const STORAGE_EVENT = "listing-desk-filters";
const VIEW_KEY = "listing-desk.saved-views";
const VIEW_EVENT = "listing-desk-views";

function subscribeSaved(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(STORAGE_EVENT, onStoreChange);
  window.addEventListener(VIEW_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(STORAGE_EVENT, onStoreChange);
    window.removeEventListener(VIEW_EVENT, onStoreChange);
  };
}

function readSaved() {
  return localStorage.getItem(STORAGE_KEY) ?? "[]";
}

function writeSaved(filters: SavedFilter[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
  window.dispatchEvent(new Event(STORAGE_EVENT));
}

function readViews() {
  return localStorage.getItem(VIEW_KEY) ?? "[]";
}

function writeViews(views: SavedView[]) {
  localStorage.setItem(VIEW_KEY, JSON.stringify(views));
  window.dispatchEvent(new Event(VIEW_EVENT));
}

const JUNK_LABEL: Record<JunkKind, string> = {
  odd: "Odd tickers",
  fiat: "Fiat",
  stock: "Tokenized stocks",
  leveraged: "Leveraged tokens",
};

const SORTS: { value: SortKey; label: string }[] = [
  { value: "newest", label: "Newest listing" },
  { value: "listed_on", label: "Listing date on filter" },
  { value: "volume", label: "Highest volume" },
  { value: "score", label: "Listing score" },
  { value: "name", label: "Token A–Z" },
];

function parseSort(value: string | null): SortKey {
  if (value === "volume" || value === "name" || value === "newest" || value === "listed_on" || value === "score") return value;
  return "newest";
}

export function Board() {
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [conditions, setConditions] = useState<Condition[]>(() => parseConditions(search.get("q")));
  const [deskFilter, setDeskFilter] = useState<DeskFilter>(() => parseDeskFilter(search));
  const [sort, setSort] = useState<SortKey>(() => parseSort(search.get("sort")));
  const [query, setQuery] = useState(() => search.get("s") ?? "");
  const [view, setView] = useState<"coverage" | "grid">(() => (search.get("view") === "grid" ? "grid" : "coverage"));
  const [shownJunk, setShownJunk] = useState<Set<JunkKind>>(() => parseShownJunk(search.get("show")));
  const [openToken, setOpenToken] = useState<string | null>(() => search.get("token"));
  const [visibleTokens, setVisibleTokens] = useState<string[]>([]);
  const savedRaw = useSyncExternalStore(subscribeSaved, readSaved, () => "[]");
  const viewsRaw = useSyncExternalStore(subscribeSaved, readViews, () => "[]");
  const saved = useMemo(() => {
    try {
      const parsed = JSON.parse(savedRaw) as SavedFilter[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [savedRaw]);
  const views = useMemo(() => {
    try {
      const parsed = JSON.parse(viewsRaw) as SavedView[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [viewsRaw]);
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [series, setSeries] = useState<BoardSeries | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectionId, setSelectionId] = useState<string | null>(() => search.get("sel"));
  const [selectionName, setSelectionName] = useState("");
  const [selectionReady, setSelectionReady] = useState(() => !search.get("sel"));
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const loadedSelection = useRef<string | null>(search.get("sel") ? null : "");
  const dirty = useRef(false);
  const pendingSelection = useRef<string | null>(null);
  const selectedRef = useRef(selected);
  const nameRef = useRef(selectionName);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/board", { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "The book could not be loaded");
        return body as BoardResponse;
      })
      .then((body) => {
        setBoard(body);
        setError(null);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "The book could not be loaded");
        setLoading(false);
      });
    return () => controller.abort();
  }, [attempt]);

  const chartTokensKey = [...visibleTokens].sort().join(",");
  useEffect(() => {
    if (!chartTokensKey) return;
    const controller = new AbortController();
    const tokens = chartTokensKey.split(",");
    const chunks = Array.from({ length: Math.ceil(tokens.length / 100) }, (_, index) => tokens.slice(index * 100, (index + 1) * 100));
    Promise.all(chunks.map(async (chunk) => {
      const params = new URLSearchParams({ tokens: chunk.join(",") });
      const response = await fetch(`/api/board/series?${params}`, { signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "History did not load");
      return body as BoardSeries;
    }))
      .then((results) => setSeries({
        days: results.find((result) => result.days.length)?.days ?? [],
        volumes: Object.assign({}, ...results.map((result) => result.volumes)),
      }))
      .catch(() => {
        if (controller.signal.aborted) return;
        setSeries({ days: [], volumes: {} });
      });
    return () => controller.abort();
  }, [attempt, chartTokensKey]);

  useEffect(() => {
    const params = new URLSearchParams();
    const encoded = serializeConditions(conditions);
    if (encoded) params.set("q", encoded);
    writeDeskFilter(params, deskFilter);
    if (sort !== "newest") params.set("sort", sort);
    if (query.trim()) params.set("s", query.trim());
    if (view === "grid") params.set("view", "grid");
    const shown = serializeShownJunk(shownJunk);
    if (shown) params.set("show", shown);
    if (openToken) params.set("token", openToken);
    if (selectionId) params.set("sel", selectionId);
    const next = params.toString();
    if (next !== search.toString()) {
      router.replace(next ? `${pathname}?${next}` : pathname, { scroll: false });
    }
  }, [conditions, deskFilter, sort, query, view, shownJunk, openToken, pathname, router, search, selectionId]);

  useEffect(() => {
    const id = search.get("sel");
    if (!id || loadedSelection.current === id) return;
    const controller = new AbortController();
    fetch(`/api/selections/${id}`, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Selection not found");
        return body as { id: string; name: string; canonicals: string[] };
      })
      .then((body) => {
        loadedSelection.current = body.id;
        setSelectionId(body.id);
        setSelectionName(body.name);
        if (!dirty.current) setSelected(new Set(body.canonicals));
        setSelectionReady(true);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setSelectionError(reason instanceof Error ? reason.message : "Selection not found");
        setSelectionReady(true);
      });
    return () => controller.abort();
  }, [search]);

  useEffect(() => {
    selectedRef.current = selected;
    nameRef.current = selectionName;
  }, [selected, selectionName]);

  useEffect(() => {
    if (!selectionReady || !dirty.current) return;
    const snapshot = [...selectedRef.current];
    const name = selectionName;
    const handle = setTimeout(() => {
      const same = (left: string[], right: string[]) =>
        left.length === right.length && left.every((token) => right.includes(token));
      const run = async () => {
        let id = selectionId ?? (pendingSelection.current && pendingSelection.current !== "creating" ? pendingSelection.current : null);
        if (!id) {
          if (pendingSelection.current === "creating") return;
          pendingSelection.current = "creating";
          const response = await fetch("/api/selections", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, canonicals: snapshot }),
          });
          const body = await response.json();
          if (!response.ok) {
            pendingSelection.current = null;
            throw new Error(body.error || "Could not save the selection");
          }
          id = body.id as string;
          pendingSelection.current = id;
          loadedSelection.current = id;
          setSelectionId(id);
        } else {
          const response = await fetch(`/api/selections/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, canonicals: snapshot }),
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "Could not save the selection");
        }
        const current = [...selectedRef.current];
        if (same(snapshot, current) && name === nameRef.current) dirty.current = false;
      };
      run().catch((reason: unknown) => {
        setSelectionError(reason instanceof Error ? reason.message : "Could not save the selection");
      });
    }, 400);
    return () => clearTimeout(handle);
  }, [selected, selectionName, selectionReady, selectionId]);

  const columns = useMemo<Column[]>(() => {
    if (!board) return COLUMNS;
    const seen = new Set(COLUMNS.map((column) => `${column.exchange}|${column.market}`));
    const extra: Column[] = [];
    for (const token of board.tokens) {
      for (const key of Object.keys(token.cells)) {
        if (seen.has(key)) continue;
        seen.add(key);
        const [exchange, market] = key.split("|");
        extra.push({ exchange, market, tier: 3 });
      }
    }
    return [...COLUMNS, ...extra];
  }, [board]);

  const matched = useMemo(() => {
    if (!board) return [];
    const asOf = board.asOf ? new Date(`${board.asOf}T00:00:00Z`) : new Date();
    return board.tokens.filter(
      (token) =>
        matchesQuery(token, query) &&
        matchesConditions(token, conditions) &&
        matchesDeskFilter(token, deskFilter, Number.isNaN(asOf.getTime()) ? new Date() : asOf),
    );
  }, [board, query, conditions, deskFilter]);

  const junk = useMemo(() => hiddenCounts(matched, shownJunk), [matched, shownJunk]);

  const filtered = useMemo(() => {
    const rows = matched.filter((token) => !junkHidden(junkKinds(token), shownJunk));
    if (sort === "score") {
      return rows.sort((left, right) => {
        const delta =
          scoreForRow(right, right.momentum ?? null).total -
          scoreForRow(left, left.momentum ?? null).total;
        return delta || left.token.localeCompare(right.token);
      });
    }
    return rows.sort(compareTokens(sort, conditions));
  }, [matched, shownJunk, sort, conditions]);

  const chains = useMemo(() => {
    const names = new Set<string>();
    for (const token of board?.tokens ?? []) {
      for (const network of token.networks ?? []) names.add(network.chain);
    }
    return [...names];
  }, [board]);

  const filteredTokens = filtered.map((row) => row.token);
  const openRow = board?.tokens.find((token) => token.token === openToken) ?? null;
  const allFilteredSelected = filteredTokens.length > 0 && filteredTokens.every((token) => selected.has(token));
  const someFilteredSelected = filteredTokens.some((token) => selected.has(token));
  const failures = board?.run?.results.filter((item) => item.status === "fail") ?? [];

  function toggleToken(token: string) {
    setSelectionError(null);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(token)) next.delete(token);
      else next.add(token);
      dirty.current = true;
      return next;
    });
  }

  function toggleFilter() {
    setSelectionError(null);
    if (allFilteredSelected) {
      dirty.current = true;
      setSelected((current) => {
        const next = new Set(current);
        for (const token of filteredTokens) next.delete(token);
        return next;
      });
      return;
    }
    const union = new Set(selected);
    for (const token of filteredTokens) union.add(token);
    dirty.current = true;
    setSelected(union);
  }

  function persist(next: SavedFilter[]) {
    writeSaved(next);
  }

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <SiteNav />
          <p className="mt-3 text-xs font-medium tracking-[0.18em] text-primary uppercase">token-listing-tracker</p>
          <h1 className="font-heading text-4xl font-medium tracking-tight">Listing Desk</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Where each token is listed, the day it appeared, and yesterday&apos;s volume in USD.
            Dates come from the exchange when it publishes one, and from the first snapshot otherwise.
          </p>
        </div>
        <div className="text-sm text-muted-foreground sm:text-right">
          <div>Snapshot {board?.asOf ? formatDate(board.asOf) : "—"}</div>
          <div className="flex items-baseline gap-2 sm:justify-end" data-testid="desk-counts">
            <span className="text-base text-foreground">
              {board ? `${board.tokenCount.toLocaleString("en-US")} tokens` : "—"}
            </span>
            <span className="text-xs text-muted-foreground">
              {board ? `${board.instrumentCount.toLocaleString("en-US")} markets` : "—"}
            </span>
          </div>
          <div>Toman / USDT {formatRate(board?.rates.tomanPerUsdt ?? null)}</div>
        </div>
      </header>

      {failures.length > 0 ? (
        <div className="rounded-xl border border-amber-700/30 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <p className="font-medium">
            Last run kept going after {failures.length} source {failures.length === 1 ? "failure" : "failures"}.
            Those markets still show their previous snapshot.
          </p>
          <ul className="mt-2 grid gap-1">
            {failures.map((item) => (
              <li key={item.source}>
                <span className="font-medium">{item.source}.</span> {item.detail}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2" data-testid="preset-chips">
        {FILTER_PRESETS.map((preset) => {
          const on = activePreset(deskFilter) === preset.id && conditions.length === 0;
          return (
            <Button
              key={preset.id}
              type="button"
              size="sm"
              variant={on ? "secondary" : "outline"}
              aria-pressed={on}
              title={preset.description}
              data-testid={`chip-${preset.id}`}
              onClick={() => {
                setDeskFilter(preset.filter);
                setConditions([]);
              }}
            >
              {preset.name}
            </Button>
          );
        })}
        {views.map((viewItem) => (
          <span key={viewItem.id} className="inline-flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid={`view-${viewItem.id}`}
              onClick={() => {
                setDeskFilter(viewItem.filter);
                setConditions(viewItem.conditions);
                setQuery(viewItem.query);
              }}
            >
              {viewItem.name}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => writeViews(views.filter((item) => item.id !== viewItem.id))}>
              Remove
            </Button>
          </span>
        ))}
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[320px_minmax(0,1fr)]">
        <FilterSidebar
          filter={deskFilter}
          chains={chains}
          conditions={conditions}
          saved={saved}
          onChange={setDeskFilter}
          onConditions={setConditions}
          onSave={(filterName) => {
            persist([
              { id: crypto.randomUUID(), name: filterName, conditions },
              ...saved,
            ]);
          }}
          onDelete={(id) => persist(saved.filter((item) => item.id !== id))}
          onApplySaved={(filter) => {
            setConditions(filter.conditions);
          }}
          onSaveView={(filterName) => {
            writeViews([
              {
                id: crypto.randomUUID(),
                name: filterName,
                filter: deskFilter,
                conditions,
                query,
              },
              ...views,
            ]);
          }}
        />

        <section className="grid min-w-0 gap-3">
          <div className="flex flex-wrap items-center gap-2" data-testid="junk-toggles">
            {(Object.keys(JUNK_LABEL) as JunkKind[]).map((kind) => {
              const on = shownJunk.has(kind);
              const count = junk[kind];
              return (
                <Button
                  key={kind}
                  type="button"
                  size="sm"
                  variant={on ? "secondary" : "outline"}
                  aria-pressed={on}
                  data-testid={`show-${kind}`}
                  onClick={() => {
                    setShownJunk((current) => {
                      const next = new Set(current);
                      if (next.has(kind)) next.delete(kind);
                      else next.add(kind);
                      return next;
                    });
                  }}
                >
                  {JUNK_LABEL[kind]}
                  <span className="text-muted-foreground">
                    {count.toLocaleString("en-US")} {on ? "shown" : "hidden"}
                  </span>
                </Button>
              );
            })}
            <div className="ml-auto inline-flex rounded-lg border bg-card p-0.5">
              <Button
                type="button"
                size="sm"
                variant={view === "coverage" ? "secondary" : "ghost"}
                aria-pressed={view === "coverage"}
                data-testid="view-coverage"
                onClick={() => setView("coverage")}
              >
                Coverage
              </Button>
              <Button
                type="button"
                size="sm"
                variant={view === "grid" ? "secondary" : "ghost"}
                aria-pressed={view === "grid"}
                data-testid="view-grid"
                onClick={() => setView("grid")}
              >
                Grid view
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder="Search ticker or alias"
              aria-label="Search tokens"
              className="sm:max-w-xs"
            />
            <Select
              items={Object.fromEntries(SORTS.map((item) => [item.value, item.label]))}
              value={sort}
              onValueChange={(value) => {
                if (value === "newest" || value === "volume" || value === "name" || value === "listed_on" || value === "score") {
                  setSort(value);
                }
              }}
            >
              <SelectTrigger aria-label="Sort" className="w-full sm:w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SORTS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectionError ? (
              <p className="text-sm text-destructive sm:mr-auto" data-testid="selection-error">
                {selectionError}
              </p>
            ) : null}
            <div className="flex flex-1 items-center justify-between gap-2 sm:justify-end">
              <p className="text-sm text-muted-foreground" data-testid="match-count">
                {loading
                  ? "Loading the book…"
                  : `${filtered.length.toLocaleString("en-US")} ${filtered.length === 1 ? "match" : "matches"}${junk.total > 0 ? ` · ${junk.total.toLocaleString("en-US")} hidden` : ""}`}
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={filtered.length === 0}
                onClick={() => downloadCsv("token-listings.csv", toCsv(filtered, columns))}
              >
                Export CSV
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={selected.size === 0 || !board}
                data-testid="export-selected"
                onClick={() => {
                  const picked = board?.tokens.filter((token) => selected.has(token.token)) ?? [];
                  downloadCsv("selected-listings.csv", toCsv(picked, columns));
                }}
              >
                Export selected
              </Button>
            </div>
          </div>

          {loading ? (
            <div className="grid gap-2 rounded-xl border bg-card p-4" data-testid="loading">
              {Array.from({ length: 8 }, (_, index) => (
                <div key={index} className="h-8 animate-pulse rounded-md bg-muted" />
              ))}
            </div>
          ) : error ? (
            <div className="rounded-xl border bg-card px-4 py-8" data-testid="error">
              <p className="font-medium">The book didn&apos;t load.</p>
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
          ) : null}

          <LogoBar
            selected={[...selected]}
            visible={visibleTokens}
            selectionId={selectionId}
            selectionName={selectionName}
            onName={(name) => {
              dirty.current = true;
              setSelectionName(name);
            }}
            filteredCount={loading || !board ? null : filtered.length}
            onSelectAll={toggleFilter}
            onClear={() => {
              dirty.current = true;
              setSelectionError(null);
              setSelected(new Set());
            }}
            onStatus={() => undefined}
          />

          {loading ? null : error ? null : board && board.tokenCount === 0 ? (
            <div className="rounded-xl border bg-card px-4 py-8 text-sm" data-testid="empty">
              <p className="font-medium">No snapshot in the database yet.</p>
              <p className="mt-1 text-muted-foreground">
                The Vercel build seeds <code>data/tokens.csv</code> when the database is empty. A live
                snapshot is <code>npm run collect</code>, or the daily cron.
              </p>
            </div>
          ) : (
            <>
              <TokenTable
                rows={filtered}
                columns={columns}
                conditions={conditions}
                view={view}
                selected={selected}
                onToggle={toggleToken}
                allSelected={allFilteredSelected}
                someSelected={someFilteredSelected}
                onToggleAll={toggleFilter}
                onOpen={setOpenToken}
                onVisible={setVisibleTokens}
                volumes={series?.volumes ?? {}}
                onSortScore={() => setSort("score")}
              />
            </>
          )}
        </section>
      </div>
      <TokenSheet row={openRow} onClose={() => setOpenToken(null)} />
    </div>
  );
}
