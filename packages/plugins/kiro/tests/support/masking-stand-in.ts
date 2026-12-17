import type { Redaction } from '@ferretry/kernel/contract';

/** A stand-in scope with the Vault's shape: a sync `text`, and — when asked for — the sliced `textAsync` a long text goes through. */
export const SECRET = 'sk-ant-api03-PLANTED-0123456789abcdefghijklmnopqrstuvwxyz';
export const MASKED = '*'.repeat(SECRET.length);
export interface Gauge {
  /** Texts the sliced `textAsync` was asked for. */
  sliced: number;
}
export const standIn = (gauge: Gauge, withAsync: boolean): Redaction => {
  const mask = (text: string) => text.split(SECRET).join(MASKED);
  const scope = {
    text: mask,
    ...(withAsync
      ? {
          textAsync: async (text: string) => {
            gauge.sliced += 1;
            return mask(text);
          },
        }
      : {}),
    lines: (lines: readonly string[]) => lines,
    cells: (grid: unknown) => grid,
  };
  return { read: async (fn: (scope: never) => unknown) => await fn(scope as never) } as unknown as Redaction;
};
