"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FETCH_BATCH } from "@/lib/logos/limits";
import { buildLogoZip } from "@/lib/logos/package";

type LogoRow = {
  canonical: string;
  status: string;
};

export function LogoBar({
  selected,
  visible,
  selectionId,
  selectionName,
  onName,
  filteredCount,
  onSelectAll,
  onClear,
  onStatus,
}: {
  selected: string[];
  visible: string[];
  selectionId: string | null;
  selectionName: string;
  onName: (name: string) => void;
  filteredCount: number | null;
  onSelectAll: () => void;
  onClear: () => void;
  onStatus: (status: Record<string, string>) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [includeCdn, setIncludeCdn] = useState(false);
  const [busy, setBusy] = useState<"find" | "zip" | null>(null);
  const [progress, setProgress] = useState("");
  const [status, setStatus] = useState<Record<string, string>>({});

  const watched = [...new Set([...selected, ...visible])];
  const watchedKey = watched.join("|");
  const shownStatus = watched.length ? status : {};

  useEffect(() => {
    if (!watched.length) {
      onStatus({});
      return;
    }
    const controller = new AbortController();
    fetch("/api/logos/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canonicals: watched }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Logo status failed");
        return body.results as LogoRow[];
      })
      .then((results) => {
        const next: Record<string, string> = {};
        for (const row of results) {
          if (row.status !== "unchecked") next[row.canonical] = row.status;
        }
        setStatus(next);
        onStatus(next);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "Logo status failed");
      });
    return () => controller.abort();
    // onStatus is a setState from the desk and stays stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedKey]);

  const counts = { onCdn: 0, found: 0, missing: 0, ambiguous: 0, unchecked: 0 };
  for (const token of selected) {
    const value = status[token];
    if (value === "on_cdn") counts.onCdn += 1;
    else if (value === "found") counts.found += 1;
    else if (value === "missing") counts.missing += 1;
    else if (value === "ambiguous") counts.ambiguous += 1;
    else counts.unchecked += 1;
  }

  async function findLogos() {
    const todo = selected.filter((token) => {
      const value = status[token];
      return value !== "on_cdn" && value !== "found" && value !== "ambiguous";
    });
    if (!todo.length) {
      setNote("Every selected token already has a logo status.");
      return;
    }
    setBusy("find");
    setError(null);
    setNote(null);
    const next = { ...status };
    try {
      let index = 0;
      while (index < todo.length) {
        const batch = todo.slice(index, index + FETCH_BATCH);
        setProgress(`Finding logos ${Math.min(index + batch.length, todo.length)} of ${todo.length}`);
        const response = await fetch("/api/logos/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ canonicals: batch }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Logo fetch failed");
        for (const row of body.results as LogoRow[]) next[row.canonical] = row.status;
        setStatus({ ...next });
        onStatus({ ...next });
        const pending = new Set((body.pending as string[] | undefined) ?? []);
        const unresolved = batch.filter((token) => pending.has(token) || next[token] == null);
        if (unresolved.length && unresolved.length === batch.length && pending.size === batch.length) {
          throw new Error("Logo fetch ran out of time. Run Find logos again for the rest.");
        }
        if (unresolved.length) todo.splice(index + batch.length, 0, ...unresolved);
        index += batch.length;
      }
      setProgress("");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Logo fetch failed");
    } finally {
      setBusy(null);
    }
  }

  async function download() {
    if (!selectionId) {
      setError("Tick a token and wait a moment for the selection link to save.");
      return;
    }
    if (counts.unchecked > 0) {
      setError("Find logos before downloading. Unchecked tokens are still in the selection.");
      return;
    }
    setBusy("zip");
    setError(null);
    try {
      const response = await fetch("/api/logos/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectionId, includeCdn }),
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error || "Export failed");
      }
      const body = (await response.json()) as {
        filename: string;
        csv: string;
        files: { canonical: string; pngPath: string; svgPath: string }[];
      };
      const zipped = await buildLogoZip({
        csv: body.csv,
        files: body.files,
        onProgress: (done, total) => setProgress(total ? `Packing ${done} of ${total}` : ""),
        fetchAsset: async (canonical, part) => {
          const file = await fetch(`/api/logos/asset/${encodeURIComponent(canonical)}?part=${part}`);
          if (!file.ok) return null;
          return new Uint8Array(await file.arrayBuffer());
        },
      });
      const bytes = new ArrayBuffer(zipped.byteLength);
      new Uint8Array(bytes).set(zipped);
      const blob = new Blob([bytes], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = body.filename || `crypto-logos-${selectionId}.zip`;
      anchor.click();
      URL.revokeObjectURL(url);
      setProgress("");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Export failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-2 rounded-xl border bg-card p-3" data-testid="logo-bar">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <p className="text-sm" data-testid="selection-count">
          <span className="font-medium">{selected.length.toLocaleString("en-US")} selected</span>
          {filteredCount == null ? null : (
            <span className="text-muted-foreground"> · {filteredCount.toLocaleString("en-US")} in this filter</span>
          )}
        </p>
        <Input
          value={selectionName}
          onChange={(event) => onName(event.target.value)}
          placeholder="Selection name"
          aria-label="Selection name"
          className="lg:max-w-xs"
        />
        <div className="flex flex-wrap gap-2 lg:ml-auto">
          <Button type="button" variant="outline" onClick={onSelectAll} disabled={filteredCount == null || filteredCount === 0 || busy != null}>
            Select filter
          </Button>
          <Button type="button" variant="ghost" onClick={onClear} disabled={selected.length === 0 || busy != null}>
            Clear
          </Button>
          <Button type="button" disabled={selected.length === 0 || busy != null} data-testid="find-logos" onClick={findLogos}>
            {busy === "find" ? "Finding…" : "Find logos"}
          </Button>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={includeCdn} onChange={(event) => setIncludeCdn(event.target.checked)} />
            Include files already on the CDN
          </label>
          <Button
            type="button"
            variant="outline"
            disabled={selected.length === 0 || busy != null}
            data-testid="download-logos"
            onClick={download}
          >
            {busy === "zip" ? "Packing…" : "Download ZIP"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!selectionId}
            data-testid="alpha-checklist-link"
            nativeButton={false}
            render={<Link href={selectionId ? `/alpha?sel=${encodeURIComponent(selectionId)}` : "/alpha"} />}
          >
            Alpha checklist
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="logo-summary">
        {selected.length === 0
          ? "Tick tokens, or select this filter."
          : `${counts.onCdn} on CDN · ${counts.found} new · ${counts.missing} missing · ${counts.ambiguous} ambiguous · ${counts.unchecked} not checked`}
        {progress ? ` · ${progress}` : ""}
      </p>
      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      {error ? (
        <p className="text-sm text-destructive" data-testid="logo-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
