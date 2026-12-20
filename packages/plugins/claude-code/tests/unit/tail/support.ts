import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { createClaudeTranslator } from '../../../tail/lib/translator.ts';

const FIXTURES = join(import.meta.dir, '../../fixtures/tail');

export const fixtureBytes = (version: string, name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(FIXTURES, `claude-${version}`, `${name}.jsonl`)));

export const bytesOf = (...lines: readonly (string | Record<string, unknown>)[]): Uint8Array =>
  new TextEncoder().encode(
    `${lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`,
  );

export const translator = createClaudeTranslator();

export const readPlaced = (
  bytes: Uint8Array,
  options: { readonly from?: number; readonly file?: string; readonly cursor?: string } = {},
): TranslatorOutput =>
  translator.translate({
    input: { source: 'transcript', bytes, from: options.from ?? 0, file: options.file ?? '/demo/a.jsonl' },
    cursor: options.cursor,
  });

/** The same read without the place of each line (`source`): the place has its own tests (row-contract.test.ts). */
export const read = (...args: Parameters<typeof readPlaced>): TranslatorOutput => {
  const out = readPlaced(...args);
  return { ...out, records: out.records.map(({ source: _place, ...record }) => record) };
};

export const turnOf = (out: TranslatorOutput): string | undefined => {
  const op = out.registers.find(register => register.register === 'turn');
  return op?.register === 'turn' ? op.value.state : undefined;
};

export const pane = (name: string): string => readFileSync(join(import.meta.dir, '../../fixtures', name), 'utf8');

/** A hand-built record with the fields the interpreter reads. */
export const line = (type: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type,
  uuid: `${type}-${Object.keys(extra).length}`,
  timestamp: '2026-12-02T09:00:00.000Z',
  ...extra,
});
