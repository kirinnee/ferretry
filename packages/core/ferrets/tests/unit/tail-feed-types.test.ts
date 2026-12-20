/**
 * Type-level tests for the TailFeed contract (CORE-0): the assertions are compile-time (`tsc --noEmit`) and the function
 * holding them is never called. The voice lane and the conversation plugin build against these shapes, so each
 * `@ts-expect-error` pins a rule they rely on: if a case starts compiling, tsc fails on the unused directive.
 */
import { expect, test } from 'bun:test';
import type { FerretId } from '../../contract/ids.ts';
import type {
  Channel,
  FerretTailImplementation,
  RuntimeChannel,
  TailEvent,
  TailFeed,
  TailRecord,
  TailVersion,
  Translator,
  UnifiedRecord,
} from '../../contract/tail/index.ts';

export function tailTypeChecks(feed: TailFeed, ferret: FerretId, translator: Translator): void {
  // A subscription starts at a version or at the end, and yields events.
  feed.subscribe(ferret, { epoch: 1, seq: 40 }) satisfies AsyncIterable<TailEvent>;
  feed.subscribe(ferret, 'end', { toolResultBodies: true }) satisfies AsyncIterable<TailEvent>;

  // @ts-expect-error `from` is a version or 'end', never a bare number
  feed.subscribe(ferret, 40);
  // @ts-expect-error tool-result bodies are an opt-in, never `false`
  feed.subscribe(ferret, 'end', { toolResultBodies: false });
  // @ts-expect-error a version has both an epoch and a seq
  ({ seq: 1 }) satisfies TailVersion;

  // The six record kinds, nothing else (`error` is the harness's own failure words).
  [
    'assistant-text',
    'tool-call',
    'tool-result',
    'user',
    'turn',
    'error',
  ] as const satisfies readonly TailRecord['kind'][];
  // @ts-expect-error `system` is not a record kind
  'system' satisfies TailRecord['kind'];

  // A record always has a stable id and a version; text and tool are optional.
  const record = {
    recordId: 'r1',
    version: { epoch: 1, seq: 1 },
    kind: 'tool-result',
    tool: { name: 'Bash', id: 't1' },
  } satisfies TailRecord;
  // @ts-expect-error a record without a recordId cannot be deduped
  ({ version: { epoch: 1, seq: 1 }, kind: 'user' }) satisfies TailRecord;
  // @ts-expect-error a tool names both its name and its id
  ({ recordId: 'r', version: { epoch: 1, seq: 1 }, kind: 'tool-call', tool: { name: 'Bash' } }) satisfies TailRecord;

  // A reset names the epoch that begins; a record event carries its record.
  ({ type: 'reset', epoch: 2 }) satisfies TailEvent;
  ({ type: 'record', record }) satisfies TailEvent;
  // @ts-expect-error a reset carries no record
  ({ type: 'reset', epoch: 2, record }) satisfies TailEvent;

  // @ts-expect-error the version is the tail log's to assign, not the translator's
  ({ recordId: 'r1', kind: 'user', version: { epoch: 1, seq: 1 } }) satisfies UnifiedRecord;

  translator.translate({ input: { source: 'transcript', bytes: new Uint8Array(), from: 0, file: 'a.jsonl' } });
  // @ts-expect-error a translator reads the transcript or the pane
  translator.translate({ input: { source: 'socket', bytes: new Uint8Array() } });

  'protocol' satisfies Channel;
  'default' satisfies RuntimeChannel;
  'typed' satisfies RuntimeChannel;
  // @ts-expect-error a runtime's channel is default, typed or protocol; a pane is not a channel
  'pane' satisfies RuntimeChannel;
  // @ts-expect-error `default` is a runtime's choice, not a channel a ferret is on
  'default' satisfies Channel;

  ({ half: 'tail', plugin: 'codex', translator }) satisfies FerretTailImplementation;
}

test('the tail contract shapes compile (checked by tsc, not at run time)', () => {
  expect(typeof tailTypeChecks).toBe('function');
});
