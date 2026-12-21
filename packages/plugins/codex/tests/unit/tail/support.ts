import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { InstantSchema } from '@ferretry/std';
import { createCodexTranslator } from '../../../tail/lib/translator.ts';

const FIXTURES = join(import.meta.dir, '../../fixtures');

export const fixtureBytes = (version: string, name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(FIXTURES, 'tail', `codex-${version}`, `${name}.jsonl`)));

export const bytesOf = (...lines: readonly (string | Record<string, unknown>)[]): Uint8Array =>
  new TextEncoder().encode(
    `${lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`,
  );

export const translator = createCodexTranslator();

export const readPlaced = (
  bytes: Uint8Array,
  options: {
    readonly from?: number;
    readonly file?: string;
    readonly cursor?: string;
    readonly identity?: string;
  } = {},
): TranslatorOutput =>
  translator.translate({
    input: {
      source: 'transcript',
      bytes,
      from: options.from ?? 0,
      file: options.file ?? '/demo/rollout-a.jsonl',
      ...(options.identity === undefined ? {} : { identity: options.identity }),
    },
    cursor: options.cursor,
  });

/**
 * The same read without the place of each line (`source`) and without the harness's own notes (the environment context and the like the
 * fixtures hold): both have their own tests (row-contract.test.ts).
 */
export const read = (...args: Parameters<typeof readPlaced>): TranslatorOutput => {
  const out = readPlaced(...args);
  return {
    ...out,
    records: out.records.filter(record => record.kind !== 'note').map(({ source: _place, ...record }) => record),
  };
};

export const turnOf = (out: TranslatorOutput): string | undefined => {
  const op = out.registers.find(register => register.register === 'turn');
  return op?.register === 'turn' ? op.value.state : undefined;
};

/** A pane look from the plugin's recorded prompt fixtures (`tests/fixtures/prompts`). */
export const pane = (name: string): string => readFileSync(join(FIXTURES, 'prompts', name), 'utf8');

export const AT = InstantSchema.parse('2026-12-02T09:00:00.000Z');

/** A hand-built line with the envelope Codex writes; `null` leaves the time out. */
export const line = (
  type: string,
  payload: Record<string, unknown> = {},
  timestamp: string | null = AT,
): Record<string, unknown> => ({ ...(timestamp === null ? {} : { timestamp }), type, payload });

export const event = (
  kind: string,
  payload: Record<string, unknown> = {},
  timestamp: string | null = AT,
): Record<string, unknown> => line('event_msg', { type: kind, ...payload }, timestamp);

export const item = (
  kind: string,
  payload: Record<string, unknown> = {},
  timestamp: string | null = AT,
): Record<string, unknown> => line('response_item', { type: kind, ...payload }, timestamp);
