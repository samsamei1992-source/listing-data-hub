import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { makePng } from "../../listing-cli/scripts/pnggen";
import { assessBatchReadiness, inputsForExport, REASON } from "./batch-readiness";
import { buildBatchFolder, type BundleTokenInput } from "./bundle";

function token(overrides: Partial<BundleTokenInput> & Pick<BundleTokenInput, "canonical">): BundleTokenInput {
  return {
    exchangeName: overrides.canonical,
    faName: "فا",
    faSymbol: "ف",
    ucid: 1,
    png: makePng(256, 256),
    svg: null,
    contracts: [],
    ...overrides,
  };
}

function row(
  chainId: string,
  address: string,
  opts?: { decimals?: number | null; liquidityUsd?: number | null; ambiguous?: boolean },
) {
  return {
    chainId,
    chainName: chainId,
    kind: "token" as const,
    contractAddress: address,
    ambiguous: opts?.ambiguous ?? false,
    decimals: opts?.decimals ?? 18,
    liquidityUsd: opts && "liquidityUsd" in opts ? opts.liquidityUsd ?? null : 1000,
  };
}

describe("best network batch readiness", () => {
  it("exports only the most liquid candidate network", () => {
    const input = token({
      canonical: "AAA",
      contracts: [
        row("ethereum", "0x1", { liquidityUsd: 100 }),
        row("bsc", "0x2", { liquidityUsd: 9000 }),
        row("solana", "So111", { liquidityUsd: 500 }),
      ],
    });
    const readiness = assessBatchReadiness([input]);
    assert.equal(readiness.readyCount, 1);
    assert.equal(readiness.tokens[0]?.picked?.chainId, "bsc");
    const exportInputs = inputsForExport([input], readiness);
    const built = buildBatchFolder({ tokens: exportInputs });
    assert.ok("folder" in built);
    const csv = new TextDecoder().decode(built.folder.files["tokens.csv"]!);
    const lines = csv.trim().split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[1]!, /^AAA,AAA,bsc,0x2,/);
  });

  it("skips an invalid most-liquid network and picks the next valid one", () => {
    const input = token({
      canonical: "BBB",
      contracts: [
        row("ethereum", "0x1", { liquidityUsd: 50_000 }),
        row("ethereum", "0x2", { liquidityUsd: 40_000 }),
        row("bsc", "0x3", { liquidityUsd: 1000 }),
      ],
    });
    const readiness = assessBatchReadiness([input]);
    assert.equal(readiness.readyCount, 1);
    assert.equal(readiness.tokens[0]?.picked?.chainId, "bsc");
  });

  it("is not ready when candidates exist but none have liquidity readings", () => {
    const input = token({
      canonical: "CCC",
      contracts: [row("ethereum", "0x1", { liquidityUsd: null })],
    });
    const readiness = assessBatchReadiness([input]);
    assert.equal(readiness.readyCount, 0);
    assert.ok(readiness.notReady[0]?.rows.some((r) => r.reasons.includes(REASON.noLiquidityData)));
  });

  it("ignores native rows", () => {
    const input = token({
      canonical: "NAT",
      contracts: [
        {
          chainId: "ethereum",
          chainName: "Ethereum",
          kind: "native",
          contractAddress: "",
          ambiguous: false,
          decimals: 18,
          liquidityUsd: null,
        },
        row("bsc", "0x9", { liquidityUsd: 2500 }),
      ],
    });
    const readiness = assessBatchReadiness([input]);
    assert.equal(readiness.readyCount, 1);
    assert.equal(readiness.tokens[0]?.picked?.chainId, "bsc");
  });

  it("reports a liquidity tie", () => {
    const input = token({
      canonical: "TIE",
      contracts: [
        row("ethereum", "0x1", { liquidityUsd: 5000 }),
        row("bsc", "0x2", { liquidityUsd: 5000 }),
      ],
    });
    const readiness = assessBatchReadiness([input]);
    assert.equal(readiness.readyCount, 0);
    assert.ok(readiness.notReady[0]?.rows.some((r) => r.reasons.includes(REASON.liquidityTie)));
  });
});
