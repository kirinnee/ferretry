/**
 * Type-level tests for the TailFeed contract (CORE-0): compiled by `tsc --noEmit`, never run. The voice lane and the
 * conversation plugin build against these shapes, so each `@ts-expect-error` pins a rule they rely on.
 */
import { test } from 'bun:test';
import type { FerretId } from '../../contract/ids.ts';
import type {
  Channel,
  RuntimeChannel,
  TailEvent,
  TailFeed,
  TailRecord,
  TailVersion,
  Translator,
  UnifiedRecord,
} from '../../contract/tail/index.ts';
import type { FerretTailImplementation } from '../../contract/tail/index.ts';

declare const feed: TailFeed;
declare const ferret: FerretId;

// A subscription starts at a version or at the end, and yields events.
export const fromVersion: AsyncIterable<TailEvent> = feed.subscribe(ferret, { epoch: 1, seq: 40 });
export const fromEnd: AsyncIterable<TailEvent> = feed.subscribe(ferret, 'end', { toolResultBodies: true });

// @ts-expect-error `from` is a version or 'end', never a bare number
feed.subscribe(ferret, 40);
// @ts-expect-error a version has both an epoch and a seq
export const half: TailVersion = { seq: 1 };
// @ts-expect-error tool-result bodies are an opt-in, never `false`
feed.subscribe(ferret, 'end', { toolResultBodies: false });

// The five record kinds, nothing else.
export const kinds: TailRecord['kind'][] = ['assistant-text', 'tool-call', 'tool-result', 'user', 'turn'];
// @ts-expect-error `system` is not a record kind
export const badKind: TailRecord['kind'] = 'system';

// A record always has a stable id and a version; text and tool are optional.
export const record: TailRecord = {
  recordId: 'r1',
  version: { epoch: 1, seq: 1 },
  kind: 'tool-result',
  tool: { name: 'Bash', id: 't1' },
};
// @ts-expect-error a record without a recordId cannot be deduped
export const noId: TailRecord = { version: { epoch: 1, seq: 1 }, kind: 'user' };
// @ts-expect-error a tool names both its name and its id
export const halfTool: TailRecord['tool'] = { name: 'Bash' };

// A reset says which epoch begins; a record arrives with its record.
export const reset: TailEvent = { type: 'reset', epoch: 2 };
export const event: TailEvent = { type: 'record', record };
// @ts-expect-error a reset carries no record
export const resetWithRecord: TailEvent = { type: 'reset', epoch: 2, record };

// A unified record has no version: the tail log stamps it.
// @ts-expect-error the version is the tail log's to assign, not the translator's
export const stamped: UnifiedRecord = { recordId: 'r1', kind: 'user', version: { epoch: 1, seq: 1 } };

declare const translator: Translator;
export const out = translator.translate({ bytes: new Uint8Array(), source: 'transcript' });
// @ts-expect-error a translator reads the transcript or the pane
translator.translate({ bytes: new Uint8Array(), source: 'socket' });

export const channel: Channel = 'protocol';
export const runtimeChannel: RuntimeChannel = 'default';
// @ts-expect-error `default` is a runtime's choice, not a channel a ferret is on
export const notChannel: Channel = 'default';

export const half2: FerretTailImplementation = { half: 'tail', plugin: 'codex', translator };

// The assertions above are compile-time (`tsc`); this keeps the file a test the runner lists.
test('the contract shapes compile', () => {});
