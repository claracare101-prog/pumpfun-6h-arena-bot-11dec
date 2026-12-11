# Pump.fun 6h Arena Bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/claracare101-prog/pumpfun-6h-arena-bot-11dec/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/claracare101-prog/pumpfun-6h-arena-bot-11dec/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

Entry for the [make.fun bounty](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81).

Paper-trading bot for the make.fun `pumpfun-replay` harness
(`pumpfun-forward-6h`, ranked by net PnL, 10 SOL paper balance).

## Strategy

Selective launch sniper with dip pyramiding:

- **Entry** within 3 slots of the create event, only when the coin already has
  at least 1 SOL of real reserve, exactly two distinct non-creator buyers, a
  creator buy of at most 2.5 SOL, and no creator sell.
- **Adds**: up to seven 0.12 SOL buys, at least 2 slots apart, while the price
  holds within −20% of the last buy and recent flow is not negative.
- **Exit**: take profit +25%, stop loss −25%, maximum hold 100 slots, or
  immediately when the creator sells.
- Orders are never split, so each order pays a single transaction fee.

## Layout

- `main.ts` — entry point run by the grader.
- `strategy.ts` — the strategy and its parameters.
- `vendor/agentfun-bot.ts` — vendored SDK shim from the official kit.

## Local grading

```
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process
```

MIT licensed.
