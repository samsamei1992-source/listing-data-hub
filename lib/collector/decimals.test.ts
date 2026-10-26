import assert from "node:assert/strict";
import test from "node:test";

import { parseDecimalNumber, parseDecimalsWord } from "./decimals";

test("an eth_call word is a decimals integer only through 36", () => {
  assert.equal(parseDecimalsWord("0x0000000000000000000000000000000000000000000000000000000000000006"), 6);
  assert.equal(parseDecimalsWord("0x12"), 18);
  assert.equal(parseDecimalsWord("0x"), null);
  assert.equal(parseDecimalsWord("0x0000000000000000000000000000000000000000000000000000000000000100"), null);
});

test("exchange precision is accepted only as a small integer", () => {
  assert.equal(parseDecimalNumber("6"), 6);
  assert.equal(parseDecimalNumber(18), 18);
  assert.equal(parseDecimalNumber("6.5"), null);
  assert.equal(parseDecimalNumber(""), null);
});
