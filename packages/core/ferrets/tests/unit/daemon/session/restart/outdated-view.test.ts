import { describe, it } from 'bun:test';
import type { OutdatedReason } from '../../../../../contract/index.ts';
import type { SessionView } from '../../../../../daemon/lib/protocol/session.ts';
import should from 'should';
import { withOutdated } from '../../../../../daemon/lib/session/restart/outdated-view.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';

const HARNESS: OutdatedReason = { kind: 'harness', words: 'Claude Code was upgraded (2.1.4 → 2.1.9)' };
const MODEL: OutdatedReason = { kind: 'model', words: 'model changed to sonnet' };

const view = (id: string, status: SessionView['state']['status'] = 'running'): SessionView =>
  sessionView(id, {}, { status });

const setup = (stale: Record<string, OutdatedReason[]>, broken = new Set<string>()) => {
  const asked: string[] = [];
  let clock = 0;
  const reader = withOutdated(
    {
      list: async () => [view('a'), view('b'), view('c', 'stopped')],
      get: async id => (id === 'none' ? undefined : view(id)),
    },
    {
      outdated: async id => {
        asked.push(id);
        if (broken.has(id)) throw new Error('unreadable');
        return stale[id] ?? [];
      },
      now: () => clock,
      ttlMs: 5_000,
    },
  );
  return {
    reader,
    asked,
    advance: (ms: number) => {
      clock += ms;
    },
  };
};

describe('withOutdated', () => {
  it('should mark only the outdated live ferrets, in the list and in a single read', async () => {
    const { reader, asked } = setup({ a: [HARNESS], c: [MODEL] });
    const list = await reader.list();
    should(list.map(entry => entry.outdated)).eql([{ reasons: [HARNESS] }, undefined, undefined]);
    should(asked).eql(['a', 'b']);
    should((await reader.get('a'))?.outdated).eql({ reasons: [HARNESS] });
    should(await reader.get('none')).be.undefined();
  });

  it('should keep an answer for the ttl and ask again after it', async () => {
    const { reader, asked, advance } = setup({});
    await reader.get('a');
    advance(4_999);
    await reader.get('a');
    should(asked).eql(['a']);
    advance(2);
    await reader.get('a');
    should(asked).eql(['a', 'a']);
  });

  it('should treat a failure to work it out as not outdated', async () => {
    const { reader } = setup({}, new Set(['a']));
    should((await reader.get('a'))?.outdated).be.undefined();
  });

  it('should answer the same view object while the reasons stay the same, across a re-ask', async () => {
    // Arrange
    const held = [view('a'), view('b')];
    let clock = 0;
    let reasons: OutdatedReason[] = [HARNESS];
    const subject = withOutdated(
      { list: async () => held, get: async () => undefined },
      { outdated: async () => [...reasons], now: () => clock, ttlMs: 5_000 },
    );
    const first = await subject.list();

    // Act
    clock += 6_000;
    const reasked = await subject.list();
    reasons = [HARNESS, MODEL];
    clock += 6_000;
    const changed = await subject.list();

    // Assert
    should(first[0]?.outdated).eql({ reasons: [HARNESS] });
    should(reasked[0]).equal(first[0]);
    should(changed[0]).not.equal(first[0]);
    should(changed[0]?.outdated?.reasons).eql([HARNESS, MODEL]);
  });
});
