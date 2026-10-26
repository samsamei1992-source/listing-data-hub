import assert from "node:assert/strict";
import test from "node:test";

import { normalizeChain, normalizeContract } from "./chains";
import { buildContractRows, type Observation } from "./networks";
import { presentNetworks } from "../networks-view";

const known = new Set(["PEPE", "BTC", "DNA"]);

test("chain aliases collapse exchange labels", () => {
  assert.equal(normalizeChain("ERC20"), "Ethereum");
  assert.equal(normalizeChain("56"), "BSC");
  assert.equal(normalizeChain("BEP20"), "BSC");
  assert.equal(normalizeChain("CT_501"), "Solana");
  assert.equal(normalizeChain("BASEEVM"), "Base");
  assert.equal(normalizeChain("ARBEVM"), "Arbitrum");
  assert.equal(normalizeChain("TRC20"), "Tron");
  assert.equal(normalizeChain("4663"), "chain:4663");
  assert.equal(normalizeContract("0xAbC"), "0xabc");
  assert.equal(normalizeContract("0xAbC::Coin::USDC"), "0xabc::Coin::USDC");
});

test("exchange contracts attach by canonical and flag two addresses on one chain", () => {
  const observations: Observation[] = [
    { symbol: "1000PEPE", chain: "ERC20", contractAddress: "0xAAA", source: "bitget" },
    { symbol: "PEPE", chain: "1", contractAddress: "0xaaa", source: "binance-alpha" },
    { symbol: "PEPE", chain: "Ethereum", contractAddress: "0xBBB", source: "gate" },
    { symbol: "NOTRACKED", chain: "ETH", contractAddress: "0xCCC", source: "gate" },
  ];
  const rows = buildContractRows(observations, known);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.canonical === "PEPE" && row.chain === "Ethereum" && row.ambiguous));
  const addresses = new Set(rows.map((row) => row.contractAddress));
  assert.deepEqual(addresses, new Set(["0xaaa", "0xbbb"]));
});

test("native bitcoin is kept without a contract address", () => {
  const rows = buildContractRows(
    [{ symbol: "BTC", chain: "BTC", contractAddress: "", source: "gate" }],
    known,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.chain, "Bitcoin");
  assert.equal(rows[0]?.contractAddress, "");
  assert.equal(rows[0]?.ambiguous, false);
});

test("a coingecko extra address does not flag the exchange contract", () => {
  const observations: Observation[] = [
    { symbol: "PEPE", chain: "ERC20", contractAddress: "0x6982", source: "bitget" },
    { symbol: "PEPE", chain: "ethereum", contractAddress: "0x6982", source: "coingecko", coinId: "pepe" },
    { symbol: "PEPE", chain: "ethereum", contractAddress: "0xdead", source: "coingecko", coinId: "pepe-other" },
  ];
  const rows = buildContractRows(observations, known);
  const exchange = rows.find((row) => row.source === "bitget");
  const confirmed = rows.find((row) => row.source === "coingecko" && row.contractAddress === "0x6982");
  const extra = rows.find((row) => row.contractAddress === "0xdead");
  assert.equal(exchange?.ambiguous, false);
  assert.equal(confirmed?.ambiguous, false);
  assert.equal(extra?.ambiguous, true);
  const shown = presentNetworks(rows.map((row) => ({ ...row, contractAddress: row.contractAddress })));
  assert.equal(shown.find((row) => row.source === "bitget")?.ambiguous, false);
  assert.equal(shown.find((row) => row.contractAddress === "0xdead")?.ambiguous, true);
});

test("coingecko collision is ambiguous unless the contract matches an exchange", () => {
  const observations: Observation[] = [
    { symbol: "DNA", chain: "BSC", contractAddress: "0xabc", source: "binance-alpha" },
    { symbol: "DNA", chain: "binance-smart-chain", contractAddress: "0xABC", source: "coingecko", coinId: "dna-real" },
    { symbol: "DNA", chain: "ethereum", contractAddress: "0xdef", source: "coingecko", coinId: "dna-other" },
  ];
  const rows = buildContractRows(observations, known);
  const confirmed = rows.find((row) => row.source === "coingecko" && row.chain === "BSC");
  const collided = rows.find((row) => row.source === "coingecko" && row.chain === "Ethereum");
  assert.equal(confirmed?.ambiguous, false);
  assert.equal(confirmed?.contractAddress, "0xabc");
  assert.equal(collided?.ambiguous, true);
});
