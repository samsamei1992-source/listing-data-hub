"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { SiteNav } from "@/components/site-nav";
import { TokenMark } from "@/components/token-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AnnouncementView } from "@/lib/announcements/query";
import {
  PAGE_SIZE,
  announcementDetailLabel,
  announcementKindLabel,
  announcementKindOf,
  isDefaultAnnouncementFilter,
  parseAnnouncementQuery,
  serializeAnnouncementQuery,
  type AnnouncementFilter,
  type AnnouncementKind,
} from "@/lib/announcements/filter";
import { EXCHANGES } from "@/lib/columns";
import { formatTehran } from "@/lib/format";

type FeedResponse = {
  total: number;
  unlinked: number;
  page: number;
  pageSize: number;
  items: AnnouncementView[];
};

const KIND_OPTIONS: { value: AnnouncementKind | "any"; label: string }[] = [
  { value: "any", label: "Any type" },
  { value: "listing", label: "Listing" },
  { value: "delisting", label: "Delisting" },
  { value: "futures", label: "Futures" },
  { value: "deposit_withdrawal", label: "Deposit & withdrawal" },
  { value: "market_change", label: "Market change" },
  { value: "pair_removal", label: "Pair removal" },
  { value: "rebrand", label: "Rebrand" },
  { value: "other", label: "Other" },
];

const KIND_VARIANT = {
  delisting: "destructive",
  futures: "destructive",
  rebrand: "default",
  deposit_withdrawal: "default",
  market_change: "outline",
  pair_removal: "outline",
  listing: "secondary",
  other: "secondary",
} as const;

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
    <div className="grid gap-1">
      <Label>{label}</Label>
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
    </div>
  );
}

function draftFrom(filter: AnnouncementFilter): {
  exchange: string;
  kind: AnnouncementKind | "any";
  token: string;
  from: string;
  to: string;
} {
  return {
    exchange: filter.exchanges[0] ?? "any",
    kind: filter.kind ?? "any",
    token: filter.token ?? "",
    from: filter.from ?? "",
    to: filter.to ?? "",
  };
}

function AnnouncementFilters({
  filter,
  onApply,
}: {
  filter: AnnouncementFilter;
  onApply: (next: AnnouncementFilter) => void;
}) {
  const [draft, setDraft] = useState(() => draftFrom(filter));
  return (
    <form
      className="grid gap-3 rounded-xl border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply({
          ...filter,
          exchanges: draft.exchange === "any" ? [] : [draft.exchange],
          excludeExchanges: [],
          category: null,
          kind: draft.kind === "any" ? null : draft.kind,
          token: draft.token.trim().toUpperCase() || null,
          from: draft.from || null,
          to: draft.to || null,
          page: 1,
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Choice
          label="Source"
          value={draft.exchange}
          onChange={(value) => setDraft((current) => ({ ...current, exchange: value }))}
          options={[{ value: "any", label: "Any exchange" }, ...EXCHANGES.map((item) => ({ value: item, label: item }))]}
        />
        <Choice
          label="Type"
          value={draft.kind}
          onChange={(value) => setDraft((current) => ({ ...current, kind: value as AnnouncementKind | "any" }))}
          options={KIND_OPTIONS}
        />
        <div className="grid gap-1">
          <Label htmlFor="announcement-token">Token</Label>
          <Input
            id="announcement-token"
            value={draft.token}
            onChange={(event) => setDraft((current) => ({ ...current, token: event.target.value }))}
            placeholder="BTC"
            aria-label="Token"
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="announcement-from">From</Label>
          <Input
            id="announcement-from"
            type="date"
            value={draft.from}
            onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
            aria-label="From date"
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="announcement-to">To</Label>
          <Input
            id="announcement-to"
            type="date"
            value={draft.to}
            onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
            aria-label="To date"
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit">Apply</Button>
        <Button type="button" variant="outline" onClick={() => onApply(defaultReset())}>
          Reset
        </Button>
      </div>
    </form>
  );
}

function defaultReset(): AnnouncementFilter {
  return { ...parseAnnouncementQuery(new URLSearchParams("")), page: 1 };
}

export function AnnouncementsFeed() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const filter = useMemo(() => parseAnnouncementQuery(new URLSearchParams(query)), [query]);
  const [data, setData] = useState<FeedResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (query === "") {
      router.replace(`/announcements?${serializeAnnouncementQuery(filter)}`);
    }
  }, [query, filter, router]);

  useEffect(() => {
    const controller = new AbortController();
    const target = query ? `/api/announcements?${query}` : "/api/announcements";
    fetch(target, { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Announcements could not be loaded");
        return body as FeedResponse;
      })
      .then((body) => {
        setData(body);
        setError(null);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "Announcements could not be loaded");
        setLoading(false);
      });
    return () => controller.abort();
  }, [query, attempt]);

  function applyFilter(next: AnnouncementFilter) {
    const cleared = !next.listedExchange && next.exchanges.length === 0 && !next.kind && !next.token && !next.from && !next.to && next.excludeExchanges.length === 0;
    router.push(`/announcements?${serializeAnnouncementQuery({ ...next, all: cleared ? true : next.all && !next.listedExchange, page: 1 })}`);
  }

  function goToPage(page: number) {
    router.push(`/announcements?${serializeAnnouncementQuery({ ...filter, page })}`);
  }

  const nobitexOnly = !filter.all && filter.listedExchange === "Nobitex" && filter.listedMarket == null;
  const total = data?.total ?? 0;
  const page = data?.page ?? filter.page;
  const fromRow = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const toRow = Math.min(page * PAGE_SIZE, total);
  const defaultView = isDefaultAnnouncementFilter(filter);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6" data-testid="announcements-feed">
      <header className="flex flex-col gap-3 border-b pb-5">
        <SiteNav />
        <p className="mt-3 text-xs font-medium tracking-[0.18em] text-primary uppercase">listing desk</p>
        <h1 className="font-heading text-4xl font-medium tracking-tight">Announcements</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Every stored notice, newest first. Dates are Tehran time. Only tokens Nobitex has keeps notices that name an
          asset with an active Nobitex spot, margin, or convert market.
        </p>
      </header>

      <label className="flex items-start gap-3 rounded-xl border bg-card px-4 py-3 text-sm" data-testid="nobitex-toggle">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-primary"
          checked={nobitexOnly}
          onChange={(event) => {
            if (event.target.checked) {
              applyFilter({ ...filter, listedExchange: "Nobitex", listedMarket: null, all: false, excludeExchanges: [] });
              return;
            }
            applyFilter({ ...filter, listedExchange: null, listedMarket: null, all: true });
          }}
        />
        <span>
          <span className="font-medium">Only tokens Nobitex has</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            Notices with no linked token stay in the full list and drop out of this view.
          </span>
        </span>
      </label>

      <AnnouncementFilters key={query} filter={filter} onApply={applyFilter} />

      <p className="text-sm text-muted-foreground" data-testid="announcements-summary">
        {defaultView ? "Tokens on Nobitex" : filter.all ? "Every stored announcement" : "Custom filter"}
        {data ? ` · ${total.toLocaleString("en-US")} match${total === 1 ? "" : "es"}` : ""}
        {data && data.unlinked > 0
          ? ` · ${data.unlinked.toLocaleString("en-US")} with no linked token${nobitexOnly ? " (hidden here)" : ""}`
          : ""}
      </p>

      {loading ? (
        <div className="grid gap-2" data-testid="announcements-loading">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-16 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border bg-card px-4 py-8" data-testid="announcements-error">
          <p className="font-medium">Announcements didn&apos;t load.</p>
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
      ) : data && data.items.length === 0 ? (
        <div className="rounded-xl border bg-card px-4 py-8 text-sm" data-testid="announcements-empty">
          <p className="font-medium">No announcements in this view.</p>
          {nobitexOnly ? (
            <p className="mt-1 text-muted-foreground">
              This view keeps notices that name a token with an active Nobitex spot, margin, or convert market.
              Notices with no linked token are in the full list.
            </p>
          ) : (
            <p className="mt-1 text-muted-foreground">Widen the dates or clear a filter.</p>
          )}
          <Link href="/announcements?all=1" className="mt-3 inline-block underline-offset-2 hover:underline">
            See every announcement
          </Link>
        </div>
      ) : (
        <ol className="grid gap-3">
          {data?.items.map((item) => {
            const kind = announcementKindOf(item.category, item.subcategory);
            const variant = KIND_VARIANT[kind];
            const detail = announcementDetailLabel(item.category, item.subcategory);
            const chips = item.tokens.filter((token) => token.matchConfidence !== "low").slice(0, 8);
            const extra = item.tokens.length - chips.length;
            return (
              <li key={item.id} className="rounded-xl border bg-card px-4 py-3" data-testid="announcement-row">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{item.exchange}</span>
                  <Badge variant={variant}>{announcementKindLabel(item.category, item.subcategory)}</Badge>
                  {item.sourceCategory ? <span>{item.sourceCategory}</span> : null}
                  {detail ? <span className="capitalize">{detail}</span> : null}
                  <span className="ml-auto">{formatTehran(item.publishedAt)}</span>
                </div>
                <a
                  href={item.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 block font-medium underline-offset-2 hover:underline"
                  data-testid="announcement-source"
                >
                  {item.title}
                </a>
                {item.excerpt && item.excerpt !== item.title ? (
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{item.excerpt}</p>
                ) : null}
                {chips.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {chips.map((token) => (
                      <Link
                        key={`${token.canonical}-${token.symbolAsWritten}`}
                        href={`/token/${encodeURIComponent(token.canonical)}`}
                        className="inline-flex items-center gap-1.5 rounded-full border py-0.5 pr-2 pl-0.5 text-xs hover:bg-primary/10"
                        data-testid="announcement-token"
                      >
                        <TokenMark token={token.canonical} logoPart={token.logoPart} size="sm" />
                        <span className="font-mono">{token.canonical}</span>
                        {token.onNobitex ? <Badge variant="secondary">Nobitex</Badge> : null}
                      </Link>
                    ))}
                    {extra > 0 ? <span className="px-1 text-xs text-muted-foreground">+{extra}</span> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}

      {data && total > PAGE_SIZE ? (
        <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">
            {fromRow.toLocaleString("en-US")}–{toRow.toLocaleString("en-US")} of {total.toLocaleString("en-US")}
            {" · page "}
            {page.toLocaleString("en-US")} of {Math.max(1, Math.ceil(total / PAGE_SIZE)).toLocaleString("en-US")}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
              Newer
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={page * PAGE_SIZE >= total}
              onClick={() => goToPage(page + 1)}
            >
              Older
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
