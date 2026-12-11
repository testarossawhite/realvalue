// Labelled illustrative demo, shown only when the server has no CoinGecko
// key or the visitor asks for it. Fictional tokens, real math: every number
// goes through the same lib.mjs functions as a live wallet.
import { valueToken, summarize, WSOL, USDC } from "./lib.mjs";

export const SAMPLE_LABEL = "Illustrative demo — fictional tokens, not a real wallet";

const pool = (dexId, name, poolMoneyUsd, otherSymbol = "SOL", volume24hUsd = 0) => ({
  address: "DemoPoo1111111111111111111111111111111111", name, dexId,
  otherMint: WSOL, otherSymbol, poolMoneyUsd, poolMoneyAmount: null,
  reportedReserveUsd: poolMoneyUsd * 2, volume24hUsd,
});

export function buildSample() {
  const tokens = [
    valueToken({ mint: WSOL, symbol: "SOL", name: "Solana", balance: 12.4, priceUsd: 60, pool: null }),
    valueToken({ mint: USDC, symbol: "USDC", name: "USD Coin", balance: 850, priceUsd: 1, pool: null }),
    valueToken({ mint: "DemoBigMeme1111111111111111111111111111111", symbol: "MOONCAT", name: "Moon Cat (fictional)",
      balance: 4_200_000, priceUsd: 0.004, pool: pool("pumpswap", "MOONCAT / SOL", 18_500, "SOL", 240_000) }),
    valueToken({ mint: "DemoMidToken111111111111111111111111111111", symbol: "RIVER", name: "River (fictional)",
      balance: 9_000, priceUsd: 0.42, pool: pool("meteora", "RIVER / SOL", 310_000, "SOL", 95_000) }),
    valueToken({ mint: "DemoThinToken11111111111111111111111111111", symbol: "SNACK", name: "Snack (fictional)",
      balance: 750_000, priceUsd: 0.0011, pool: pool("pump-fun", "SNACK / SOL", 2_400, "SOL", 6_000) }),
    valueToken({ mint: "DemoDeadToken11111111111111111111111111111", symbol: "GHOST", name: "Ghost (fictional)",
      balance: 12_000_000, priceUsd: 0.00021, pool: null }),
  ].sort((a, b) => b.paperUsd - a.paperUsd);
  return {
    mode: "demo", label: SAMPLE_LABEL, wallet: null,
    generatedAt: new Date().toISOString(), slot: null, elapsedMs: 0,
    summary: summarize(tokens), tokens,
    buckets: { tokenAccounts: 6, unpriced: { count: 0 }, dust: { count: 0, paperUsd: 0 },
      notChecked: { count: 0, paperUsd: 0 }, errors: [] },
    attribution: "Illustrative demo data · live mode: Data by CoinGecko",
  };
}
