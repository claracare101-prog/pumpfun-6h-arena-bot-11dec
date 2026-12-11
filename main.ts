// Entry point for the pumpfun-replay grader: `node main.ts`.
// Strategy logic lives in strategy.ts; the wire protocol is the vendored kit SDK.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
