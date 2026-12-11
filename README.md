# RealValue — paper money vs real money

Your wallet app says you have $10,000. **RealValue tells you what selling
everything today would actually put in your hand.**

<!-- LIVE_LINKS -->

Paste a Solana wallet address (no connect, no sign-in, read-only) — or click
one of three public example wallets, analyzed live. RealValue reads the
wallet's actual balances from Solana, prices every token and finds its pools
with the CoinGecko onchain API, then does the thing wallet apps and
aggregators don't: **it opens each pool's vault on-chain and counts the money
actually sitting on the other side.** A coin is only worth what someone can
pay you for it, and in a small pool that money runs out fast.

![Landing](docs/screenshot-1-landing.png)
![The real number](docs/screenshot-2-real-number.png)

## Why this exists (a live example, 11 Dec 2026)

One of the example wallets holds a token the screen values at **$11,099**. Its
only listed pool **reports $5,826,404 in reserves**. We opened the vault: it
holds **$0.62 of USDC** (0.617536 USDC, verified by raw Solana RPC at
06:40 UTC, 11 Dec 2026, against CoinGecko's `reserve_in_usd` of
5826403.8271 for the same pool). Single-sided and stale pools make aggregator
liquidity a claim, not a fact — and every wallet balance built on that claim
is partly fiction. RealValue is the consumer answer to that: one plain
sentence first ("The screen says $17,954. Selling everything today gets you
about $6,839 — 38 cents of real money for every paper dollar"), the evidence
underneath.

![A pool that lies](docs/screenshot-3-pool-that-lies.png)
![Token by token](docs/screenshot-4-token-by-token.png)

## What you get

- **The answer in plain language** — paper value struck through, real value
  next to it, cents of real money per paper dollar, and a money bar split
  into cash / actually sellable / evaporates in the pool / no real exit.
  Three piles, never blended: folding dead tokens into one percentage would
  hide both facts.
- **“What if I only sell some of it?”** — a slider that re-runs the published
  formula live. Price impact is convex: the first slice sells near the screen
  price, the last slice sells into an empty pool. Per token you also get
  25/50/100% proceeds and the "gentle exit" — roughly how much you can sell
  before the price you get slips 10% under the screen price.
- **Token by token, with receipts** — balance, CoinGecko price, paper vs real,
  haircut, the verified pool (DEX, pair, the *actual* quote token — not
  assumed SOL; memecoins paired against WBTC or another memecoin are handled
  and flagged), verified pool money with the vault amount, your position as a
  percentage of that money ("at 100%, you are the exit liquidity"), confidence
  label, 24h pool volume, Solscan links, and an expandable table of every pool
  we checked: reported reserves vs money actually in the vault.
- **Honest buckets** — unpriced accounts (NFTs/spam/dead mints), dust under
  10 cents, anything beyond the 40 largest holdings, and upstream failures are
  counted and named, never silently dropped or valued.
- **Take it away** — `?wallet=` share links, CSV and JSON export of the full
  analysis, UTC timestamp and Solana slot on every answer.
- **Honest states** — a real elapsed-time clock (no fake progress bar), a
  proper empty-wallet answer, clear 400/429/502/503 errors, and a labelled
  fictional demo when no API key is configured.

## How the real number is worked out

If a pool holds **Q** dollars on the money side (verified in its vault) and
your position is worth **V** at CoinGecko's spot price, selling it returns
about **Q × V ÷ (Q + V)**.

- That is **exact, before fees, for constant-product AMMs** (PumpSwap, Raydium
  CPMM/AMM, Meteora DAMM…) when Q is the real quote reserve — the unit tests
  check it against reserve-level x·y=k arithmetic. Confidence: **high**.
- For **concentrated liquidity** (Orca Whirlpool, Raydium CLMM, Meteora DLMM)
  it is a labelled approximation: those pools usually pay a small sale slightly
  better and a huge sale abruptly worse once the active range is used up.
  Confidence: **medium**. **Bonding curves** (pump.fun) use virtual reserves,
  so the model is conservative there. Unknown DEXes get **low**, not the
  flattering label.
- In every case Q is a hard ceiling: no sale into that pool can take out more
  money than the pool holds.
- **Pool selection is by verified money, not reported reserves.** Candidates
  are screened first (a pool quoting the token >50% away from CoinGecko's price
  is dropped and counted), the top three are vault-verified, and the winner is
  whichever verified pool hands back the most dollars *for a position this
  size*. A pool reporting millions with $200 in the vault loses to an honest
  $20k pool — there is a unit test named exactly that.
- **Vault hunting is DEX-agnostic.** PumpSwap/Orca/CLMM/DLMM/bonding-curve
  vaults sit under the pool account. Raydium AMM v4 and Meteora DAMM v2 keep
  vaults under a shared program authority — live testing caught a DAMM v2 pool
  with $113k of USDC that a naive owner query calls empty, and "nothing found"
  must never be reported as "no money". So when the owner query finds nothing,
  RealValue scans the pool's own account data for candidate pubkeys and asks
  Solana which of them are token accounts holding the pair's mints. No layout
  tables to rot; the balance still comes from the vault itself.
- **SOL, USDC and USDT count as cash.** Their markets are so deep that a haircut
  would be false precision for a normal wallet (the UI says it stops being true
  at whale size). A token with no verified pool holding at least **$100** on the
  money side is **"no real exit today"** — carried separately, never blended
  into the headline and never called worthless forever.

### What the number is not

Before pool/priority fees and MEV. One pool per token, sold in one go — a router
splitting across pools or selling slowly while buyers arrive can do better;
selling into a panic does worse. Concentrated liquidity is approximated (above).
Proceeds in a non-cash quote token still need a second hop home, and the row says
so. Prices and vaults move every slot: every answer is a timestamped snapshot.
The full list is in the app itself, under "What this number is not" — consumers
shouldn't need the README to learn the limits.

## How CoinGecko API is used

Server-side only (`COINGECKO_API_KEY` never reaches the browser or the repo;
there is deliberately **no raw proxy** — the browser only talks to
`/api/value`, so there is no allowlist to get wrong). Analyst-plan onchain
endpoints, cached 45s:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/tokens/multi/{addresses}` | Price, symbol, name, image for every holding (30 mints per call) |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Which pools a token trades in: DEX, pair (both mints), reported reserves, per-side prices, 24h volume |

We probed for a wallet-holdings endpoint on this plan (`/wallets/{a}/holdings`,
`/tokens`, bare wallet — all 404) and CoinGecko's pool reserve is a single USD
total, not per-side balances, which is precisely why balances and vaults come
from Solana and prices/pool discovery from CoinGecko. Example wallets were
found through CoinGecko pool trades and checked live before being listed.

> Data by [CoinGecko](https://www.coingecko.com). Exit values are RealValue's
> own calculation from CoinGecko and Solana data, not a CoinGecko field.

## How Solana is used

Plain JSON-RPC against mainnet (public endpoint by default, `SOLANA_RPC_URL` to
override — recommended for a public deployment): `getBalance` and
`getTokenAccountsByOwner` for both token programs (Token-2022 included, where
most memecoins live; wrapped SOL folded into native), vault balances per pool,
and `getAccountInfo` + `getMultipleAccounts` for the vault hunt. At most five
RPC calls in flight, patient 429 backoff, and deliberately no JSON-RPC batches
(the public endpoint 429s batches of indexed calls it happily serves
individually — verified live). Read-only throughout: RealValue never asks
anyone to connect, sign, or approve anything.

## Live testing (11 Dec 2026, UTC)

| Wallet | Character | Paper | Real | Cents/$ | Time |
|---|---|---:|---:|---:|---:|
| `CuHt…Skpj` | Memecoin-heavy (ETCHY + OPCAT/WBTC) | $45,912 | $38,588 | 84 | ~5s |
| `FHpc…7wCT` | The $5.8M pool with $0.62 in it | $17,927 | $6,812 | 38 | ~22s |
| `EYnz…FGNL` | Mostly USDC cash | $40,798 | $40,798 | 100 | ~18s |
| `F7p3…gNe` | Empty | $0 | $0 | — | clean empty state |

Cross-verified independently of the app code: OPCAT balance
(10,092,238.153221) matched raw RPC exactly; its PumpSwap pool is quoted in
**WBTC, not SOL** (vault ≈1.28 WBTC at check time, moving as it trades), and
hand arithmetic on Q×V÷(Q+V) reproduced the app's proceeds. Also exercised live
before shipping: a $32.6M whale wallet (WETH position at a 45% haircut — deep
tokens stop being deep at that size), an 11,319-token-account wallet, invalid
addresses (400), unknown routes (404). Very large wallets take a minute or two
on the public RPC; the clock on screen is real and a dedicated RPC removes most
of the wait.

## Setup

Requirements: Node.js ≥ 20 (developed on Node 24). **Zero npm dependencies.**

```bash
git clone https://github.com/testarossawhite/realvalue.git
cd realvalue
cp .env.example .env   # then put your CoinGecko API key in .env
npm start              # http://localhost:3000
npm test               # 22 unit tests: AMM math, dust/spoofed pools, quotes, dead tokens
```

| Variable | Required | Purpose |
|---|---|---|
| `COINGECKO_API_KEY` | For live mode | CoinGecko Pro/Analyst key, server-side only |
| `SOLANA_RPC_URL` | No | Your own Solana RPC (defaults to public mainnet; recommended for public deploys) |
| `PORT` | No (3000) | HTTP port |

Without a key the server runs in demo-only mode with the labelled fictional
demo; live analysis returns a clear 503. Deploy: `vercel.json` + `api/[...path].js`
run the identical `api-core.mjs` as `server.mjs` (300s function, because a
memecoin-stuffed wallet is dozens of upstream calls); set `COINGECKO_API_KEY`
(and ideally `SOLANA_RPC_URL`) in the project's environment variables.

## Hackathon note

Built during the **CoinGecko × Superteam Long Tail hackathon** (build window
from 1 Dec 2026), **Consumer Apps** track. Original code, not a Builder Kit
reskin. Our team also entered a different project in a different track, per the
rules ("a team may enter several tracks with different projects"); RealValue
shares no product, design, or analysis code with it — this one answers a
consumer question about the exit door today, in plain language, with pool money
verified on-chain. Not financial advice: it is arithmetic about pools, and
pools move.

MIT licensed.
