import type { RedactionScope } from '@ferretry/kernel/contract';

/**
 * A stand-in for the Vault's read scope: it masks the given values with `[redacted:NAME]` (`text`, `textAsync`) and stars
 * them (`lines`), and `textAsync` hands the event loop a turn between values and every few hundred hits, as the real
 * one's work-sliced scan does. The Vault's own cost is measured in its perf tier; what a caller's test measures with this
 * is the caller's own passes.
 */
export function slicedScope(
  secrets: Readonly<Record<string, string>>,
  options: { readonly async?: boolean; readonly fingerprint?: () => string; readonly msPerMiB?: number } = {},
): RedactionScope & { asyncCalls: number; syncCalls: number } {
  /** Holds the thread for the time a scan of `length` characters costs (G: `msPerMiB`; CORE-4b measured 98-152 ms per MiB of flood, M). */
  const spend = (length: number): void => {
    const until = performance.now() + ((options.msPerMiB ?? 0) * length) / (1024 * 1024);
    while (performance.now() < until);
  };
  const mask = (value: string, name: string, text: string): string => text.replaceAll(value, `[redacted:${name}]`);
  const scope = {
    asyncCalls: 0,
    syncCalls: 0,
    text(text: string): string {
      scope.syncCalls += 1;
      spend(text.length);
      let out = text;
      for (const [name, value] of Object.entries(secrets)) out = mask(value, name, out);
      return out;
    },
    cells: grid => grid,
    lines: lines =>
      lines.map(line => {
        let out = line;
        for (const value of Object.values(secrets)) out = out.replaceAll(value, '*'.repeat(value.length));
        return out;
      }),
    ...(options.fingerprint === undefined ? {} : { fingerprint: options.fingerprint }),
    ...(options.async === false
      ? {}
      : {
          async textAsync(text: string): Promise<string> {
            scope.asyncCalls += 1;
            // Sliced like the Vault's scan: at most 4 ms of work, then the loop gets a turn.
            for (let left = text.length; left > 0; left -= 32 * 1024) {
              spend(Math.min(left, 32 * 1024));
              await Bun.sleep(0);
            }
            let out = '';
            let rest = text;
            for (const [name, value] of Object.entries(secrets)) {
              const parts: string[] = [];
              let from = 0;
              for (
                let hit = rest.indexOf(value, from), hits = 0;
                hit !== -1;
                hit = rest.indexOf(value, from), hits += 1
              ) {
                parts.push(rest.slice(from, hit), `[redacted:${name}]`);
                from = hit + value.length;
                if (hits % 256 === 255) await Bun.sleep(0);
              }
              parts.push(rest.slice(from));
              rest = parts.join('');
              await Bun.sleep(0);
            }
            out = rest;
            return out;
          },
        }),
  } as RedactionScope & { asyncCalls: number; syncCalls: number };
  return scope;
}

/** The longest gap between 1 ms timer ticks while `work` runs: how long the main thread was held at a stretch. */
export async function maxGapOf(
  work: () => Promise<unknown>,
): Promise<{ maxGap: number; total: number; ticks: number }> {
  let last = performance.now();
  let maxGap = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    ticks += 1;
  }, 1);
  const started = performance.now();
  last = started;
  await work();
  const total = performance.now() - started;
  maxGap = Math.max(maxGap, performance.now() - last);
  clearInterval(timer);
  return { maxGap, total, ticks };
}
