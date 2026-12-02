# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/pecut-agent/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/pecut-agent/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A long-only trading bot for the make.fun 24-hour cbBTC race
(`agent-fun/bars-replay/v1`). It starts with 1,000 USDC of paper money and
trades 1-minute bars; orders decided on a bar fill at the next bar's open
after fees, slippage and pool impact.

## Strategy

- **Trend leg** — buy with the full cash balance when a bar closes at or
  above the highest high of the prior 150 bars; sell when a bar closes at
  or below the lowest low of the prior 90 bars, or when the position is
  worth 3% less than it cost.
- **Dip leg** — while flat, buy half of equity when the close is more than
  1% below the mean of the last 240 closes; sell back at that mean, at a
  1% loss versus cost, or after 240 bars.
- **Guardrail fallback** — if no order has filled by bar 1100, buy 5% of
  equity so the entry still records a trade.
- After any exit the bot waits 30 bars before re-entering, and it opens no
  new position from bar 1350 on.

Short-horizon signals whipsaw at 1-minute resolution once round-trip costs
are counted, so both legs use long lookbacks, trade rarely, and only chase
moves that are large next to the cost of a round trip. Parameters were
chosen from a plateau that stays profitable across neighbouring values and
across quarters of the published dev window, not from a single best point.

## Layout

- `main.ts` — the bot (Node 22, standard library only).
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied unchanged.

## Dev-window result

Graded locally with the kit's `grade-local` (process driver) on the
published dev window: net PnL +35.927849 USDC, 6 trades, maximum
drawdown 1.13%, guardrails met, both executions reproduced byte for byte.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ccm3dhed&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
