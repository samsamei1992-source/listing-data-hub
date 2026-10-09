"""Convert 24h quote volume into USD.

Stable quotes are treated as one dollar. IRT and TMN are toman; RLS and IRR
are rial (10 rial = 1 toman). The Nobitex USDT-RLS rate and the Wallex
USDT-TMN rate are the sources for those quotes. Every other quote uses the
last USDT price of that asset.
"""

from __future__ import annotations

STABLES = {
    "USDT",
    "USDC",
    "USD",
    "FDUSD",
    "BUSD",
    "TUSD",
    "DAI",
    "USDE",
    "USD1",
    "RLUSD",
    "USDS",
    "USDG",
    "HUSD",
    "CUSD",
    "VUSD",
    "USDP",
    "U",  # LBank USDT-margined perp quote
}

class PriceBook:
    def __init__(self) -> None:
        self.usd: dict[str, float] = {asset: 1.0 for asset in STABLES}
        self.rial_per_usdt: float | None = None
        self.toman_per_usdt: float | None = None
        self.notes: list[str] = []

    def set_usd(self, asset: str, price: float | None) -> None:
        if not asset or price is None or price <= 0:
            return
        self.usd[asset.upper()] = float(price)

    def set_rial_rate(self, rial_per_usdt: float | None, source: str) -> None:
        if not rial_per_usdt or rial_per_usdt <= 0:
            return
        self.rial_per_usdt = float(rial_per_usdt)
        self.set_usd("RLS", 1.0 / self.rial_per_usdt)
        self.set_usd("IRR", 1.0 / self.rial_per_usdt)
        self.notes.append(f"RLS via {source}: {self.rial_per_usdt:.0f} rial/USDT")
        if self.toman_per_usdt is None:
            self.set_toman_rate(self.rial_per_usdt / 10.0, f"{source} / 10")

    def set_toman_rate(self, toman_per_usdt: float | None, source: str) -> None:
        if not toman_per_usdt or toman_per_usdt <= 0:
            return
        self.toman_per_usdt = float(toman_per_usdt)
        toman_usd = 1.0 / self.toman_per_usdt
        self.set_usd("TMN", toman_usd)
        self.set_usd("IRT", toman_usd)
        self.notes.append(f"IRT/TMN via {source}: {self.toman_per_usdt:.0f} toman/USDT")

    def absorb_usdt_pair(self, symbol: str, price: float | None) -> None:
        """Ingest a BASEUSDT last price, or a USDTFIAT price."""
        if not symbol or price is None or price <= 0:
            return
        symbol = symbol.upper()
        if symbol.endswith("USDT") and symbol != "USDT":
            self.set_usd(symbol[:-4], price)
            return
        # USDTJPY-style books: how many units of the quote buy one USDT.
        # Skip quotes already priced by a direct XXXUSDT pair.
        if symbol.startswith("USDT") and len(symbol) > 4 and symbol[4:] not in self.usd:
            self.set_usd(symbol[4:], 1.0 / price)

    def to_usd(self, quote: str | None, volume_quote: float | None) -> float | None:
        if volume_quote is None:
            return None
        asset = (quote or "").upper()
        price = self.usd.get(asset)
        if price is None:
            return None
        return float(volume_quote) * price
