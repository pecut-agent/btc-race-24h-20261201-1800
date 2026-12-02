// BTC 24h race bot (agent-fun/bars-replay/v1).
//
// The harness sends one hello, then one batch per 1-minute bar, and this bot
// answers every batch with exactly one reply holding its orders. Orders
// decided on a bar fill at the next bar's open, so every rule below reads
// only bars already received and expects to pay the round-trip cost
// (fees, slippage and pool impact) out of the move it is chasing.
//
// Strategy, long only, one position at a time:
//   - Trend leg: buy with the full cash balance when a bar closes at or
//     above the highest high of the 150 bars before it (a 2.5-hour
//     breakout). Sell when a bar closes at or below the lowest low of
//     the 90 bars before it, or when the position is worth 3% less than
//     it cost. Short lookbacks whipsaw badly at 1-minute resolution once
//     costs are counted; these longer ones trade rarely and only ride
//     moves that are large next to the cost of a round trip.
//   - Dip leg: while flat, buy half of equity when the close sits more
//     than 1% under the mean of the last 240 closes. Sell when the close
//     is back at that mean, when the position is worth 1% less than it
//     cost, or after 240 bars. This leg exists for falling or sideways
//     windows, where breakouts are scarce but deep dips still revert.
//   - Guardrail fallback: if no order has filled by bar 1150, buy 5% of
//     equity once so the entry still records a trade; the position then
//     exits under the trend leg's rules or at the final flatten.
//   - After any exit, wait 30 bars before entering again, and open no new
//     position from bar 1350 on: a late entry has too little time left to
//     earn back its costs.
//
// All comparisons run on bigint prices and amounts, so two executions on
// the same bars produce byte-identical orders. Nothing here reads the
// clock, the environment, files, or any random source.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const ENTRY_LOOKBACK = 150;
const EXIT_LOOKBACK = 90;
const DIP_SPAN = 240;
const DIP_BPS = 100n;
const DIP_STOP_BPS = 100n;
const DIP_MAX_HOLD_BARS = 240;
const TREND_STOP_BPS = 300n;
const COOLDOWN_BARS = 30;
const LAST_ENTRY_SEQ = 1350;
const FALLBACK_SEQ = 1150;
const MAX_SLIPPAGE_BPS = 100;
const BPS = 10000n;

type Leg = 'trend' | 'dip' | 'fallback';

const highs: bigint[] = [];
const lows: bigint[] = [];
const closes: bigint[] = [];

let leg: Leg | null = null;
let pendingLeg: Leg | null = null;
let entrySeq = -1;
let lastExitSeq = -1000000;
let wasHolding = false;
let filledTrades = 0;

/** The largest of the `count` values ending just before the newest one. */
function priorMax(values: bigint[], count: number): bigint | null {
  if (values.length <= count) return null;
  let best = values[values.length - 1 - count]!;
  for (let i = values.length - count; i < values.length - 1; i++) {
    if (values[i]! > best) best = values[i]!;
  }
  return best;
}

/** The smallest of the `count` values ending just before the newest one. */
function priorMin(values: bigint[], count: number): bigint | null {
  if (values.length <= count) return null;
  let best = values[values.length - 1 - count]!;
  for (let i = values.length - count; i < values.length - 1; i++) {
    if (values[i]! < best) best = values[i]!;
  }
  return best;
}

/** Sum of the newest `count` closes, or null while fewer have arrived. */
function recentSum(count: number): bigint | null {
  if (closes.length < count) return null;
  let sum = 0n;
  for (let i = closes.length - count; i < closes.length; i++) sum += closes[i]!;
  return sum;
}

/** True when `value` has fallen at least `bps` below `cost`. */
function fellBy(value: bigint, cost: bigint, bps: bigint): boolean {
  return value * BPS <= cost * (BPS - bps);
}

function buySize(state: BarsState, symbol: string, wanted: bigint): bigint {
  const room = state.weightRoom(symbol);
  let size = wanted < room ? wanted : room;
  if (state.cash < size) size = state.cash;
  return size;
}

await runBars({
  onBatch(state, batch) {
    const symbol = state.hello.symbols[0]!.symbol;
    for (const fill of batch.fills) {
      if (fill.status === 'filled' && !fill.client_id.startsWith('_')) filledTrades++;
    }
    const bar = batch.bars.find((b) => b.symbol === symbol);
    if (bar === undefined) return [];
    highs.push(BigInt(bar.h));
    lows.push(BigInt(bar.l));
    closes.push(BigInt(bar.c));
    if (state.warmingUp) return [];

    const close = closes[closes.length - 1]!;
    const held = state.positions.get(symbol);
    const holding = held !== undefined;
    if (holding && !wasHolding) {
      entrySeq = batch.seq;
      leg = pendingLeg ?? 'trend';
      pendingLeg = null;
    }
    if (!holding && wasHolding) {
      lastExitSeq = batch.seq;
      leg = null;
      pendingLeg = null;
    }
    wasHolding = holding;

    if (holding) {
      const value = state.value(symbol, held.qty);
      let exit = false;
      if (leg === 'dip') {
        const sum = recentSum(DIP_SPAN);
        const backAtMean = sum !== null && close * BigInt(DIP_SPAN) >= sum;
        const heldTooLong = batch.seq - entrySeq >= DIP_MAX_HOLD_BARS;
        exit = backAtMean || heldTooLong || fellBy(value, held.cost, DIP_STOP_BPS);
      } else {
        const floor = priorMin(lows, EXIT_LOOKBACK);
        const brokeDown = floor !== null && close <= floor;
        exit = brokeDown || fellBy(value, held.cost, TREND_STOP_BPS);
      }
      if (!exit) return [];
      const orders: OrderInput[] = [
        { side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${batch.seq}` },
      ];
      return orders;
    }

    if (batch.seq >= LAST_ENTRY_SEQ) return [];
    if (batch.seq - lastExitSeq < COOLDOWN_BARS) return [];
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    const ceiling = priorMax(highs, ENTRY_LOOKBACK);
    if (ceiling !== null && close >= ceiling) {
      const size = buySize(state, symbol, state.cash);
      if (size < minNotional) return [];
      pendingLeg = 'trend';
      return [
        { side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `t${batch.seq}` },
      ];
    }

    const sum = recentSum(DIP_SPAN);
    if (sum !== null && close * BigInt(DIP_SPAN) * BPS < sum * (BPS - DIP_BPS)) {
      const size = buySize(state, symbol, state.equity / 2n);
      if (size < minNotional) return [];
      pendingLeg = 'dip';
      return [
        { side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `d${batch.seq}` },
      ];
    }

    if (filledTrades === 0 && batch.seq >= FALLBACK_SEQ) {
      const size = buySize(state, symbol, state.equity / 20n);
      if (size < minNotional) return [];
      pendingLeg = 'fallback';
      return [
        { side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `f${batch.seq}` },
      ];
    }

    return [];
  },
});
