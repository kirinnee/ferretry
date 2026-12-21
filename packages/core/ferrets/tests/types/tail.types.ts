/**
 * Type-level tests for the tail contracts v2 (FT-0): compiled by `tsc --noEmit`, never run. Each `@ts-expect-error` must
 * stay an error; if a case starts compiling, tsc fails on the unused directive. A fake `Translator<FakeEvent>` stands in
 * for a harness plugin (Codex's events plug in as `E` the same way).
 */
import type { Instant } from '@ferretry/std';
import type { FerretId } from '../../contract/ids.ts';
import type {
  ApprovalAsk,
  AttemptPhase,
  AttemptResult,
  AttemptSettled,
  ChannelHealth,
  DeliverRequest,
  FerretTailImplementation,
  HandOutcome,
  HarnessChannel,
  HeldSend,
  HostLinkState,
  HostReach,
  HostReturn,
  LinkChip,
  LinkedRequestId,
  LinkStatePort,
  RegisterOp,
  RegisterSnapshot,
  SendPort,
  SendProof,
  SourceInput,
  TailGap,
  Translator,
  TranslatorInput,
  TranslatorOutput,
  UnifiedRecord,
} from '../../contract/tail/index.ts';

const at = '2026-12-17T10:00:00.000Z' as Instant;

/** A harness's own protocol event, as its plugin would define it. */
type FakeEvent =
  | { readonly type: 'turn-started'; readonly turnId: string }
  | { readonly type: 'delta'; readonly itemId: string; readonly text: string };

const fake: Translator<FakeEvent> = {
  harness: 'fake',
  translate({ input, cursor }: TranslatorInput<FakeEvent>): TranslatorOutput {
    switch (input.source) {
      case 'transcript':
        return {
          records: [],
          registers: [],
          proofs: [],
          gaps: [],
          cursor: String(input.from + input.bytes.length),
          consumed: input.bytes.length,
        };
      case 'pane':
        return { records: [], registers: [], proofs: [], gaps: [], cursor: cursor ?? '0', consumed: 0 };
      case 'protocol': {
        const registers: RegisterOp[] = input.events.map(event =>
          event.type === 'turn-started'
            ? { register: 'turn', value: { state: 'working', turnId: event.turnId, since: at } }
            : { register: 'partial', value: { recordId: event.itemId, text: event.text } },
        );
        return { records: [], registers, proofs: [], gaps: [], cursor: cursor ?? '0', consumed: input.events.length };
      }
    }
  },
};

export function tailV2TypeChecks(
  channel: HarnessChannel,
  port: SendPort,
  ferret: FerretId,
  noEvents: Translator,
): void {
  // The three kinds of input; protocol events are the plugin's own type.
  const protocolInput: SourceInput<FakeEvent> = {
    source: 'protocol',
    events: [{ type: 'turn-started', turnId: 't1' }],
  };
  fake.translate({ input: protocolInput });
  fake.translate({ input: { source: 'pane', look: 'hello', at }, cursor: '3' });
  fake.translate({ input: { source: 'transcript', bytes: new Uint8Array(), from: 0, file: 'a.jsonl' } });
  // @ts-expect-error a protocol event the plugin does not define
  fake.translate({ input: { source: 'protocol', events: [{ type: 'made-up' }] } });
  // @ts-expect-error a pane look carries the time it was taken: a translator reads no clock
  fake.translate({ input: { source: 'pane', look: 'x' } });
  // @ts-expect-error a transcript chunk says where in the file it starts
  fake.translate({ input: { source: 'transcript', bytes: new Uint8Array(), file: 'a.jsonl' } });
  // @ts-expect-error a source is the transcript, the pane or the protocol; a socket is not one
  fake.translate({ input: { source: 'socket', bytes: new Uint8Array() } });

  // A translator with no protocol of its own takes no events at all.
  noEvents.translate({ input: { source: 'pane', look: 'x', at } });
  // @ts-expect-error `E` defaults to `never`: a typed-only harness has no protocol events to hand it
  noEvents.translate({ input: { source: 'protocol', events: [{ type: 'delta' }] } });

  // Output: every list is present, even when empty.
  // @ts-expect-error a translator always says what it consumed, and its proofs and gaps (empty, never absent)
  ({ records: [], registers: [], cursor: '0' }) satisfies TranslatorOutput;
  const gap: TailGap = { reason: 'reconnect', filledBy: 'item-9' };
  // @ts-expect-error a gap has a reason from the closed set
  ({ reason: 'bored' }) satisfies TailGap;
  void gap;

  // A record carries no version (the log's to assign) and may say where its whole body lives.
  ({
    recordId: 'r1',
    kind: 'tool-result',
    text: 'head…',
    clipped: 70000,
    source: { via: 'transcript', identity: '0123456789abcdef', offset: 10, length: 70100 },
    seenVia: ['protocol', 'transcript'],
  }) satisfies UnifiedRecord;
  // @ts-expect-error the version is the tail log's to assign, not the translator's
  ({ recordId: 'r1', kind: 'user', version: { epoch: 1, seq: 1 } }) satisfies UnifiedRecord;

  // Registers: four ops, a null partial clears it, an approval is added or removed by id.
  const ask: ApprovalAsk = { id: 'rpc-4', kind: 'command', summary: 'run ls', options: ['accept', 'decline'] };
  ({ register: 'approvals', upsert: ask }) satisfies RegisterOp;
  ({ register: 'approvals', remove: 'rpc-4' }) satisfies RegisterOp;
  ({ register: 'partial', value: null }) satisfies RegisterOp;
  ({ register: 'usage', value: { outputTokens: 3, at } }) satisfies RegisterOp;
  // @ts-expect-error a turn is one of six states
  ({ register: 'turn', value: { state: 'thinking', since: at } }) satisfies RegisterOp;
  // @ts-expect-error an approval answer is one of four options
  ({ id: 'a', kind: 'command', summary: 's', options: ['always'] }) satisfies ApprovalAsk;
  // @ts-expect-error there is no `tools` register in this contract
  ({ register: 'tools', value: [] }) satisfies RegisterOp;
  ({ turn: { version: { boot: 'b1', n: 2 }, value: { state: 'idle', since: at } } }) satisfies RegisterSnapshot;
  // @ts-expect-error a register's version is (boot, n), not the record log's (epoch, seq)
  ({ turn: { version: { epoch: 1, seq: 2 }, value: { state: 'idle', since: at } } }) satisfies RegisterSnapshot;

  // Sends: one of three results per attempt; only a proof makes an attempt proven.
  ({ result: 'acked', key: 'turn-1' }) satisfies AttemptResult;
  ({ result: 'refused', reason: 'composer not empty' }) satisfies AttemptResult;
  ({ result: 'unknown', reason: 'socket closed' }) satisfies AttemptResult;
  // @ts-expect-error `proven` is a phase a proof gives, never a channel's own result
  ({ result: 'proven' }) satisfies AttemptResult;
  // @ts-expect-error a refusal says why
  ({ result: 'refused' }) satisfies AttemptResult;
  'proven' satisfies AttemptPhase;
  // @ts-expect-error `sent` is not a phase: `handed` means given to the channel, `acked` means it took it
  'sent' satisfies AttemptPhase;
  ({ key: 'turn-1', recordId: 'r1', via: 'protocol-echo' }) satisfies SendProof;
  // @ts-expect-error a proof is from the transcript or the protocol's echo, never from a guess
  ({ key: 'turn-1', recordId: 'r1', via: 'pane' }) satisfies SendProof;

  const request: DeliverRequest = {
    sendId: 'send-1',
    attempt: { n: 1, channel: 'typed', phase: 'prepared', at },
    text: 'hi',
  };
  void port.deliver(request);
  const stop = port.onSettled((settled: AttemptSettled) => void settled.result);
  stop();
  port.onProof(proof => void proof.recordId);
  // @ts-expect-error an attempt is delivered on a known channel kind
  void port.deliver({ ...request, attempt: { ...request.attempt, channel: 'pigeon' } });

  // A channel reports one attempt and has no retry of its own.
  channel.deliver(request) satisfies Promise<AttemptResult>;
  channel.health() satisfies ChannelHealth;
  // @ts-expect-error a channel only reports a result; retrying is the ledger's call
  channel.retry(request);

  // The link: ids are prefixed, a down link says since when, a return names its boot.
  'host-1/send-1' satisfies LinkedRequestId;
  // @ts-expect-error an unprefixed id is not a linked id
  'send-1' satisfies LinkedRequestId;
  ({ state: 'down', since: at }) satisfies HostLinkState;
  ({ boot: 'b2', resume: [{ ferretId: ferret, version: { epoch: 1, seq: 40 } }] }) satisfies HostReturn;
  // @ts-expect-error a return names its boot: a new boot makes every register stale
  ({ resume: [] }) satisfies HostReturn;

  // FT-10: a down host holds a send as prepared; a chip says since when and how many wait.
  const held: DeliverRequest = {
    sendId: 'host-1/s1',
    attempt: { n: 1, channel: 'typed', phase: 'prepared', at },
    text: 'hi',
  };
  ({ host: 'host-1', ferretId: ferret, request: held, heldAt: at }) satisfies HeldSend;
  ({ host: 'host-1', link: { state: 'down', since: at } }) satisfies HostReach;
  ({ outcome: 'held', since: at }) satisfies HandOutcome;
  ({ outcome: 'refused', reason: 'that machine was removed' }) satisfies HandOutcome;
  // @ts-expect-error a refusal says why
  ({ outcome: 'refused' }) satisfies HandOutcome;
  ({ show: 'unreachable', since: at, held: 2 }) satisfies LinkChip;
  // @ts-expect-error an unreachable chip says since when
  ({ show: 'unreachable', held: 2 }) satisfies LinkChip;
  // @ts-expect-error a send is handed, held or refused: nothing else
  ({ outcome: 'sent' }) satisfies HandOutcome;
  void ((state: LinkStatePort) => state.deliver('host-1', ferret, held));

  // The plugin's tail half takes a translator of ANY event type.
  ({ half: 'tail', plugin: 'fake', translator: fake }) satisfies FerretTailImplementation;
  ({ half: 'tail', plugin: 'plain', translator: noEvents }) satisfies FerretTailImplementation;
}
