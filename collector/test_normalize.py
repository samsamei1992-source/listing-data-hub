import unittest

from aliases import canonical_base
from pricing import PriceBook


class AliasTests(unittest.TestCase):
    def test_multiplier_prefixes(self):
        self.assertEqual(canonical_base("1000PEPE"), "PEPE")
        self.assertEqual(canonical_base("1000shib"), "SHIB")
        self.assertEqual(canonical_base("1K_SHIB"), "SHIB")
        self.assertEqual(canonical_base("1M_PEPE"), "PEPE")
        self.assertEqual(canonical_base("100K_FLOKI"), "FLOKI")
        self.assertEqual(canonical_base("1B_BABYDOGE"), "BABYDOGE")
        self.assertEqual(canonical_base("1MBABYDOGE"), "BABYDOGE")
        self.assertEqual(canonical_base("1000000MOG"), "MOG")
        self.assertEqual(canonical_base("1000SATS"), "SATS")

    def test_plain_tickers_stay(self):
        self.assertEqual(canonical_base("1INCH"), "1INCH")
        self.assertEqual(canonical_base("0G"), "0G")
        self.assertEqual(canonical_base("btc"), "BTC")
        self.assertEqual(canonical_base("PEPE"), "PEPE")
        self.assertEqual(canonical_base(""), "")


class PriceTests(unittest.TestCase):
    def test_stables_and_fiat(self):
        book = PriceBook()
        book.set_rial_rate(2_673_000, "test")
        book.set_toman_rate(267_300, "test")
        self.assertAlmostEqual(book.to_usd("USDT", 1250), 1250)
        self.assertAlmostEqual(book.to_usd("RLS", 2_673_000), 1)
        self.assertAlmostEqual(book.to_usd("IRT", 267_300), 1)
        self.assertAlmostEqual(book.to_usd("TMN", 267_300), 1)
        self.assertIsNone(book.to_usd("USDT", None))
        self.assertIsNone(book.to_usd("ZZZ", 10))

    def test_usdt_pairs(self):
        book = PriceBook()
        book.absorb_usdt_pair("BTCUSDT", 80_000)
        book.absorb_usdt_pair("USDTTRY", 40)
        self.assertAlmostEqual(book.to_usd("BTC", 2), 160_000)
        self.assertAlmostEqual(book.to_usd("TRY", 40), 1)


if __name__ == "__main__":
    unittest.main()
