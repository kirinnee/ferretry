/**
 * A tiny, strict reader for the one boundary this folder has: `config/train.yaml` and the cutter's own state file.
 *
 * WHY NOT ZOD. `scripts/` is not a workspace package, so `zod` does not resolve from it (it lives under `packages/std`),
 * and adding a root dependency would change `bun.lock` and the nix dependency hash for a repository tool. The rules
 * this reader keeps are the ones zod would: every key is REQUIRED (the file owns its defaults, the code owns none), an
 * unknown key is an error, a wrong type is an error, and every error names the path it is at.
 *
 * Pure: a value in, a `Result` out. It never throws.
 */

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: string[] };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = <T = never>(...errors: string[]): Result<T> => ({ ok: false, errors });

/** A reader of one value at a path (`day.reviewHold.maxMinutes`); throws a `SchemaError`, caught by `read`. */
export type Reader<T> = (value: unknown, at: string) => T;

export class SchemaError extends Error {
  constructor(
    readonly at: string,
    message: string,
  ) {
    super(`${at === '' ? '(root)' : at}: ${message}`);
    this.name = 'SchemaError';
  }
}

const describe = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value);

export const str =
  (pattern?: RegExp, what = 'a string'): Reader<string> =>
  (value, at) => {
    if (typeof value !== 'string') throw new SchemaError(at, `expected ${what}, got ${describe(value)}`);
    if (pattern !== undefined && !pattern.test(value)) throw new SchemaError(at, `expected ${what}, got "${value}"`);
    return value;
  };

export const num =
  (opts: { readonly min?: number; readonly max?: number; readonly int?: boolean } = {}): Reader<number> =>
  (value, at) => {
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new SchemaError(at, `expected a number, got ${describe(value)}`);
    if (opts.int === true && !Number.isInteger(value))
      throw new SchemaError(at, `expected a whole number, got ${value}`);
    if (opts.min !== undefined && value < opts.min)
      throw new SchemaError(at, `expected at least ${opts.min}, got ${value}`);
    if (opts.max !== undefined && value > opts.max)
      throw new SchemaError(at, `expected at most ${opts.max}, got ${value}`);
    return value;
  };

export const bool: Reader<boolean> = (value, at) => {
  if (typeof value !== 'boolean') throw new SchemaError(at, `expected true or false, got ${describe(value)}`);
  return value;
};

export const lit =
  <const T extends readonly (string | boolean | number)[]>(...allowed: T): Reader<T[number]> =>
  (value, at) => {
    if (!allowed.some(candidate => candidate === value))
      throw new SchemaError(at, `expected one of ${allowed.map(String).join(', ')}, got ${JSON.stringify(value)}`);
    return value as T[number];
  };

export const list =
  <T>(item: Reader<T>, opts: { readonly min?: number } = {}): Reader<readonly T[]> =>
  (value, at) => {
    if (!Array.isArray(value)) throw new SchemaError(at, `expected a list, got ${describe(value)}`);
    if (opts.min !== undefined && value.length < opts.min)
      throw new SchemaError(at, `expected at least ${opts.min} item(s)`);
    return value.map((entry, index) => item(entry, `${at}[${index}]`));
  };

/** A record of free keys with one value shape. */
export const dict =
  <T>(item: Reader<T>): Reader<Readonly<Record<string, T>>> =>
  (value, at) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new SchemaError(at, `expected a map, got ${describe(value)}`);
    const out: Record<string, T> = {};
    for (const [key, entry] of Object.entries(value)) out[key] = item(entry, at === '' ? key : `${at}.${key}`);
    return out;
  };

export const optional =
  <T>(inner: Reader<T>): Reader<T | undefined> =>
  (value, at) =>
    value === undefined || value === null ? undefined : inner(value, at);

type Shape = Readonly<Record<string, Reader<unknown>>>;
type Out<S extends Shape> = { readonly [K in keyof S]: ReturnType<S[K]> };

/** A map with exactly these keys: a missing key and an unknown key are both errors. A reader that accepts `undefined` makes its key optional. */
export const obj =
  <S extends Shape>(shape: S): Reader<Out<S>> =>
  (value, at) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new SchemaError(at, `expected a map, got ${describe(value)}`);
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record))
      if (!(key in shape)) throw new SchemaError(at === '' ? key : `${at}.${key}`, 'unknown key');
    const out: Record<string, unknown> = {};
    for (const [key, reader] of Object.entries(shape)) {
      const here = at === '' ? key : `${at}.${key}`;
      if (!(key in record)) {
        // A key that may be absent says so by accepting `undefined`; any other key is required.
        try {
          out[key] = reader(undefined, here);
          continue;
        } catch {
          throw new SchemaError(here, 'missing');
        }
      }
      out[key] = reader(record[key], here);
    }
    return out as Out<S>;
  };

/** Runs a reader; a `SchemaError` becomes a failed result, anything else is a bug and propagates. */
export function read<T>(reader: Reader<T>, value: unknown): Result<T> {
  try {
    return ok(reader(value, ''));
  } catch (error) {
    if (error instanceof SchemaError) return fail(error.message);
    throw error;
  }
}
