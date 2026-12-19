export type Json = Readonly<Record<string, unknown>>;

export const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export const arr = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
export const rec = (v: unknown): Json => (isRecord(v) ? v : {});

export type Parsed = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

/** JSON.parse that says whether it worked instead of throwing. */
export function parseJson(text: string): Parsed {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** Tool-call arguments as streamed text → the input value. Empty text is `{}` (a call with no arguments). */
export function parseArguments(text: string): { readonly input: unknown; readonly invalid?: string } {
  if (text.trim() === '') return { input: {} };
  const parsed = parseJson(text);
  if (!parsed.ok) return { input: {}, invalid: 'the arguments were not valid JSON; the call was not run' };
  return { input: parsed.value };
}
