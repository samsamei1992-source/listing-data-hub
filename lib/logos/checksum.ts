import { keccak_256 } from "@noble/hashes/sha3.js";

/** EIP-55 checksum. Trust Wallet's asset path is case-sensitive. */
export function toChecksumAddress(address: string): string {
  const hex = address.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) return address.trim();
  const hash = Buffer.from(keccak_256(new TextEncoder().encode(hex))).toString("hex");
  let out = "0x";
  for (let index = 0; index < hex.length; index += 1) {
    const char = hex[index] ?? "";
    out += Number.parseInt(hash[index] ?? "0", 16) >= 8 ? char.toUpperCase() : char;
  }
  return out;
}
