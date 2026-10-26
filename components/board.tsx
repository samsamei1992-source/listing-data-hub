"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { FilterBuilder, type SavedFilter } from "@/components/filter-builder";
import { LogoBar } from "@/components/logo-bar";
import { SiteNav } from "@/components/site-nav";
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
import { formatDate, formatRate, formatUsd } from "@/lib/format";
import { SELECTION_LIMIT } from "@/lib/logos/limits";
import type { BoardResponse } from "@/lib/types";

const PAGE_SIZE = 20;
const STORAGE_KEY = "listing-desk.saved-filters";
const STORAGE_EVENT = "listing-desk-filters";

function subscribeSaved(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(STORAGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(STORAGE_EVENT, onStoreChange);
  };
}

function readSaved() {
  return localStorage.getItem(STORAGE_KEY) ?? "[]";
}

function writeSaved(filters: SavedFilter[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
  window.dispatchEvent(new Event(STORAGE_EVENT));
}

const SORTS: { value: SortKey; label: string }[] = [
  { value: "newest", label: "Newest listing" },
  { value: "listed_on", label: "Listing date on filter" },
  { value: "volume", label: "Highest volume" },
  { value: "name", label: "Token A–Z" },
];

function parseSort(value: string | null): SortKey {
  if (value === "volume" || value === "name" || value === "newest" || value === "listed_on") return value;
  return "newest";
}

export function Board() {
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [conditions, setConditions] = useState<Condition[]>(() => parseConditions(search.get("q")));
  const [sort, setSort] = useState<SortKey>(() => parseSort(search.get("sort")));
  const [query, setQuery] = useState(() => search.get("s") ?? "");
  const [page, setPage] = useState(() => Math.max(0, Number(search.get("page") ?? "1") - 1));
  const savedRaw = useSyncExternalStore(subscribeSaved, readSaved, () => "[]");
  const saved = useMemo(() => {
    try {
      const parsed = JSON.parse(savedRaw) as SavedFilter[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [savedRaw]);
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectionId, setSelectionId] = useState<string | null>(() => search.get("sel"));
  const [selectionName, setSelectionName] = useState("");
  const [selectionReady, setSelectionReady] = useState(() => !search.get("sel"));
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [logoStatus, setLogoStatus] = useState<Record<string, string>>({});
  const loadedSelection = useRef<string | null>(search.get("sel") ? null : "");
  const dirty = useRef(false);
  const pendingSelection = useRef<string | null>(null);
  const selectedRef = useRef(selected);
  const nameRef = useRef(selectionName);
  selectedRef.current = selected;
  nameRef.current = selectionName;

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

  useEffect(() => {
    const params = new URLSearchParams();
    const encoded = serializeConditions(conditions);
    if (encoded) params.set("q", encoded);
    if (sort !== "newest") params.set("sort", sort);
    if (query.trim()) params.set("s", query.trim());
    if (page > 0) params.set("page", String(page + 1));
    if (selectionId) params.set("sel", selectionId);
    const next = params.toString();
    if (next !== search.toString()) {
      router.replace(next ? `${pathname}?${next}` : pathname, { scroll: false });
    }
  }, [conditions, sort, query, page, pathname, router, search, selectionId]);

  useEffect(() => {
    const id = search.get("sel");
    if (!id || loadedSelection.current === id) {
      if (!id) setSelectionReady(true);
      return;
    }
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

  const filtered = useMemo(() => {
    if (!board) return [];
    return board.tokens
      .filter((token) => matchesQuery(token, query) && matchesConditions(token, conditions))
      .sort(compareTokens(sort, conditions));
  }, [board, query, conditions, sort]);

  const chains = useMemo(() => {
    const names = new Set<string>();
    for (const token of board?.tokens ?? []) {
      for (const network of token.networks ?? []) names.add(network.chain);
    }
    return [...names];
  }, [board]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageTokens = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE).map((row) => row.token);
  const filteredTokens = filtered.map((row) => row.token);
  const allFilteredSelected = filteredTokens.length > 0 && filteredTokens.every((token) => selected.has(token));
  const someFilteredSelected = filteredTokens.some((token) => selected.has(token));
  const failures = board?.run?.results.filter((item) => item.status === "fail") ?? [];

  function toggleToken(token: string) {
    setSelectionError(null);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(token)) next.delete(token);
      else if (next.size >= SELECTION_LIMIT) {
        setSelectionError(`A logo package holds ${SELECTION_LIMIT} tokens.`);
        return current;
      } else next.add(token);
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
    if (union.size > SELECTION_LIMIT) {
      setSelectionError(
        `This filter would make ${union.size} tokens. A logo package holds ${SELECTION_LIMIT}. Narrow the filter first.`,
      );
      return;
    }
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
          <div>
            {board ? `${board.tokenCount.toLocaleString("en-US")} tokens` : "—"} ·{" "}
            {board ? `${board.instrumentCount.toLocaleString("en-US")} markets` : "—"}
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

      <div className="grid items-start gap-6 lg:grid-cols-[320px_minmax(0,1fr)]">
        <FilterBuilder
          conditions={conditions}
          saved={saved}
          chains={chains}
          onChange={(next) => {
            setConditions(next);
            setPage(0);
          }}
          onSave={(filterName) => {
            persist([
              { id: crypto.randomUUID(), name: filterName, conditions },
              ...saved,
            ]);
          }}
          onDelete={(id) => persist(saved.filter((item) => item.id !== id))}
          onApplySaved={(filter) => {
            setConditions(filter.conditions);
            setPage(0);
          }}
        />

        <section className="grid min-w-0 gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
              }}
              placeholder="Search ticker or alias"
              aria-label="Search tokens"
              className="sm:max-w-xs"
            />
            <Select
              items={Object.fromEntries(SORTS.map((item) => [item.value, item.label]))}
              value={sort}
              onValueChange={(value) => {
                if (value === "newest" || value === "volume" || value === "name" || value === "listed_on") {
                  setSort(value);
                  setPage(0);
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
                  : `${filtered.length.toLocaleString("en-US")} ${filtered.length === 1 ? "match" : "matches"}`}
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={filtered.length === 0}
                onClick={() => downloadCsv("token-listings.csv", toCsv(filtered, columns))}
              >
                Export CSV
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
            visible={pageTokens}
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
            onStatus={setLogoStatus}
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
                page={safePage}
                pageSize={PAGE_SIZE}
                selected={selected}
                onToggle={toggleToken}
                allSelected={allFilteredSelected}
                someSelected={someFilteredSelected}
                onToggleAll={toggleFilter}
                logoStatus={logoStatus}
              />
              <div className="flex items-center justify-between text-sm">
                <p className="text-muted-foreground">
                  {filtered.length === 0
                    ? "Nothing to page"
                    : `Showing ${safePage * PAGE_SIZE + 1}–${Math.min(filtered.length, (safePage + 1) * PAGE_SIZE)} · volume ${formatUsd(filtered.reduce((sum, row) => sum + row.totalVolumeUsd, 0))}`}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={safePage <= 0}
                    onClick={() => setPage(safePage - 1)}
                  >
                    Previous
                  </Button>
                  <span className="text-muted-foreground">
                    {safePage + 1} / {pageCount}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={safePage + 1 >= pageCount}
                    onClick={() => setPage(safePage + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
