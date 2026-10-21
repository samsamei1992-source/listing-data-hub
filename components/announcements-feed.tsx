"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { SiteNav } from "@/components/site-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AnnouncementView } from "@/lib/announcements/query";
import {
  PAGE_SIZE,
  isDefaultAnnouncementFilter,
  parseAnnouncementQuery,
  serializeAnnouncementQuery,
  type AnnouncementFilter,
} from "@/lib/announcements/filter";
import type { AnnouncementCategory } from "@/lib/announcements/rules";
import { EXCHANGES, marketsFor } from "@/lib/columns";
import { formatTehran } from "@/lib/format";

type FeedResponse = {
  total: number;
  page: number;
  pageSize: number;
  items: AnnouncementView[];
};

const CATEGORY_LABEL: Record<string, string> = {
  delisting: "Delisting",
  rebrand: "Rebrand",
  market_change: "Market change",
  other: "Other",
};

const CATEGORY_VARIANT = {
  delisting: "destructive",
  rebrand: "default",
  market_change: "outline",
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

function draftFrom(filter: AnnouncementFilter) {
  return {
    exchange: filter.exchanges[0] ?? "any",
    hideNobitex: filter.excludeExchanges.includes("Nobitex"),
    category: filter.category ?? "any",
    token: filter.token ?? "",
    from: filter.from ?? "",
    to: filter.to ?? "",
    listedExchange: filter.listedExchange ?? "any",
    listedMarket: filter.listedMarket ?? "any",
  };
}

export function AnnouncementsFeed() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const filter = useMemo(() => parseAnnouncementQuery(new URLSearchParams(query)), [query]);
  const [draft, setDraft] = useState(() => draftFrom(filter));
  const [data, setData] = useState<FeedResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setDraft(draftFrom(filter));
  }, [filter]);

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

  function applyDraft() {
    const next: AnnouncementFilter = {
      exchanges: draft.exchange === "any" ? [] : [draft.exchange],
      excludeExchanges: draft.exchange === "any" && draft.hideNobitex ? ["Nobitex"] : [],
      category: draft.category === "any" ? null : (draft.category as AnnouncementCategory),
      token: draft.token.trim().toUpperCase() || null,
      from: draft.from || null,
      to: draft.to || null,
      listedExchange: draft.listedExchange === "any" ? null : draft.listedExchange,
      listedMarket:
        draft.listedExchange !== "any" && draft.listedMarket !== "any" ? draft.listedMarket : null,
      all: false,
      page: 1,
    };
    router.push(`/announcements?${serializeAnnouncementQuery(next)}`);
  }

  function goToPage(page: number) {
    router.push(`/announcements?${serializeAnnouncementQuery({ ...filter, page })}`);
  }

  const listedMarkets = draft.listedExchange === "any" ? [] : marketsFor(draft.listedExchange);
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
          Delistings, ticker changes, and market-condition notices from the tracked exchanges. Dates are Tehran time.
          The opening view is every exchange except Nobitex, limited to tokens Nobitex currently lists.
        </p>
      </header>

      <form
        className="grid gap-3 rounded-xl border bg-card p-3"
        onSubmit={(event) => {
          event.preventDefault();
          applyDraft();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Choice
            label="Exchange"
            value={draft.exchange}
            onChange={(value) => setDraft((current) => ({ ...current, exchange: value }))}
            options={[{ value: "any", label: "Any" }, ...EXCHANGES.map((item) => ({ value: item, label: item }))]}
          />
          <Choice
            label="Category"
            value={draft.category}
            onChange={(value) => setDraft((current) => ({ ...current, category: value }))}
            options={[
              { value: "any", label: "Any" },
              { value: "delisting", label: "Delisting" },
              { value: "rebrand", label: "Rebrand" },
              { value: "market_change", label: "Market change" },
              { value: "other", label: "Other" },
            ]}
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
            <Label htmlFor="hide-nobitex" className="cursor-pointer">
              <input
                id="hide-nobitex"
                type="checkbox"
                className="size-4 accent-primary"
                checked={draft.hideNobitex}
                disabled={draft.exchange !== "any"}
                onChange={(event) => setDraft((current) => ({ ...current, hideNobitex: event.target.checked }))}
              />
              Hide Nobitex
            </Label>
            <p className="text-xs text-muted-foreground">Ignored when one exchange is selected.</p>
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
          <Choice
            label="Tokens listed on"
            value={draft.listedExchange}
            onChange={(value) =>
              setDraft((current) => ({ ...current, listedExchange: value, listedMarket: "any" }))
            }
            options={[{ value: "any", label: "Any book" }, ...EXCHANGES.map((item) => ({ value: item, label: item }))]}
          />
          <Choice
            label="Market"
            value={draft.listedMarket}
            onChange={(value) => setDraft((current) => ({ ...current, listedMarket: value }))}
            options={[
              { value: "any", label: "Any market" },
              ...listedMarkets.map((item) => ({ value: item, label: item })),
            ]}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit">Apply</Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => router.push("/announcements?exclude=Nobitex&listed=Nobitex")}
          >
            Reset
          </Button>
          <Button type="button" variant="ghost" onClick={() => router.push("/announcements?all=1")}>
            All announcements
          </Button>
        </div>
      </form>

      <p className="text-sm text-muted-foreground" data-testid="announcements-summary">
        {defaultView
          ? "Default · exchanges other than Nobitex · tokens listed on Nobitex"
          : filter.all
            ? "Every stored announcement"
            : "Custom filter"}
        {data ? ` · ${total.toLocaleString("en-US")} match${total === 1 ? "" : "es"}` : ""}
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
          {defaultView ? (
            <p className="mt-1 text-muted-foreground">
              This filter hides Nobitex posts and keeps only notices that name a token currently listed on Nobitex.
              A fresh collect may still be paging the last 90 days.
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
            const variant = CATEGORY_VARIANT[item.category as keyof typeof CATEGORY_VARIANT] ?? "secondary";
            const chips = item.tokens.slice(0, 8);
            const extra = item.tokens.length - chips.length;
            return (
              <li key={item.id} className="rounded-xl border bg-card px-4 py-3" data-testid="announcement-row">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{item.exchange}</span>
                  <Badge variant={variant}>{CATEGORY_LABEL[item.category] ?? item.category}</Badge>
                  {item.subcategory ? (
                    <span className="capitalize">{item.subcategory.replaceAll("_", " ")}</span>
                  ) : null}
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
                        key={token.canonical}
                        href={`/token/${encodeURIComponent(token.canonical)}`}
                        className="rounded-full border px-2 py-0.5 font-mono text-xs hover:bg-primary/10"
                        data-testid="announcement-token"
                      >
                        {token.canonical}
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
