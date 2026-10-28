import assert from "node:assert/strict";
import test from "node:test";

import { competitorLag, listingScore, momentumRatio, scoreForRow } from "./listing-score";
import type { TokenRow } from "./types";

function row(partial: Partial<TokenRow> & Pick<TokenRow, "token" | "cells">): TokenRow {
  return {
    bases: [partial.token],
    newest: null,
    totalVolumeUsd: 1_000_000,
    volumeKnown: true,
    ...partial,
  };
}

test("the score is a capped estimate and a missing input adds nothing", () => {
  const quiet = listingScore({
    volumeUsd: null,
    venues: { tier1: 0, tier2: 0, iranian: 0 },
    momentum: null,
    delisting: false,
    singleVenue: false,
    thinDex: false,
    openReview: false,
  });
  assert.equal(quiet.total, 0);
  assert.equal(quiet.parts.find((part) => part.key === "volume")?.note, "No 24h volume");
  assert.equal(quiet.parts.find((part) => part.key === "momentum")?.note, "No prior week in listing_daily");

  const full = listingScore({
    volumeUsd: 1_000_000_000,
    venues: { tier1: 3, tier2: 4, iranian: 4 },
    momentum: 1,
    delisting: false,
    singleVenue: false,
    thinDex: false,
    openReview: false,
  });
  assert.equal(full.total, 100);

  const risky = listingScore({
    volumeUsd: 0,
    venues: { tier1: 0, tier2: 0, iranian: 1 },
    momentum: null,
    delisting: true,
    singleVenue: true,
    thinDex: true,
    openReview: true,
  });
  assert.equal(risky.total, 0);
  assert.ok(risky.parts.some((part) => part.points < 0));
});

test("momentum needs a prior week and does not treat a gap as zero", () => {
  assert.equal(momentumRatio([10, 10, 10, 10, 10, 10, 10]), null);
  assert.equal(momentumRatio([null, null, null, null, null, null, null, 5, 5, 5, 5, 5, 5, 5]), null);
  const ratio = momentumRatio([10, 10, 10, 10, 10, 10, 10, 20, 20, 20, 20, 20, 20, 20]);
  assert.equal(ratio, 1);
});

test("competitor lag uses listing dates and stays blank without Nobitex", () => {
  const ahead = row({
    token: "PEPE",
    cells: {
      "Wallex|spot": { volumeUsd: 1, listingDate: "2024-05-16", symbols: ["PEPEUSDT"], bases: ["PEPE"] },
      "Nobitex|spot": { volumeUsd: 1, listingDate: "2024-05-28", symbols: ["pepe-usdt"], bases: ["PEPE"] },
      "Tabdeal|spot": { volumeUsd: 1, listingDate: "2024-05-20", symbols: ["PEPE_USDT"], bases: ["PEPE"] },
    },
  });
  assert.deepEqual(competitorLag(ahead), { exchange: "Wallex", days: 12 });
  assert.equal(competitorLag(row({ token: "SOLO", cells: { "Wallex|spot": ahead.cells["Wallex|spot"]! } })), null);
});

test("a row score reads only stored flags", () => {
  const scored = scoreForRow(
    row({
      token: "OLD",
      totalVolumeUsd: 0,
      volumeKnown: false,
      delistingAnnounced: true,
      dexLiquidityUsd: 1_000,
      openReview: false,
      cells: { "LBank|spot": { volumeUsd: null, listingDate: "2024-01-01", symbols: ["OLDUSDT"], bases: ["OLD"] } },
    }),
    null,
  );
  assert.equal(scored.parts.find((part) => part.key === "volume")?.points, 0);
  assert.ok(scored.parts.some((part) => part.key === "delisting"));
  assert.ok(scored.parts.some((part) => part.key === "thin"));
  assert.ok(scored.parts.some((part) => part.key === "single"));
  assert.equal(scored.parts.some((part) => part.key === "review"), false);
});
