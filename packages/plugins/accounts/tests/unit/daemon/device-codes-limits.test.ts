import { describe, it } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { DeviceCodeService, type TerminalLook } from '../../../daemon/lib/device-codes/service.ts';
import {
  DeviceCodeAsksAdapter,
  JustInTimeGrantAsksAdapter,
  SignInApprovalAsks,
} from '../../../daemon/lib/sign-in-approval/asks.ts';

/**
 * DEVICE-CODE REQUESTS, THE LIMITS AND THE LIFE CYCLE: no more than two requests wait for one ferret, no more than ten are
 * raised for it in an hour, a ferret that ended takes its requests with it, and a restart closes every ask still open.
 */

const ACCOUNT = { id: 'PROD', label: 'Prod AWS' } as never;
const screenOf = (code: string): string => `Open https://github.com/login/device\nEnter the code: ${code}\n`;

function world() {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const state = { now: 1_000_000, screens: {} as Record<string, string> };
  let n = 0;
  const service = () =>
    new DeviceCodeService({
      looks: {
        look: async (_ferret, key): Promise<TerminalLook | undefined> => {
          const screen = state.screens[key];
          return screen === undefined ? undefined : { program: 'gh', screen };
        },
      },
      asks: new DeviceCodeAsksAdapter(view),
      now: () => state.now,
      // The followers never wake: a request ends only by what the test does to it.
      pause: () => new Promise<void>(() => undefined),
      ids: () => {
        n += 1;
        return n.toString(16).padStart(24, '0');
      },
      nameOf: async () => 'marlow',
    });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  const raise = async (codes: DeviceCodeService, ferret: string, terminal: string, code: string) => {
    state.screens[terminal] = screenOf(code);
    return await codes.watch(ferret, { tool: 'gh', terminal, account: ACCOUNT });
  };
  return { service, state, open, raise, view };
}

describe('device codes: how many may wait', () => {
  it('stops a third request while two of the ferret wait, and still serves another ferret', async () => {
    const w = world();
    const codes = w.service();

    should(await w.raise(codes, 'f1', 'a', 'AAAA-0001')).match({ status: 'waiting' });
    should(await w.raise(codes, 'f1', 'b', 'BBBB-0002')).match({ status: 'waiting' });
    const third = await w.raise(codes, 'f1', 'c', 'CCCC-0003');
    const other = await w.raise(codes, 'f2', 'd', 'DDDD-0004');

    should(third).match({ status: 'stopped', step: 'run' });
    should((third as { why: string }).why).equal(
      'Too many device-code requests are waiting for the owner. Wait for them to answer.',
    );
    should(other).match({ status: 'waiting' });
    should(w.open()).have.length(3);
  });

  it('stops the eleventh request in an hour even when each earlier one was answered, and allows it an hour later', async () => {
    const w = world();
    const codes = w.service();

    for (let i = 0; i < 10; i += 1) {
      const answer = await w.raise(codes, 'f1', 'a', `AAAA-${String(1000 + i)}`);
      should(answer).match({ status: 'waiting' });
      await codes.dismiss('f1', codes.list().find(request => request.state === 'waiting')?.id ?? '');
    }
    const eleventh = await w.raise(codes, 'f1', 'a', 'ZZZZ-9999');
    w.state.now += 3_600_001;
    const later = await w.raise(codes, 'f1', 'a', 'ZZZZ-9999');

    should(eleventh).match({ status: 'stopped' });
    should(later).match({ status: 'waiting' });
  });
});

describe('device codes: when a request ends', () => {
  it('ends every request of a ferret that ended as finished, closes their asks, and leaves another ferret’s alone', async () => {
    const w = world();
    const codes = w.service();
    await w.raise(codes, 'f1', 'a', 'AAAA-0001');
    await w.raise(codes, 'f1', 'b', 'BBBB-0002');
    await w.raise(codes, 'f2', 'd', 'DDDD-0004');

    await codes.ferretEnded('f1');

    should(
      codes
        .list()
        .map(request => `${request.ferret}:${request.state}`)
        .sort(),
    ).eql(['f1:finished', 'f1:finished', 'f2:waiting']);
    should(w.open().map(ask => ask.full.from)).eql(['f2']);
  });

  it('closes every device-code ask still open on a restart, as gone with its source, and nothing else', async () => {
    const w = world();
    const before = w.service();
    await w.raise(before, 'f1', 'a', 'AAAA-0001');
    await w.raise(before, 'f2', 'd', 'DDDD-0004');
    await new SignInApprovalAsks(w.view).raise('f9', {
      key: 'accounts.sign-in:other',
      kind: 'notice',
      subject: 'not a device code',
      why: 'not a device code',
      context: 'x',
      howToResolve: 'x',
    } as never);
    should(w.open()).have.length(3);

    await w.service().restore();

    should(w.open().map(ask => ask.full.from)).eql(['f9']);
  });
});

describe('the open asks are read a page at a time', () => {
  const ask = (id: string, key: string) => ({ id, raiseKey: key });
  const paged = () => {
    const seen: (string | undefined)[] = [];
    const pages: Record<string, { rows: { id: string }[]; next: string | null }> = {
      first: { rows: [{ id: 'one' }, { id: 'other' }], next: 'second' },
      second: { rows: [{ id: 'two' }], next: null },
    };
    const reads = {
      find: async (query: { cursor?: string }) => {
        seen.push(query.cursor);
        return pages[query.cursor ?? 'first'];
      },
      show: async (id: string) =>
        ({
          one: ask('one', 'accounts.device-code:dc_1'),
          other: ask('other', 'someone.else:dc_2'),
          two: ask('two', 'accounts.device-code:dc_3'),
        })[id],
    };
    return {
      reads: reads as unknown as Pick<AsksApiV2, 'find' | 'show' | 'closeIfRevision' | 'raise' | 'close'>,
      seen,
    };
  };

  it('follows the cursor to the next page and keeps only the device-code asks', async () => {
    const { reads, seen } = paged();

    const found = await new DeviceCodeAsksAdapter(reads).open();

    should(found).eql([{ id: 'one' }, { id: 'two' }]);
    should(seen).eql([undefined, 'second']);
  });

  it('follows the cursor to the next page and keeps only the grant cards', async () => {
    const { reads, seen } = paged();
    const shown = {
      ...reads,
      show: async (id: string) =>
        ({
          one: ask('one', 'accounts.sign-in-grant:x'),
          other: ask('other', 'accounts.device-code:dc_2'),
          two: ask('two', 'accounts.sign-in-grant:y'),
        })[id],
    } as unknown as typeof reads;

    const found = await new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(shown), shown).openCards();

    should(found).eql([{ id: 'one' }, { id: 'two' }]);
    should(seen).eql([undefined, 'second']);
  });
});
