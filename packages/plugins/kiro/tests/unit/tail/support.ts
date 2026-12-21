import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { createKiroTranslator } from '../../../tail/lib/translator.ts';

const FIXTURES = join(import.meta.dir, '../../fixtures/tail');

export const fixtureBytes = (version: string, name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(FIXTURES, `kiro-${version}`, `${name}.jsonl`)));

export const bytesOf = (...lines: readonly (string | Record<string, unknown>)[]): Uint8Array =>
  new TextEncoder().encode(
    `${lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`,
  );

export const translator = createKiroTranslator();

export const read = (
  bytes: Uint8Array,
  options: { readonly from?: number; readonly file?: string; readonly cursor?: string } = {},
): TranslatorOutput =>
  translator.translate({
    input: { source: 'transcript', bytes, from: options.from ?? 0, file: options.file ?? '/demo/messages.jsonl' },
    cursor: options.cursor,
  });

export const turnOf = (out: TranslatorOutput): string | undefined => {
  const op = out.registers.find(register => register.register === 'turn');
  return op?.register === 'turn' ? op.value.state : undefined;
};

/** The first `count` lines of a file's bytes, newline included. */
export const firstLines = (bytes: Uint8Array, count: number): Uint8Array => {
  const text = new TextDecoder().decode(bytes);
  return new TextEncoder().encode(
    text
      .split('\n')
      .slice(0, count)
      .map(line => `${line}\n`)
      .join(''),
  );
};

/** A hand-built line with the envelope Kiro writes; `null` leaves the time out. */
export const line = (
  id: string,
  payload: Record<string, unknown>,
  timestamp: string | null = '2026-12-20T09:00:00.000Z',
): Record<string, unknown> => ({ id, ...(timestamp === null ? {} : { timestamp }), payload });
