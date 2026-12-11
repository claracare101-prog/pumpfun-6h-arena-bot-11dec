// Selective pump.fun launch sniper for the pumpfun-replay harness (agent-fun/replay/v2).
//
// Idea: most launches are instant dumps or bundled rugs, so only buy a launch in its
// first 3 slots when it already shows a real SOL reserve (>= 1 SOL), exactly two
// distinct non-creator buyers (more buyers at birth usually means a bundle that will
// dump), a modest creator buy (<= 2.5 SOL), and a creator who has not sold. Then
// pyramid into strength-that-holds: up to seven 0.12 SOL adds, at least 2 slots
// apart, only while the price stays within -20% of the last buy and recent flow is
// not negative. Exits are fast because pump.fun coins dump after the first pump:
// take profit at +25%, stop at -25%, never hold past 100 slots, and leave at once
// if the creator sells while we hold. Orders are never split, so each one pays a
// single transaction fee.
//
// Dev-window (24h) grade of this parameter set on the twin Azazex slug:
// net +0.656 SOL, 98 coins, max drawdown 0.054, guardrail met. The final window is
// a different 6 hours, so that number is a sanity check, not a forecast.
// Guardrail arithmetic for the 6h final: the dev rate (98 round trips / 24h)
// projects to roughly 24 coins in 6h, above the 20-coin minimum bar, so the
// entry filter is deliberately left at its dev setting rather than loosened:
// loosening maxBuyers from 2 to 3 was measured to destroy the dev score
// (+0.656 -> -1.07 SOL), which costs far more than the guardrail margin buys.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  maxEntryAgeSlots: number;
  firstBuyLamports: number;
  addLamports: number;
  maxAdds: number;
  addDelaySlots: number;
  addPriceFloorBps: number; // add only while price >= last buy price * (1 + this/10000)
  minBuyLamports: number;
  minRealReserveLamports: number;
  maxRealReserveLamports: number;
  maxCreatorBuyLamports: number;
  requiredBuyers: number;
  flowWindowSlots: number;
  takeProfitBps: number;
  stopLossBps: number;
  maxHoldSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  maxEntryAgeSlots: 3,
  firstBuyLamports: 200_000_000, // aim 0.2 SOL; the harness caps each buy at 1% of real reserve
  addLamports: 120_000_000, // 0.12 SOL per add
  maxAdds: 7,
  addDelaySlots: 2,
  addPriceFloorBps: -2_000, // price may dip at most 20% below the last buy
  minBuyLamports: 5_000_000,
  minRealReserveLamports: 1_000_000_000, // 1 SOL
  maxRealReserveLamports: 30_000_000_000,
  maxCreatorBuyLamports: 2_500_000_000, // 2.5 SOL
  requiredBuyers: 2,
  flowWindowSlots: 10,
  takeProfitBps: 2_500,
  stopLossBps: 2_500,
  maxHoldSlots: 100,
};

interface RecentTrade {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  creatorBuy: bigint;
  buyers: Set<Pubkey>;
  boughtByAll: bigint;
  soldByOthers: bigint;
  biggestSellBps: bigint;
  creatorSold: boolean;
  recent: RecentTrade[];
  buysSent: number;
  lastBuyQuote: bigint;
  lastBuyTokens: bigint;
  lastBuySlot: number;
  finished: boolean;
}

interface Holding {
  openedSlot: number;
  txFeesPaid: bigint;
  creatorSoldAtOpen: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

const CURVE_FEE_BPS = 125n; // protocol + creator fee taken on sells

/** Lamports a sell of `tokens` would return against reserves (vq, vt), after curve fees. */
function sellProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const holdings = new Map<Pubkey, Holding>();
  const sellInFlight = new Set<Pubkey>();
  const minBuy = BigInt(P.minBuyLamports);

  function ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          creatorBuy: 0n,
          buyers: new Set(),
          boughtByAll: 0n,
          soldByOthers: 0n,
          biggestSellBps: 0n,
          creatorSold: false,
          recent: [],
          buysSent: 0,
          lastBuyQuote: 0n,
          lastBuyTokens: 1n,
          lastBuySlot: 0,
          finished: false,
        });
        continue;
      }
      const coin = coins.get(e.mint);
      if (coin === undefined) continue;
      if (e.event !== 'TradeEvent') {
        coin.finished = true; // bonding curve completed: nothing more to do here
        continue;
      }
      const sol = BigInt(e.sol_amount);
      coin.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
      const byCreator = e.user === coin.creator;
      if (e.is_buy) {
        coin.boughtByAll += sol;
        if (byCreator && e.slot === coin.createSlot) coin.creatorBuy += sol;
        else if (!byCreator) coin.buyers.add(e.user);
      } else if (byCreator) {
        coin.creatorSold = true;
      } else {
        coin.soldByOthers += sol;
        const reserveBefore = BigInt(e.real_quote_reserves) + sol;
        if (reserveBefore > 0n) {
          const share = (sol * BPS) / reserveBefore;
          if (share > coin.biggestSellBps) coin.biggestSellBps = share;
        }
      }
    }
  }

  /** Net lamports bought minus sold over the trailing flow window. */
  function recentNetFlow(coin: Coin, slot: number): bigint {
    const cutoff = slot - P.flowWindowSlots;
    let drop = 0;
    while (drop < coin.recent.length && coin.recent[drop]!.slot <= cutoff) drop++;
    if (drop > 0) coin.recent.splice(0, drop);
    let net = 0n;
    for (const t of coin.recent) net += t.isBuy ? t.sol : -t.sol;
    return net;
  }

  function pending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === side) return true;
    }
    return false;
  }

  function noteFills(state: BotState, batch: Batch): void {
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        holdings.delete(f.mint);
        sellInFlight.delete(f.mint);
        continue;
      }
      const held = holdings.get(f.mint);
      if (f.status !== 'rejected' && held !== undefined) held.txFeesPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && held === undefined) {
        holdings.set(f.mint, {
          openedSlot: f.slot,
          txFeesPaid: BigInt(f.tx_fee_lamports),
          creatorSoldAtOpen: coins.get(f.mint)?.creatorSold ?? false,
        });
      }
    }
    for (const mint of [...sellInFlight]) {
      if (!pending(state, mint, 'sell')) sellInFlight.delete(mint);
    }
    for (const mint of [...holdings.keys()]) {
      if (!state.positions.has(mint) && !sellInFlight.has(mint) && !pending(state, mint, 'buy')) {
        holdings.delete(mint);
      }
    }
  }

  function exitOrders(state: BotState, batch: Batch, cap: number): OrderInput[] {
    const orders: OrderInput[] = [];
    const txFee = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) {
      marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
    }
    for (const [mint, position] of state.positions) {
      if (orders.length >= cap) break;
      if (sellInFlight.has(mint)) continue;
      const coin = coins.get(mint);
      let held = holdings.get(mint);
      if (held === undefined) {
        held = { openedSlot: state.slot, txFeesPaid: txFee, creatorSoldAtOpen: coin?.creatorSold ?? false };
        holdings.set(mint, held);
      }
      let mark = marks.get(mint);
      if (mark === undefined) {
        const curve = state.curves.get(mint);
        if (curve === undefined) continue;
        mark = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
      }
      const value = sellProceeds(position.token_amount, mark.vq, mark.vt) - txFee;
      const basis = position.cost_lamports + held.txFeesPaid;
      let leave = state.slot - held.openedSlot >= P.maxHoldSlots;
      if (basis > 0n) {
        if (value * BPS >= basis * (BPS + BigInt(P.takeProfitBps))) leave = true;
        if (value * BPS <= basis * (BPS - BigInt(P.stopLossBps))) leave = true;
      }
      if (coin !== undefined && coin.creatorSold && !held.creatorSoldAtOpen) leave = true;
      if (!leave) continue;
      orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: 10_000 });
      sellInFlight.add(mint);
      if (coin !== undefined) coin.finished = true;
    }
    return orders;
  }

  return {
    onBatch(state, batch) {
      ingest(batch);
      noteFills(state, batch);
      const cap = state.hello.caps.max_orders_per_batch;
      const txFee = state.txFeeLamports();
      const orders = exitOrders(state, batch, cap);

      let freeCash = state.freeCashLamports() - txFee * BigInt(orders.length);
      let openCount = state.committedPositionCount();

      for (const coin of coins.values()) {
        if (orders.length >= cap) break;
        if (coin.finished) continue;
        const age = state.slot - coin.createSlot;
        const isAdd = coin.buysSent > 0;
        if (!isAdd && age > P.maxEntryAgeSlots) {
          coin.finished = true; // launch window passed without qualifying
          continue;
        }
        if (isAdd) {
          if (coin.buysSent > P.maxAdds) continue;
          if (!state.positions.has(coin.mint) || sellInFlight.has(coin.mint)) continue;
          if (pending(state, coin.mint, 'buy')) continue;
        } else if (openCount >= state.hello.caps.max_open_positions) {
          continue;
        }
        const curve = state.curves.get(coin.mint);
        if (curve === undefined || curve.complete) continue;
        if (coin.creatorSold) {
          if (!isAdd) coin.finished = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;

        if (isAdd) {
          if (state.slot - coin.lastBuySlot < P.addDelaySlots) continue;
          // Price (vq/vt) must not have fallen more than the floor below the last buy.
          const floorBps = BigInt(10_000 + P.addPriceFloorBps);
          if (vq * coin.lastBuyTokens * BPS < coin.lastBuyQuote * vt * floorBps) continue;
          if (recentNetFlow(coin, state.slot) < 0n) continue;
          const capBuy = state.maxBuyLamports(coin.mint);
          const wanted = BigInt(P.addLamports);
          const amount = wanted < capBuy ? wanted : capBuy;
          if (amount < minBuy || freeCash < amount + txFee * 6n) continue;
          orders.push({ side: 'buy', mint: coin.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
          freeCash -= amount + txFee;
          coin.buysSent += 1;
          coin.lastBuyQuote = vq;
          coin.lastBuyTokens = vt;
          coin.lastBuySlot = state.slot;
          continue;
        }

        // First-buy rug filter.
        const reserve = curve.real_quote_reserves;
        if (reserve < BigInt(P.minRealReserveLamports)) continue;
        if (reserve > BigInt(P.maxRealReserveLamports)) continue;
        if (coin.creatorBuy > BigInt(P.maxCreatorBuyLamports)) continue;
        if (coin.buyers.size !== P.requiredBuyers) continue;
        if (coin.boughtByAll > 0n && coin.soldByOthers > coin.boughtByAll) continue;
        if (coin.biggestSellBps > BPS) continue;
        const capBuy = state.maxBuyLamports(coin.mint);
        const wanted = BigInt(P.firstBuyLamports);
        const amount = wanted < capBuy ? wanted : capBuy;
        if (amount < minBuy || freeCash < amount + txFee * 6n) continue;
        orders.push({ side: 'buy', mint: coin.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
        freeCash -= amount + txFee;
        coin.buysSent += 1;
        coin.lastBuyQuote = vq;
        coin.lastBuyTokens = vt;
        coin.lastBuySlot = state.slot;
        openCount += 1;
      }
      return orders;
    },
  };
}
