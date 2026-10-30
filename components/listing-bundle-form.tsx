"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ChainMap, ListingForm } from "@/lib/alpha/bundle";

type TokenRow = {
  canonical: string;
  exchangeName: string;
  faName: string;
  faSource: string;
  hasPng: boolean;
  hasStoredSvg: boolean;
  chains: Array<{ id: string; name: string; kind: string; decimals: number | null; contractAddress: string }>;
};

type Editor = {
  name: string;
  chainMap: ChainMap;
  chains: Array<{ id: string; name: string; used: boolean }>;
  form: ListingForm;
  tokens: TokenRow[];
};

export async function downloadBatchFolder(selectionId: string): Promise<{ ok: boolean; reasons: string[]; error?: string }> {
  const response = await fetch(`/api/alpha/batch?sel=${encodeURIComponent(selectionId)}`);
  if (response.status === 409) {
    const body = (await response.json()) as { reasons?: string[]; error?: string };
    return { ok: false, reasons: body.reasons?.length ? body.reasons : [body.error || "Batch folder is not ready"] };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    return { ok: false, reasons: [], error: body.error || "Could not download the batch folder" };
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `listing-batch-${selectionId}.zip`;
  link.click();
  URL.revokeObjectURL(url);
  return { ok: true, reasons: [] };
}

export function ListingBundleForm({
  selectionId,
  reasons,
}: {
  selectionId: string;
  reasons: string[];
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/alpha/listing?sel=${encodeURIComponent(selectionId)}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as Editor & { error?: string };
        if (!response.ok) throw new Error(body.error || "Could not read the listing form");
        return body;
      })
      .then((body) => {
        setEditor(body);
        setError(null);
        setSaved(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "Could not read the listing form");
      });
    return () => controller.abort();
  }, [selectionId]);

  function patchForm(patch: Partial<ListingForm>) {
    setEditor((current) => (current ? { ...current, form: { ...current.form, ...patch } } : current));
    setSaved(false);
  }

  function patchToken(canonical: string, patch: Partial<ListingForm["tokens"][string]>) {
    setEditor((current) => {
      if (!current) return current;
      const prev = current.form.tokens[canonical];
      if (!prev) return current;
      return {
        ...current,
        form: { ...current.form, tokens: { ...current.form.tokens, [canonical]: { ...prev, ...patch } } },
      };
    });
    setSaved(false);
  }

  function patchChain(chainId: string, patch: Partial<ChainMap[string]>) {
    setEditor((current) => {
      if (!current) return current;
      const prev = current.chainMap[chainId] ?? { adminSymbol: "", alphaNetwork: "" };
      return { ...current, chainMap: { ...current.chainMap, [chainId]: { ...prev, ...patch } } };
    });
    setSaved(false);
  }

  async function save() {
    if (!editor) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/alpha/listing", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectionId, chainMap: editor.chainMap, form: editor.form }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error || "Could not save the listing form");
      setSaved(true);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Could not save the listing form");
    } finally {
      setBusy(false);
    }
  }

  const usedChains = editor?.chains.filter((chain) => chain.used) ?? [];

  return (
    <section id="listing-bundle" className="grid gap-4 rounded-xl border bg-card p-4" data-testid="listing-bundle">
      <div>
        <h2 className="font-heading text-xl font-medium">Listing batch folder</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Download sends a ZIP that listing-cli reads as a batch folder: tokens.csv (one row per token and network),
          settings.yaml, and logos/. ucid is the CoinMarketCap ID. Decimals come from the verified chain reading, not from this form.
          Admin network symbols start empty. An unmapped chain, a missing value, or a generated Persian name nobody has
          confirmed blocks the download. The chain map is shared by every selection.
        </p>
      </div>
      {error ? <p className="text-sm text-destructive" data-testid="listing-bundle-error">{error}</p> : null}
      {!editor && !error ? <p className="text-sm text-muted-foreground">Loading the listing form…</p> : null}
      {editor ? (
        <div className="grid gap-4">
          <div className="grid gap-2">
            <h3 className="text-sm font-medium">Chain map</h3>
            {usedChains.length === 0 ? <p className="text-sm text-muted-foreground">This selection has no chains yet.</p> : null}
            {usedChains.map((chain) => {
              const entry = editor.chainMap[chain.id] ?? { adminSymbol: "", alphaNetwork: "" };
              return (
                <div key={chain.id} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
                  <p className="text-sm">
                    {chain.name} <span className="text-muted-foreground">({chain.id})</span>
                  </p>
                  <Input
                    aria-label={`Admin network symbol for ${chain.id}`}
                    placeholder="Admin network symbol"
                    value={entry.adminSymbol}
                    onChange={(event) => patchChain(chain.id, { adminSymbol: event.target.value })}
                  />
                  <Input
                    aria-label={`Alpha network text for ${chain.id}`}
                    placeholder="Alpha autocomplete text (optional)"
                    value={entry.alphaNetwork}
                    onChange={(event) => patchChain(chain.id, { alphaNetwork: event.target.value })}
                  />
                </div>
              );
            })}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Display precision" value={editor.form.displayPrecision} onChange={(value) => patchForm({ displayPrecision: value })} />
            <Field label="Scale" value={editor.form.scale} onChange={(value) => patchForm({ scale: value })} />
            <Field label="Withdraw fee" value={editor.form.withdrawFee} onChange={(value) => patchForm({ withdrawFee: value })} />
            <Field label="Withdraw min" value={editor.form.withdrawMin} onChange={(value) => patchForm({ withdrawMin: value })} />
            <Field label="Withdraw max" value={editor.form.withdrawMax} onChange={(value) => patchForm({ withdrawMax: value })} />
            <Field label="Quote currency" value={editor.form.quoteCurrency} onChange={(value) => patchForm({ quoteCurrency: value })} />
            <Field label="Status" value={editor.form.status} onChange={(value) => patchForm({ status: value })} />
            <Field label="Side" value={editor.form.side} onChange={(value) => patchForm({ side: value })} />
            <Field label="Slippage %" value={editor.form.defaultSlippagePct} onChange={(value) => patchForm({ defaultSlippagePct: value })} />
            <Field label="Quote contract" value={editor.form.quoteContractAddress} onChange={(value) => patchForm({ quoteContractAddress: value })} />
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            <Check label="Deposits enabled" checked={editor.form.depositEnabled} onChange={(depositEnabled) => patchForm({ depositEnabled })} />
            <Check label="Withdrawals enabled" checked={editor.form.withdrawEnabled} onChange={(withdrawEnabled) => patchForm({ withdrawEnabled })} />
            <Check
              label="High-volume withdraw"
              checked={editor.form.highVolumeWithdrawEnabled}
              onChange={(highVolumeWithdrawEnabled) => patchForm({ highVolumeWithdrawEnabled })}
            />
            <Check
              label="Withdraw gateway"
              checked={editor.form.withdrawGatewayEnabled}
              onChange={(withdrawGatewayEnabled) => patchForm({ withdrawGatewayEnabled })}
            />
            <Check label="Prelaunch" checked={editor.form.isPrelaunch} onChange={(isPrelaunch) => patchForm({ isPrelaunch })} />
          </div>
          <div className="grid gap-3">
            {editor.tokens.map((token) => {
              const row = editor.form.tokens[token.canonical];
              if (!row) return null;
              return (
                <div key={token.canonical} className="grid gap-2 rounded-lg border p-3">
                  <p className="text-sm font-medium">
                    {token.canonical} <span className="font-normal text-muted-foreground">{token.exchangeName}</span>
                    <span className="font-normal text-muted-foreground">{token.hasPng ? "" : " · no PNG stored"}</span>
                  </p>
                  {token.faSource === "generated" && token.faName ? (
                    <label className="flex items-center gap-2 text-sm" data-testid="fa-name-confirm">
                      <input
                        type="checkbox"
                        checked={row.faNameConfirmed === token.faName}
                        onChange={(event) => patchToken(token.canonical, { faNameConfirmed: event.target.checked ? token.faName : "" })}
                      />
                      Confirm generated Persian name: <span dir="rtl">{token.faName}</span>
                    </label>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    Decimals source: verified chain reading.
                    {token.chains.map((chain) => ` ${chain.name} ${chain.decimals === null ? "unverified" : chain.decimals}`).join(";") || " no contracts"}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <Field label="ucid" value={row.ucid} onChange={(ucid) => patchToken(token.canonical, { ucid })} />
                    <Field label="Binance symbol" value={row.binanceSymbol} onChange={(binanceSymbol) => patchToken(token.canonical, { binanceSymbol })} />
                    <label className="grid gap-1 text-xs text-muted-foreground">
                      Default network
                      <select
                        className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground"
                        value={row.defaultChainId}
                        onChange={(event) => patchToken(token.canonical, { defaultChainId: event.target.value })}
                      >
                        {token.chains.map((chain) => (
                          <option key={chain.id} value={chain.id}>
                            {chain.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Field label="Alias" value={row.alias} onChange={(alias) => patchToken(token.canonical, { alias })} />
                    <Field label="Fee override" value={row.withdrawFee} onChange={(withdrawFee) => patchToken(token.canonical, { withdrawFee })} />
                    <Field label="Min override" value={row.withdrawMin} onChange={(withdrawMin) => patchToken(token.canonical, { withdrawMin })} />
                    <Field label="Max override" value={row.withdrawMax} onChange={(withdrawMax) => patchToken(token.canonical, { withdrawMax })} />
                    <label className="grid gap-1 text-xs text-muted-foreground">
                      SVG upload {token.hasStoredSvg ? "(a stored SVG is used when this is empty)" : "(optional)"}
                      <input
                        type="file"
                        accept=".svg,image/svg+xml"
                        className="text-sm text-foreground"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (!file) {
                            patchToken(token.canonical, { svgText: "" });
                            return;
                          }
                          void file.text().then((svgText) => patchToken(token.canonical, { svgText }));
                        }}
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save listing form"}
            </Button>
            {saved ? <p className="text-sm text-muted-foreground">Saved. Download uses this copy.</p> : null}
          </div>
        </div>
      ) : null}
      {reasons.length ? (
        <ul className="grid gap-1 text-sm text-destructive" data-testid="listing-bundle-reasons">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="grid gap-1 text-xs text-muted-foreground">
      {label}
      <Input aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}
