import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { InstantSchema } from '@ferretry/std';
import { createCopilotTranslator } from '../../../tail/lib/translator.ts';

const FIXTURES = join(import.meta.dir, '../../fixtures');

export const fixtureBytes = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(FIXTURES, 'tail', 'copilot-1.0.121', `${name}.jsonl`)));

export const bytesOf = (...lines: readonly (string | Record<string, unknown>)[]): Uint8Array =>
  new TextEncoder().encode(
    `${lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`,
  );

export const translator = createCopilotTranslator();

export const readPlaced = (
  bytes: Uint8Array,
  options: { readonly from?: number; readonly file?: string; readonly cursor?: string } = {},
): TranslatorOutput =>
  translator.translate({
    input: { source: 'transcript', bytes, from: options.from ?? 0, file: options.file ?? '/demo/events.jsonl' },
    cursor: options.cursor,
  });

/** The same read without the place of each line (`source`): the place has its own tests (row-contract.test.ts). */
export const read = (...args: Parameters<typeof readPlaced>): TranslatorOutput => {
  const out = readPlaced(...args);
  return { ...out, records: out.records.map(({ source: _place, ...record }) => record) };
};

export const AT = InstantSchema.parse('2026-12-20T09:00:00.000Z');

/** A recorded 1.0.121 screen (the daemon's own fixtures, measured). */
export const screen = (name: string): string => readFileSync(join(FIXTURES, `tui-1.0.121-${name}.txt`), 'utf8');

export const look = (text: string, cursor?: string): TranslatorOutput =>
  translator.translate({ input: { source: 'pane', look: text, at: AT }, cursor });

/** A hand-built event with the envelope Copilot writes; `null` leaves the time out. */
export const event = (
  id: string,
  type: string,
  data: Record<string, unknown> = {},
  timestamp: string | null = '2026-12-20T09:00:00.000Z',
): Record<string, unknown> => ({ id, type, ...(timestamp === null ? {} : { timestamp }), data });
