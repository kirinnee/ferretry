import { describe, it } from 'bun:test';
import type { TranscriptEntry } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { EntriesSendEvidence, evidenceName } from '../../../daemon/delivery/adapters/entries-send-evidence.ts';

const at = (value: string): Instant => value as Instant;
const user = (id: string, text: string, when: string): TranscriptEntry => ({ id, role: 'user', text, at: at(when) });

const evidenceOver = (entries: readonly TranscriptEntry[] | Error, harness = 'claude') => {
  const reads: number[] = [];
  const evidence = new EntriesSendEvidence(async () => ({
    harness,
    reader: {
      read: async (...args) => {
        reads.push(args.length);
        if (entries instanceof Error) throw entries;
        return entries;
      },
    },
  }));
  return { evidence, reads };
};

describe('where a read cut to its newest part starts', () => {
  const cutAt = (when: string) =>
    new EntriesSendEvidence(async () => ({
      harness: 'claude',
      reader: {
        read: async () => [],
        readCovering: async since => ({
          entries: [user('u1', 'FIXTURE first kept', when)],
          covered: Date.parse(when) <= Date.parse(since),
        }),
      },
    }));

  it('should say from when on a send was read in full, a minute after the first record it kept', async () => {
    should(await cutAt('2026-11-09T12:00:00.000Z').read('f1', '2026-11-09T10:00:00.000Z')).match({
      readable: false,
      readableFrom: '2026-11-09T12:01:00.000Z',
    });
  });

  it('should say nothing of it for a read that covers all, or a first record without a time', async () => {
    const whole = await cutAt('2026-11-09T09:00:00.000Z').read('f1', '2026-11-09T10:00:00.000Z');
    const timeless = await cutAt('soon').read('f1', '2026-11-09T10:00:00.000Z');
    should(whole.readable).be.true();
    should(whole).not.have.property('readableFrom');
    should(timeless.readable).be.false();
    should(timeless).not.have.property('readableFrom');
  });
});

describe('whether the harness went on in another conversation (asked only when absence is about to be said)', () => {
  const over = (newer: readonly string[] | Error | undefined) => {
    const asked: string[] = [];
    const evidence = new EntriesSendEvidence(async () => ({
      harness: 'claude',
      reader: {
        read: async () => [user('u1', 'FIXTURE the send', '2026-11-09T10:00:30.000Z')],
        ...(newer === undefined
          ? {}
          : {
              newerConversations: async (since: Instant) => {
                asked.push(since);
                if (newer instanceof Error) throw newer;
                return newer;
              },
            }),
      },
    }));
    return { evidence, asked };
  };

  it('should say yes when another conversation of the ferret began since the send, looking a minute before it', async () => {
    const { evidence, asked } = over(['conv-new']);

    should(await evidence.movedOn('f1', '2026-11-09T10:00:00.000Z')).be.true();
    should(asked).eql(['2026-11-09T09:59:00.000Z']);
  });

  it('should say no when none did, and no when the harness never moves by itself', async () => {
    should(await over([]).evidence.movedOn('f1', '2026-11-09T10:00:00.000Z')).be.false();
    should(await over(undefined).evidence.movedOn('f1', '2026-11-09T10:00:00.000Z')).be.false();
  });

  it('should say yes for every doubt: the look fails, the time is not a time, the ferret is not known', async () => {
    should(await over(new Error('no folder')).evidence.movedOn('f1', '2026-11-09T10:00:00.000Z')).be.true();
    should(await over([]).evidence.movedOn('f1', 'soon')).be.true();
    should(await new EntriesSendEvidence(async () => undefined).movedOn('f1', '2026-11-09T10:00:00.000Z')).be.true();
  });

  it('should never ask at an ordinary look, which reads as before', async () => {
    const { evidence, asked } = over(['conv-new']);

    const reading = await evidence.read('f1', '2026-11-09T10:00:00.000Z');

    should(reading.readable).be.true();
    should(reading.unbound).be.undefined();
    should(asked).be.empty();
  });
});

describe('#45 BG-052 the tracker’s evidence over the harness plugin’s entries', () => {
  it('should read the whole conversation once and prove the inputs written since the oldest watched send', async () => {
    const { evidence, reads } = evidenceOver([
      user('u0', 'FIXTURE long ago', '2026-11-09T08:00:00.000Z'),
      user('u1', 'FIXTURE the send', '2026-11-09T10:00:30.000Z'),
    ]);

    const reading = await evidence.read('f1', '2026-11-09T10:00:00.000Z');

    should(reading.readable).be.true();
    should(reading.inputs.map(input => [input.text, input.proof])).eql([['FIXTURE the send', 'normal-user-record']]);
    // One read with no cursor: a cursor made stale by a rewritten file would read as "nothing new".
    should(reads).eql([0]);
  });

  it('should keep an input a minute before the send (clocks and record order drift) and drop the older ones', async () => {
    const { evidence } = evidenceOver([
      user('u1', 'FIXTURE 61s before', '2026-11-09T09:58:59.000Z'),
      user('u2', 'FIXTURE 59s before', '2026-11-09T09:59:01.000Z'),
    ]);

    const reading = await evidence.read('f1', '2026-11-09T10:00:00.000Z');

    should(reading.inputs.map(input => input.text)).eql(['FIXTURE 59s before']);
  });

  it('should read every input when the oldest send’s time is not a time', async () => {
    const { evidence } = evidenceOver([user('u0', 'FIXTURE old', '2026-11-09T08:00:00.000Z')]);

    should((await evidence.read('f1', 'soon')).inputs).have.length(1);
  });

  it('should feed Codex entries to Codex’s own matching', async () => {
    const { evidence } = evidenceOver([user('c1', 'FIXTURE codex', '2026-11-09T10:00:30.000Z')], 'codex');

    const reading = await evidence.read('f1', '2026-11-09T10:00:00.000Z');

    should(reading.inputs.map(input => input.harness)).eql(['codex']);
  });

  it('should prove what arrived from any other tool’s user entries, and never that something did not arrive', async () => {
    const { evidence } = evidenceOver(
      [
        user('u0', 'FIXTURE long ago', '2026-11-09T08:00:00.000Z'),
        user('u1', 'FIXTURE the send', '2026-11-09T10:00:30.000Z'),
        user('u2', '  ', '2026-11-09T10:00:31.000Z'),
        { id: 'a1', role: 'assistant', text: 'FIXTURE the answer', at: at('2026-11-09T10:00:32.000Z') },
      ],
      'ferretry-strict',
    );

    const reading = await evidence.read('f1', '2026-11-09T10:00:00.000Z');

    should(reading.inputs.map(input => [input.harness, input.text, input.proof, input.proofKey])).eql([
      ['ferretry-strict', 'FIXTURE the send', 'normal-user-record', 'u1'],
    ]);
    // Never readable: a message that is not there would be typed a second time.
    should(reading.readable).be.false();
  });

  it('should name a harness by its family, else by its own key, and never let a key pass for a family it is not', () => {
    should(['claude-code', 'codex', 'ferretry-strict', 'dsh', 'claude'].map(evidenceName)).eql([
      'claude',
      'codex',
      'ferretry-strict',
      'dsh',
      undefined,
    ]);
  });

  it('should say absence cannot be proven when the conversation cannot be read', async () => {
    const { evidence } = evidenceOver(new Error('FIXTURE_SECRET path'));

    const reading = await evidence.read('f1', '2026-11-09T10:00:00.000Z');

    should(reading).eql({ readable: false, inputs: [] });
  });

  it('should call a conversation with no entry at all unbound, because an empty read is also a plugin that found no file', async () => {
    const { evidence } = evidenceOver([]);

    should(await evidence.read('f1', '2026-11-09T10:00:00.000Z')).eql({ readable: false, unbound: true, inputs: [] });
  });

  it('should say absence cannot be proven for a ferret nobody knows, or whose lookup fails', async () => {
    const unknown = new EntriesSendEvidence(async () => undefined);
    const failing = new EntriesSendEvidence(async () => {
      throw new Error('boom');
    });

    should(await unknown.read('f1', '2026-11-09T10:00:00.000Z')).eql({ readable: false, inputs: [] });
    should(await failing.read('f1', '2026-11-09T10:00:00.000Z')).eql({ readable: false, inputs: [] });
  });
});
