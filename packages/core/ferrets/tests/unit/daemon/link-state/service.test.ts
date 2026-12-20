import { describe, expect, test } from 'bun:test';
import { createLinkState } from '../../../../daemon/lib/link-state/index.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import { at, back, ferret, gate, request, rig } from './support.ts';

describe('a host whose link is up', () => {
  test('a send is handed at once', async () => {
    const { service, calls } = rig();
    await service.linkUp('h1', back('b1'));
    calls.length = 0;
    expect(await service.deliver('h1', ferret, request('s1'))).toEqual({ outcome: 'handed' });
    expect(calls).toEqual(['hand h1 s1#1']);
  });

  test('a hand-over that fails reaches the caller: the ledger settles it', async () => {
    const { service } = rig({
      handing: async () => {
        throw new Error('link closed');
      },
    });
    await service.linkUp('h1', back('b1'));
    await expect(service.deliver('h1', ferret, request('s1'))).rejects.toThrow('link closed');
  });

  test('the chip is none, for this machine too', async () => {
    const { service } = rig();
    await service.linkUp('h1', back('b1'));
    expect(service.chip('h1')).toEqual({ show: 'none' });
    expect(service.chip(undefined)).toEqual({ show: 'none' });
  });
});

describe('H18: a host whose link is down', () => {
  test('a send is held prepared and never handed', async () => {
    const { service, calls, clock } = rig();
    await clock.advance(5_000);
    const outcome = await service.deliver('h1', ferret, request('s1'));
    expect(outcome).toEqual({ outcome: 'held', since: at('2026-11-06T09:00:05.000Z') });
    expect(calls).toEqual([]);
    expect(service.held('h1').map(item => item.request.sendId)).toEqual(['s1']);
  });

  test('the same attempt offered twice is held once, with its first instant', async () => {
    const { service, clock } = rig();
    const first = await service.deliver('h1', ferret, request('s1'));
    await clock.advance(1_000);
    const again = await service.deliver('h1', ferret, request('s1'));
    expect(again).toEqual(first);
    expect(service.held('h1')).toHaveLength(1);
    // A second attempt of the same send is another attempt.
    await service.deliver('h1', ferret, request('s1', 2));
    expect(service.held('h1')).toHaveLength(2);
  });

  test('the chip says since when the link went down and how many sends wait', async () => {
    const { service, clock } = rig();
    await service.linkUp('h1', back('b1'));
    await clock.advance(60_000);
    await service.linkDown('h1');
    await service.deliver('h1', ferret, request('s1'));
    await service.deliver('h1', ferret, request('s2'));
    expect(service.chip('h1')).toEqual({ show: 'unreachable', since: at('2026-11-06T09:01:00.000Z'), held: 2 });
  });

  test('a host that never linked is unreachable since the daemon started', () => {
    const { service } = rig();
    expect(service.chip('h9')).toEqual({ show: 'unreachable', since: at('2026-11-06T09:00:00.000Z'), held: 0 });
    expect(service.reach('h9').state).toBe('down');
  });

  test('held sends are listed oldest first, per host and for all', async () => {
    const { service } = rig();
    await service.deliver('h1', ferret, request('a'));
    await service.deliver('h2', ferret, request('b'));
    await service.deliver('h1', ferret, request('c'));
    expect(service.held('h1').map(item => item.request.sendId)).toEqual(['a', 'c']);
    expect(service.held().map(item => item.request.sendId)).toEqual(['a', 'c', 'b']);
    expect(service.held('nobody')).toEqual([]);
  });

  test('the drop marks open attempts unknown once, however often it is told', async () => {
    const { service, calls } = rig();
    await service.linkUp('h1', back('b1'));
    calls.length = 0;
    await service.linkDown('h1');
    await service.linkDown('h1');
    expect(calls).toEqual(['dropped h1']);
  });

  test('a host that was never up and goes down changes nothing', async () => {
    const { service, calls } = rig();
    await service.linkDown('h1');
    expect(calls).toEqual([]);
  });
});

describe('the return', () => {
  test('settles, raises approvals, resumes the mirror, then hands the held sends once, in order', async () => {
    const { service, calls } = rig();
    await service.deliver('h1', ferret, request('s1'));
    await service.deliver('h1', ferret, request('s2'));
    calls.length = 0;
    await service.linkUp('h1', back('b1'));
    expect(calls).toEqual([
      'settle h1',
      'approvals h1',
      'mirror h1 b1 new-boot',
      'wanted s1#1',
      'hand h1 s1#1',
      'wanted s2#1',
      'hand h1 s2#1',
    ]);
    expect(service.held('h1')).toEqual([]);
    // A second return finds nothing left to send.
    calls.length = 0;
    await service.linkDown('h1');
    await service.linkUp('h1', back('b1'));
    expect(calls.filter(call => call.startsWith('hand'))).toEqual([]);
  });

  test('the same boot is not a new boot; a new one is', async () => {
    const { service, calls } = rig();
    await service.linkUp('h1', back('b1'));
    await service.linkDown('h1');
    await service.linkUp('h1', back('b1'));
    await service.linkDown('h1');
    await service.linkUp('h1', back('b2'));
    expect(calls.filter(call => call.startsWith('mirror'))).toEqual([
      'mirror h1 b1 new-boot',
      'mirror h1 b1 same-boot',
      'mirror h1 b2 new-boot',
    ]);
  });

  test('a send made while the return is settling goes after the held ones', async () => {
    const settling = gate();
    const { service, calls, behaviour } = rig();
    await service.deliver('h1', ferret, request('old'));
    behaviour.returned = () => settling.promise;
    const returning = service.linkUp('h1', back('b1'));
    // The link already reads up, but the return is not settled: the new send queues behind `old`.
    expect(service.reach('h1').state).toBe('up');
    const outcome = await service.deliver('h1', ferret, request('new'));
    expect(outcome.outcome).toBe('held');
    expect(calls.filter(call => call.startsWith('hand'))).toEqual([]);
    settling.release();
    await returning;
    expect(calls.filter(call => call.startsWith('hand'))).toEqual(['hand h1 old#1', 'hand h1 new#1']);
  });

  test('a held attempt the settling shows moot is dropped, not sent', async () => {
    const { service, calls, behaviour } = rig();
    await service.deliver('h1', ferret, request('arrived'));
    await service.deliver('h1', ferret, request('still'));
    behaviour.wanted = async r => r.sendId !== 'arrived';
    await service.linkUp('h1', back('b1'));
    expect(calls.filter(call => call.startsWith('hand'))).toEqual(['hand h1 still#1']);
    expect(service.held('h1')).toEqual([]);
  });

  test('a ledger that cannot say keeps the send held, says why, and the next send looks again', async () => {
    const { service, calls, said, behaviour } = rig();
    await service.deliver('h1', ferret, request('s1'));
    behaviour.wanted = async () => {
      throw new Error('ledger busy');
    };
    await service.linkUp('h1', back('b1'));
    expect(service.held('h1')).toHaveLength(1);
    expect(said.join('\n')).toContain('ledger busy');
    expect(calls.filter(call => call.startsWith('hand'))).toEqual([]);
    // The ledger is back: a new send on the up link joins the held one and both go, in order.
    behaviour.wanted = async () => true;
    await service.deliver('h1', ferret, request('s2'));
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.filter(call => call.startsWith('hand'))).toEqual(['hand h1 s1#1', 'hand h1 s2#1']);
  });

  test('a link that drops while the ledger answers hands nothing; the send stays held', async () => {
    const asking = gate<boolean>();
    const { service, calls, behaviour } = rig();
    await service.deliver('h1', ferret, request('s1'));
    behaviour.wanted = () => asking.promise;
    const returning = service.linkUp('h1', back('b1'));
    await new Promise(resolve => setTimeout(resolve, 0));
    await service.linkDown('h1');
    asking.release(true);
    await returning;
    expect(calls.filter(call => call.startsWith('hand'))).toEqual([]);
    expect(service.held('h1')).toHaveLength(1);
    // And it is sent once, when the link returns again.
    behaviour.wanted = async () => true;
    await service.linkUp('h1', back('b1'));
    expect(calls.filter(call => call.startsWith('hand'))).toEqual(['hand h1 s1#1']);
  });

  test('a hand-over that fails is told to the ledger and never put back, so it cannot go twice', async () => {
    let fail = true;
    const { service, calls, said } = rig({
      handing: async (_host, send) => {
        if (fail && send === 's1') throw new Error('closed mid-send');
      },
    });
    await service.deliver('h1', ferret, request('s1'));
    await service.deliver('h1', ferret, request('s2'));
    await service.linkUp('h1', back('b1'));
    expect(calls).toContain('failed s1 closed mid-send');
    expect(calls.filter(call => call.startsWith('hand'))).toEqual(['hand h1 s1#1', 'hand h1 s2#1']);
    expect(service.held('h1')).toEqual([]);
    expect(said.join('\n')).toContain('closed mid-send');
    fail = false;
    await service.linkDown('h1');
    await service.linkUp('h1', back('b1'));
    expect(calls.filter(call => call.startsWith('hand'))).toHaveLength(2);
  });

  test('a hand-over that rejects with a plain value is told as text', async () => {
    const { service, calls } = rig({
      handing: async () => {
        throw 'plain';
      },
    });
    await service.deliver('h1', ferret, request('s1'));
    await service.linkUp('h1', back('b1'));
    expect(calls).toContain('failed s1 plain');
  });

  test('two returns at once hand each held send once', async () => {
    const settling = gate();
    const { service, calls, behaviour } = rig();
    await service.deliver('h1', ferret, request('s1'));
    behaviour.returned = () => settling.promise;
    const first = service.linkUp('h1', back('b1'));
    const second = service.linkUp('h1', back('b1'));
    settling.release();
    await Promise.all([first, second]);
    expect(calls.filter(call => call.startsWith('hand'))).toEqual(['hand h1 s1#1']);
  });

  test('a neighbour that fails is said and the rest of the return still runs', async () => {
    const { service, calls, said, behaviour } = rig();
    await service.deliver('h1', ferret, request('s1'));
    behaviour.returned = async () => {
      throw new Error('ledger down');
    };
    behaviour.raise = async () => {
      throw new Error('lane down');
    };
    behaviour.resume = async () => {
      throw new Error('mirror down');
    };
    await service.linkUp('h1', back('b1'));
    expect(said.join('\n')).toContain('ledger down');
    expect(said.join('\n')).toContain('lane down');
    expect(said.join('\n')).toContain('mirror down');
    expect(calls).toContain('hand h1 s1#1');
  });

  test('a neighbour that fails on a drop is said, never thrown', async () => {
    const { service, said, behaviour } = rig();
    await service.linkUp('h1', back('b1'));
    behaviour.dropped = async () => {
      throw new Error('ledger down');
    };
    await service.linkDown('h1');
    expect(said.join('\n')).toContain('ledger down');
  });

  test('without a log line sink the same failures are silent', async () => {
    const calls: string[] = [];
    const service = createLinkState({
      clock: fixedClock(),
      hand: async () => undefined,
      attempts: {
        dropped: async () => {
          throw new Error('x');
        },
        returned: async () => undefined,
        wanted: async () => true,
        failed: async () => undefined,
        refused: async () => undefined,
      },
      approvals: { raiseAgain: async () => void calls.push('approvals') },
      mirror: { resume: async () => undefined },
    });
    await service.linkUp('h1', back('b1'));
    await service.linkDown('h1');
    expect(calls).toEqual(['approvals']);
  });

  test('every link change is told once', async () => {
    const { service } = rig();
    const heard: string[] = [];
    const cancel = service.onChange(({ host, link }) => heard.push(`${host} ${link.state}`));
    await service.linkUp('h1', back('b1'));
    await service.linkUp('h1', back('b1'));
    await service.linkDown('h1');
    cancel();
    await service.linkUp('h1', back('b1'));
    expect(heard).toEqual(['h1 up', 'h1 down']);
  });
});
