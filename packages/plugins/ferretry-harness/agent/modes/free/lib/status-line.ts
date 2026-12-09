// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (status_line) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript.

export interface Meter {
  readonly turn: number;
  readonly contextTokens: number;
  readonly contextWindow: number | null;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  /** null when the model's price is unknown: no cost is shown. */
  readonly costUsd: number | null;
  readonly elapsedMs: number;
}

/** `1234567` → `1,234,567`, as Python's `{n:,}`. */
const grouped = (n: number): string =>
  Math.trunc(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** The one line after every turn, so the model can see its context size and spend. */
export function statusLine(m: Meter): string {
  const cost = m.costUsd === null ? '' : ` | $${m.costUsd.toFixed(2)}`;
  const window = m.contextWindow ? ` / ${grouped(m.contextWindow)}` : '';
  return (
    `[harness] turn ${m.turn} | context ${grouped(m.contextTokens)}${window} tokens | total in ${grouped(m.inputTokens)} ` +
    `(cached ${grouped(m.cachedTokens)}) out ${grouped(m.outputTokens)}${cost} | ${(m.elapsedMs / 1000 / 60).toFixed(1)} min elapsed`
  );
}
