/**
 * A LOOK AT A FILE OR A PAGE STARTS BY ITSELF IN EVERY MODE; A COMMAND ONLY UNDER ITS FERRET'S OWN PERMISSION. The first half is the start, the second what a check does then:
 * the daemon reads, not the ferret, so a look never opens a secret, never reaches this machine or its networks and starts no child.
 */
import { describe, expect, test } from 'bun:test';
import type { Asker } from '../../daemon/lib/watch/approval.ts';
import { isLook, type LeadMode, NewPages, RESTART_HINT, standsAlone } from '../../daemon/lib/watch/look.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import { PublicWebBusyError } from '@ferretry/kernel/contract';
import { approve, folderRoot, probeRunner } from '../support/watch-probe-rig.ts';
import { itemsRig, watchFacts } from '../support/items-rig.ts';
import { spec, T0, timerRig } from '../support/watch-rig.ts';

const until = new Date(T0 + 5 * 24 * 60 * 60 * 1000).toISOString();
const rules = [{ kind: 'contains', text: 'broken' }];
const watchOf = (kind: 'command' | 'file' | 'http' | 'github', target: string) =>
  spec({ probe: { kind, target, timeoutSec: 5 }, rules, window: { until } });
/** Any address as a row may hold it: what a start refuses before the rule is asked is no look either. */
const probeOf = (kind: 'command' | 'file' | 'http' | 'github', target: string) => ({
  probe: { kind, target, timeoutSec: 5 },
});
const FERRET: Asker = {
  caller: { kind: 'ferret', ferret: 'fy-lead' },
  governance: { governed: true, decide: () => ({ allowed: false, refusal: 'no' }) } as never,
};
const OWNER: Asker = {
  caller: { kind: 'owner' },
  governance: { governed: false, decide: () => ({ allowed: true }) } as never,
};
const HOME = '/home/ada/orchard';

const LOOKS: readonly (readonly ['file' | 'http', string])[] = [
  ['file', 'logs/shop.txt'],
  ['file', '.env.example'],
  ['http', 'https://example.com'],
  ['http', 'https://shop.example.com/open/hours'],
  ['http', 'https://example.com:443/shop'],
];
const NO_LOOKS: readonly (readonly ['file' | 'http' | 'command' | 'github', string])[] = [
  ['command', 'true'],
  ['github', 'acme/orchard#12'],
  ['file', '.env'],
  ['file', 'config/.env.local'],
  ['file', 'keys/id_rsa'],
  ['file', 'deploy/server.pem'],
  ['file', '.ssh/known'],
  ['file', '.claude.json'],
  ['http', 'http://example.com/shop'],
  ['http', 'https://example.com/shop?said=hello'],
  ['http', 'https://example.com/shop?'],
  ['http', 'https://example.com/shop#hello'],
  ['http', 'https://ada:word@example.com/shop'],
  ['http', 'https://example.com:8443/shop'],
  ['http', `https://example.com/${'a'.repeat(121)}`],
  ['http', `https://${'a'.repeat(60)}.${'b'.repeat(60)}.example.com/`],
  ['http', 'https://localhost/shop'],
  ['http', 'https://127.0.0.1/shop'],
  ['http', 'https://2130706433/shop'],
  ['http', 'https://[::1]/shop'],
  ['http', 'https://169.254.169.254/latest'],
  ['http', 'https://printer/ink'],
  ['http', 'https://nas.local/disk'],
  ['http', 'https://metadata.google.internal/x'],
  ['http', 'https://metadata.google.internal./x'],
];

async function rig(mode: LeadMode) {
  const r = await timerRig();
  r.setMode(mode);
  const service = new WatchService({
    store: r.store,
    clock: r.time.clock,
    github: undefined,
    resolveFerret: async () => ({ kind: 'ferret', id: 'fy-lead' as never }),
    folderOf: r.folderOf,
    leadMode: r.leadMode,
    taskIsOwnedBy: async () => true,
    abort: () => undefined,
    started: () => undefined,
    changed: () => undefined,
    taskEnd: r.taskEnd,
  });
  return { ...r, service };
}

describe('what counts as a look', () => {
  for (const [kind, target] of LOOKS)
    test(`${kind} ${target}: a look`, () => expect(isLook(probeOf(kind, target), HOME)).toBe(true));
  for (const [kind, target] of NO_LOOKS)
    test(`${kind} ${target.slice(0, 60)}: not one`, () => expect(isLook(probeOf(kind, target), HOME)).toBe(false));

  test('a ferret whose own folder is a key store looks at nothing in it', () => {
    expect(isLook(watchOf('file', 'notes.txt'), '/home/ada/.ssh')).toBe(false);
  });

  test('a mode that runs anything unasked stays the reason; every other mode stands on the look, or on itself', () => {
    const file = watchOf('file', 'logs/shop.txt');
    expect(standsAlone('free', file, HOME)).toBe('free');
    for (const mode of ['ask', 'restart', 'unknown'] as const) {
      expect(standsAlone(mode, file, HOME)).toBe('look');
      expect(standsAlone(mode, watchOf('command', 'true'), HOME)).toBe(mode);
    }
  });
});

describe('the start', () => {
  for (const mode of ['ask', 'restart', 'unknown'] as const)
    test(`mode "${mode}": a file and a page begin at once, a command and what is no look wait`, async () => {
      const r = await rig(mode);
      const starts: [string, ReturnType<typeof watchOf>, boolean][] = [
        ['F1', watchOf('file', 'logs/shop.txt'), true],
        ['F2', watchOf('http', 'https://example.com/shop'), true],
        ['F3', watchOf('command', 'true'), false],
        ['F4', watchOf('file', '.env'), false],
        ['F5', watchOf('http', 'https://localhost/shop'), false],
      ];
      for (const [task, watch, begins] of starts) {
        const row = await r.service.start(FERRET, task, task, { spec: watch });
        expect([task, row.approval]).toEqual([task, begins ? 'approved' : 'pending']);
        // Only where a restart really helps is one named, and only for the command.
        expect(row.note).toBe(mode === 'restart' && task === 'F3' ? RESTART_HINT : undefined);
      }
    });

  test('the other bounds hold for a look: a task the person took from it stays barred, and a sixth waits', async () => {
    const r = await rig('ask');
    const look = watchOf('file', 'logs/shop.txt');
    for (const n of [1, 2, 3, 4, 5]) await r.service.start(FERRET, `q${String(n)}`, `F${String(n)}`, { spec: look });
    expect((await r.service.start(FERRET, 'q6', 'F6', { spec: look })).approval).toBe('pending');
    await r.service.stop({ kind: 'owner' }, 'F1');
    expect((await r.service.start(FERRET, 'q7', 'F1', { spec: look })).approval).toBe('pending');
  });

  test('a ferret opens five new pages a day with nobody asked, counted by address: stopping one gives no place back', async () => {
    const r = await rig('ask');
    const page = (n: number) => watchOf('http', `https://example.com/shop/${String(n)}`);
    let asked = 0;
    /** Starts it, says whether it began, and the ferret stops it again. */
    const began = async (n: number, by = r.service) => {
      asked += 1;
      const row = await by.start(FERRET, `q${String(asked)}`, 'F1', { spec: page(n) });
      await by.stop({ kind: 'ferret', ferret: 'fy-lead' } as never, 'F1');
      return row.approval === 'approved';
    };
    for (const n of [1, 2, 3, 4, 5]) expect(await began(n)).toBe(true);
    expect(await began(6)).toBe(false);
    r.time.advance(60 * 60 * 1000);
    expect(await began(6)).toBe(false);
    // One it had already takes no new place, however it is written; a file is no page.
    expect(await began(3)).toBe(true);
    const again = await r.service.start(FERRET, 'again', 'F2', {
      spec: watchOf('http', 'https://EXAMPLE.com:443/shop/3'),
    });
    expect(again.approval).toBe('approved');
    expect((await r.service.start(FERRET, 'file', 'F3', { spec: watchOf('file', 'logs/shop.txt') })).approval).toBe(
      'approved',
    );
    // A ferret that runs anything unasked opens what it likes.
    r.setMode('free');
    expect(await began(7)).toBe(true);
    r.setMode('ask');
    expect(await began(7)).toBe(false);
    r.time.advance(23 * 60 * 60 * 1000);
    expect(await began(6)).toBe(true);
  });

  test('what counts as one page is sent as one: a letter written another way is another address', async () => {
    const pages = new NewPages(() => T0);
    for (const n of [1, 2, 3, 4]) expect(pages.take('oak', `https://example.com/${String(n)}`)).toBe(true);
    expect(pages.take('oak', 'https://example.com/shop')).toBe(true);
    for (const other of ['https://example.com/%73hop', 'https://example.com/Shop', 'https://example.com/shop/'])
      expect(pages.take('oak', other)).toBe(false);
    // These lead to the counted address, and that one is what goes out.
    const sent: string[] = [];
    for (const same of ['https://EXAMPLE.com:443/shop', 'https://example.com/words/../shop']) {
      expect(pages.take('oak', same)).toBe(true);
      const web = async (url: string) => {
        sent.push(url);
        return { url, status: 200, headers: {}, body: new Uint8Array() };
      };
      const run = probeRunner({ spawn: {} as never, folder: '/w', confirm: async () => 'look', web });
      await run.run(approve(watchOf('http', same)), new AbortController().signal);
    }
    expect(sent).toEqual(['https://example.com/shop', 'https://example.com/shop']);
  });

  test('each ferret has its own five', () => {
    const pages = new NewPages(() => T0);
    for (const n of [1, 2, 3, 4, 5]) expect(pages.take('oak', `https://example.com/${String(n)}`)).toBe(true);
    expect(pages.take('oak', 'https://example.com/6')).toBe(false);
    expect(pages.take('elm', 'https://example.com/6')).toBe(true);
  });

  test('one a person turned away stays barred for a look too', async () => {
    const r = await rig('ask');
    await r.service.start(FERRET, 'q2', 'F2', { spec: watchOf('command', 'true') });
    await r.service.turnedAway('F2');
    await r.service.stop({ kind: 'ferret', ferret: 'fy-lead' } as never, 'F2');
    expect((await r.service.start(FERRET, 'q3', 'F2', { spec: watchOf('file', 'logs/shop.txt') })).approval).toBe(
      'pending',
    );
  });
});

describe('a watch that waited for his yes before a look began by itself', () => {
  /** As the build before left it: started by its ferret, nobody said yes, and its question stands on the agenda. */
  const waiting = async (watch: ReturnType<typeof watchOf>) => {
    const r = await rig('ask');
    await r.store.start('fy-lead', 'q1', {
      task: 'F1',
      spec: watch,
      stats: { checks: 0, wakes: 0, quietRun: 0, failuresInARow: 0, startedAt: new Date(T0).toISOString() },
      lead: 'fy-lead',
      creator: 'fy-lead',
      approvedDigest: null,
      approvedBy: null,
      startedAt: T0,
    } as never);
    const agenda = itemsRig();
    const read = async () => {
      const { approval, digest } = await r.service.show('F1');
      agenda.world.watches.set('F1', watchFacts({ task: 'F1', approval, digest, creator: 'fy-lead' }));
    };
    await read();
    await agenda.items.reconcile();
    agenda.world.startAlone = async task => {
      const began = await r.service.startAlone(task);
      await read();
      return began;
    };
    return { ...r, agenda };
  };
  const ended = { until };
  for (const [kind, target, window] of [
    ['http', 'https://example.com/shop', ended],
    ['file', 'logs/shop.txt', ended],
    ['http', 'https://example.com/shop', 'forever'],
    ['file', 'logs/shop.txt', 'forever'],
    ['command', 'true', 'forever'],
  ] as const)
    test(`${kind}, ${window === 'forever' ? 'no end' : 'with an end'}: its question stays open and nothing is read; his yes there starts it`, async () => {
      const r = await waiting({ ...watchOf(kind, target), window });
      for (let pass = 0; pass < 2; pass += 1) {
        await r.agenda.items.reconcile();
        await r.fire();
      }
      expect(r.agenda.itemsList().map(item => item.state)).toEqual(['open']);
      expect(r.ran).toEqual([]);
      const waits = await r.service.show('F1');
      expect([waits.approval, waits.spec.window]).toEqual(['pending', window]);
      const said = await r.service.approve(OWNER, 'yes', 'F1', { digest: waits.digest });
      expect([said.approval, said.spec.window]).toEqual(['approved', window]);
      // One with no end goes on past the days a ferret may take for itself.
      if (window === 'forever') r.time.advance(40 * 24 * 60 * 60 * 1000);
      else r.time.advance(60_000);
      await r.fire();
      expect(r.ran).toEqual(['F1']);
      expect((await r.service.show('F1')).state).toBe('active');
    });

  test('stopped by its ferret and started anew it is a new start, and begins by itself', async () => {
    const page = watchOf('http', 'https://example.com/shop');
    const r = await waiting(page);
    await r.service.stop({ kind: 'ferret', ferret: 'fy-lead' } as never, 'F1');
    expect((await r.service.start(FERRET, 'q2', 'F1', { spec: page })).approval).toBe('approved');
  });

  test('where its ferret runs any command unasked it begins as before', async () => {
    const r = await waiting(watchOf('http', 'https://example.com/shop'));
    r.setMode('free');
    expect(await r.service.startAlone('F1')).toBe(true);
  });
});

describe('a watch that began as a look, at each check', () => {
  const approvedOf = async (r: Awaited<ReturnType<typeof rig>>, task: string) => {
    const row = (await r.store.get(task))!;
    return {
      task,
      spec: row.spec,
      lead: row.lead,
      folder: r.folderOf()!,
      generation: row.generation,
      alone: true,
    } as never;
  };

  test('it goes on as a look while the mode asks or is not known, and as the ferret when it runs anything again', async () => {
    const r = await rig('ask');
    await r.service.start(FERRET, 'q1', 'F1', { spec: watchOf('file', 'logs/shop.txt') });
    const approved = await approvedOf(r, 'F1');
    for (const [mode, stands] of [
      ['ask', 'look'],
      ['unknown', 'look'],
      ['restart', 'look'],
      ['free', 'free'],
    ] as const) {
      r.setMode(mode);
      expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe(stands);
    }
    r.setAlive('waiting');
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe(false);
  });

  test('a secret file that began while the ferret ran anything is no look: once the mode asks, it is not read', async () => {
    const r = await rig('free');
    await r.service.start(FERRET, 'q1', 'F1', { spec: watchOf('file', '.env') });
    const approved = await approvedOf(r, 'F1');
    expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe('free');
    for (const mode of ['ask', 'restart', 'unknown'] as const) {
      r.setMode(mode);
      expect(await r.timer.stillApproved(approved, r.folderOf()!)).toBe(false);
    }
  });
});

describe('what a look reads', () => {
  const signal = new AbortController().signal;
  const noChild = {
    start: () => {
      throw new Error('a look starts no child');
    },
  } as never;
  const file = approve(watchOf('file', 'logs/shop.txt'));
  const page = approve(watchOf('http', 'https://example.com/shop'));

  const fileRun = async (real: string, stands: 'free' | 'look', base = '/w') => {
    const reads: string[] = [];
    const root = folderRoot('/w', {
      stat: async () => ({ kind: 'file', size: 10 }),
      read: async path => {
        reads.push(path);
        return 'fine';
      },
      real: async path => (path === '/w' ? base : real),
    });
    const run = probeRunner({ spawn: noChild, folder: '/w', root, confirm: async () => stands });
    return { status: (await run.run(file, signal)).observation.status, reads };
  };

  test('a file is judged by the name the disk gives it: a link to a secret, or out of the folder, is not read', async () => {
    expect(await fileRun('/w/logs/shop.txt', 'look')).toEqual({ status: 'ok', reads: ['/w/logs/shop.txt'] });
    expect(await fileRun('/w/.env', 'look')).toEqual({ status: 'error', reads: [] });
    expect(await fileRun('/w/.ssh/notes.txt', 'look')).toEqual({ status: 'error', reads: [] });
    expect(await fileRun('/elsewhere/shop.txt', 'look')).toEqual({ status: 'error', reads: [] });
    // The folder itself may be reached by a link: names are judged below where it really is. A look reads the very name that was judged.
    expect(await fileRun('/real/w/logs/today.txt', 'look', '/real/w')).toEqual({
      status: 'ok',
      reads: ['/real/w/logs/today.txt'],
    });
    // A ferret that runs anything unasked reads it as before.
    expect(await fileRun('/w/.env', 'free')).toEqual({ status: 'ok', reads: ['/w/logs/shop.txt'] });
  });

  test('a page goes through the guarded public reads, and never through a child', async () => {
    const asked: unknown[] = [];
    const run = probeRunner({
      spawn: noChild,
      folder: '/w',
      confirm: async () => 'look',
      web: async (url, limits) => {
        asked.push([url, limits.timeoutMs, limits.accept]);
        return { url, status: 503, headers: {}, body: new TextEncoder().encode('broken') };
      },
    });
    expect((await run.run(page, signal)).observation).toMatchObject({ status: 'ok', value: 503, text: 'broken' });
    expect(asked).toEqual([['https://example.com/shop', 5000, '*/*']]);
  });

  test('a page whose name leads into a private network is a failed check', async () => {
    const run = probeRunner({
      spawn: noChild,
      folder: '/w',
      confirm: async () => 'look',
      web: async () => {
        throw new Error('Public web example.com: not a public address.');
      },
    });
    expect((await run.run(page, signal)).observation.status).toBe('error');
  });

  test('no room on the machine for one more read is no check and no failed one', async () => {
    const run = probeRunner({
      spawn: noChild,
      folder: '/w',
      confirm: async () => 'look',
      web: async () => {
        throw new PublicWebBusyError('too many reads');
      },
    });
    const got = await run.run(page, signal);
    expect(got.noRoom).toBe(true);
    const r = await rig('ask');
    await r.service.start(FERRET, 'q1', 'F1', { spec: watchOf('http', 'https://example.com/shop') });
    r.script(() => got);
    r.time.advance(60_000);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
    expect((await r.store.get('F1'))?.stats).toMatchObject({ checks: 0, failuresInARow: 0 });
    // The next look of the timer tries again.
    await r.fire();
    expect(r.ran).toEqual(['F1', 'F1']);
  });

  test('no yes, a stop meanwhile, or a folder that cannot be read: nothing goes out', async () => {
    let reads = 0;
    const web = async (url: string) => {
      reads += 1;
      return { url, status: 200, headers: {}, body: new Uint8Array() };
    };
    const over = async (confirm: () => Promise<'look' | false>, at: AbortSignal, folder = '/w') => {
      const root = folder === '/w' ? folderRoot('/w') : ({ resolve: () => ({ ok: false, error: 'outside' }) } as never);
      return (await probeRunner({ spawn: noChild, folder, root, confirm, web }).run(page, at)).observation.status;
    };
    expect(await over(async () => false, signal)).toBe('error');
    const stopped = new AbortController();
    expect(await over(async () => (stopped.abort(), 'look'), stopped.signal)).toBe('error');
    expect(await over(async () => 'look', signal, 'gone')).toBe('error');
    expect(reads).toBe(0);
  });

  test('stopped while the page is read: what came is not kept', async () => {
    const stopped = new AbortController();
    const run = probeRunner({
      spawn: noChild,
      folder: '/w',
      confirm: async () => 'look',
      web: async url => {
        stopped.abort();
        return { url, status: 200, headers: {}, body: new Uint8Array() };
      },
    });
    expect((await run.run(page, stopped.signal)).observation.status).toBe('error');
  });

  test('a command never starts on a look', async () => {
    const run = probeRunner({ spawn: noChild, folder: '/w', confirm: async () => 'look' });
    expect((await run.run(approve(watchOf('command', 'true')), signal)).observation.status).toBe('error');
  });
});
