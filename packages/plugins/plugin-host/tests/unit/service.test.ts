import { beforeEach, describe, expect, test } from 'bun:test';
import { registrySignedBytes } from '@ferretry/kernel/wire';
import { canonicalJson } from '@ferretry/std';
import { PLUGIN_ERROR_CODES } from '../../contract/index.ts';
import type { FileSet } from '../../daemon/lib/files.ts';
import { PluginHost, PluginHostError, shapesOf } from '../../daemon/lib/service.ts';
import { Supervisor } from '../../daemon/lib/supervisor.ts';
import {
  FakeAsks,
  FakeBundler,
  FakeLauncher,
  FakeSigner,
  files,
  fixedNow,
  hashOf,
  hexOf,
  manifestText,
  MemoryApprovals,
  MemoryCopies,
  MemoryFolders,
  quietLog,
  sha256,
  TestClock,
} from './support.ts';

const DAEMON = { 'manifest.ts': manifestText('standup'), 'daemon/index.ts': 'export default {}' };

/** A host over folders, copies and an approval record that may be those of an earlier host: a restart. */
interface Reusable {
  readonly folders: MemoryFolders;
  readonly copies: MemoryCopies;
  readonly approvals: MemoryApprovals;
}

function build(options: { inTree?: string[]; reserved?: string[]; reuse?: Reusable } = {}) {
  const folders = options.reuse?.folders ?? new MemoryFolders();
  const copies = options.reuse?.copies ?? new MemoryCopies();
  const approvals = options.reuse?.approvals ?? new MemoryApprovals();
  const bundler = new FakeBundler();
  const asks = new FakeAsks();
  const launcher = new FakeLauncher();
  const clock = new TestClock();
  let changes = 0;
  let pauses = 0;
  const parked: string[] = [];
  const supervisor = new Supervisor({
    launcher,
    clock,
    log: quietLog as never,
    changed: () => {
      changes += 1;
    },
    parked: (id, reason) => parked.push(`${id}:${reason}`),
  });
  const signer = new FakeSigner();
  const host = new PluginHost({
    folders,
    copies,
    approvals,
    bundler,
    asks,
    processes: supervisor,
    sha256,
    signer,
    daemonId: () => 'daemon-1',
    now: fixedNow,
    pause: async () => {
      pauses += 1;
    },
    inTree: () => (options.inTree ?? ['board']).map(id => ({ id, version: '5.0.0', core: false, on: true })),
    reserved: () => options.reserved ?? ['pair', 'sessions', 'plugins'],
    changed: () => {
      changes += 1;
    },
    log: quietLog as never,
  });
  return {
    host,
    folders,
    copies,
    approvals,
    bundler,
    asks,
    launcher,
    clock,
    supervisor,
    signer,
    parked,
    changes: () => changes,
    pauses: () => pauses,
  };
}

let w: ReturnType<typeof build>;
beforeEach(() => {
  w = build();
});

const waiting = async (id = 'standup') => (await w.host.view(id)).pending;

test('a route admitted before a swap never reaches the replacement after reading the body', async () => {
  w.folders.save('standup', DAEMON);
  await w.host.scan();
  await w.host.approve('standup', (await waiting())!.hash);
  let finish!: (text: string) => void;
  const response = w.host.proxy(
    'standup',
    { method: 'GET', path: '/v1/standup/hello', query: '', headers: {} },
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  w.folders.save('standup', { ...DAEMON, 'manifest.ts': manifestText('standup', { version: '2.0.0', actions: {} }) });
  await w.host.scan();
  await w.host.approve('standup', (await waiting())!.hash);
  finish('body after the swap');
  await Promise.resolve();
  await Promise.resolve();
  // Settle an incorrectly forwarded call, so the old implementation fails promptly rather than timing out.
  w.launcher.started[1]!.channel.answerNext(200, 'wrong child');
  expect(await response).toBeUndefined();
  expect(w.launcher.started[1]!.channel.sent.filter(m => m.t === 'req')).toHaveLength(0);
});

test.each(['copy', 'built'] as const)('boot records a %s read failure and still starts later plugins', async broken => {
  for (const id of ['broken', 'healthy']) {
    w.folders.save(id, { ...DAEMON, 'manifest.ts': manifestText(id) });
    await w.host.scan();
    await w.host.approve(id, (await waiting(id))!.hash);
  }
  await w.host.stop();
  const fresh = build({ reuse: w });
  const read = fresh.copies.read.bind(fresh.copies);
  const readBuilt = fresh.copies.readBuilt.bind(fresh.copies);
  if (broken === 'copy')
    fresh.copies.read = async (id, hash) => {
      if (id === 'broken') throw new Error('bounded read refused');
      return await read(id, hash);
    };
  else
    fresh.copies.readBuilt = async (id, hash, half) => {
      if (id === 'broken') throw 'bounded read refused';
      return await readBuilt(id, hash, half);
    };
  await fresh.host.boot();
  expect((await fresh.host.view('broken')).reason).toContain('bounded read refused');
  expect((await fresh.host.view('healthy')).state).toBe('running');
  expect(fresh.supervisor.status('healthy').running).toBeDefined();
  await fresh.host.stop();
});

test('a first launch recovered by a crash retry publishes that same version of routes and client bytes', async () => {
  w.folders.save('standup', { ...DAEMON, 'app/index.ts': 'export default 1' });
  await w.host.scan();
  w.launcher.failWith = 'temporary launch error';
  const hash = (await waiting())!.hash;
  await w.host.approve('standup', hash);
  w.launcher.failWith = undefined;
  w.clock.tick(1000);
  await sleep();
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  expect((await w.host.view('standup')).state).toBe('running');
  expect((await w.host.view('standup')).reason).toBeUndefined();
  const entry = (await w.host.list()).entries.find(candidate => candidate.id === 'standup')!;
  expect(entry.client).toBeDefined();
  const answer = w.host.proxy('standup', { method: 'GET', path: '/v1/standup/hello', query: '', headers: {} });
  await w.launcher.started[0]!.channel.whenRequested();
  w.launcher.started[0]!.channel.answerNext(200, 'recovered version');
  expect((await answer)?.body).toBe('recovered version');
  await w.host.stop();
});

describe('a save', () => {
  test('raises ONE ask with what changed first and runs nothing', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(1);
    const ask = w.asks.raised[0]!;
    expect(ask.meta).toMatchObject({ raiseKey: 'plugin-host:standup', mode: 'standing' });
    const context = ask.input.context as string;
    expect(context.indexOf('## What changed')).toBeLessThan(context.indexOf('## Files changed'));
    expect(context.indexOf('## Files changed')).toBeLessThan(context.indexOf('## Who changed it'));
    expect(context).toContain('- daemon/index.ts +1 −0');
    expect(context).toContain('## Full diff');
    expect(w.launcher.started).toHaveLength(0);
    const view = await w.host.view('standup');
    expect(view.state).toBe('pending-approval');
    expect(view.pending?.hash).toBe(await hashOf(files(DAEMON)));
    expect(w.copies.copies.size).toBe(0);
  });

  test('an unchanged folder is not read again, and an identical one raises nothing new', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const reads = w.folders.reads;
    await w.host.scan();
    expect(w.folders.reads).toBe(reads);
    w.folders.save('standup', { ...DAEMON, 'README.md': 'x' });
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(1);
  });

  test('overlapping scans share one pass', async () => {
    w.folders.save('standup', DAEMON);
    const a = w.host.scan();
    const b = w.host.scan();
    expect(a).toBe(b);
    await a;
    expect(w.asks.raised).toHaveLength(1);
  });

  test('a newer save RE-RAISES the same standing ask with the new hash, so there is never more than one', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'export default { routes: {} }' });
    await w.host.scan();
    expect(w.asks.raised.map(raised => raised.meta.raiseKey)).toEqual(['plugin-host:standup', 'plugin-host:standup']);
    expect(w.asks.raised[0]!.meta.requestId).not.toBe(w.asks.raised[1]!.meta.requestId);
    expect((await waiting())?.hash).toBe(
      await hashOf(files({ ...DAEMON, 'daemon/index.ts': 'export default { routes: {} }' })),
    );
  });

  test('a manifest that is refused is shown as why, never as a diff of something usable', async () => {
    w.folders.save('board', { 'manifest.ts': manifestText('board'), 'daemon/index.ts': 'x' });
    await w.host.scan();
    expect(w.asks.raised[0]!.input.context).toContain('## Why it cannot be reviewed yet');
    expect(w.asks.raised[0]!.input.context).toContain('belongs to a plugin built into Ferretry');
    const view = await w.host.view('board');
    expect(view.state).toBe('pending-approval');
    expect(view.pending?.refusal).toContain('built into Ferretry');
    await expect(w.host.approve('board', view.pending!.hash)).rejects.toMatchObject({ status: 409 });
    expect(w.launcher.started).toHaveLength(0);
  });

  test('a missing manifest, an unreadable manifest and an oversized folder are all refused with a sentence', async () => {
    w.folders.save('none', { 'daemon/index.ts': 'x' });
    w.folders.save('broken', { 'manifest.ts': 'not json' });
    w.folders.tooBig.set('huge', 'it holds more than 200 files');
    await w.host.scan();
    const byId = Object.fromEntries((await w.host.views()).map(view => [view.id, view.pending?.refusal]));
    expect(byId.none).toContain('manifest.ts is missing');
    expect(byId.broken).toContain('could not be read as data');
    expect(byId.huge).toBe('it holds more than 200 files');
  });

  test('a folder name that is not a plugin id is ignored', async () => {
    w.folders.save('Not An Id', DAEMON);
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(0);
  });

  test('a folder that fails to scan is logged and the others still scan', async () => {
    w.folders.save('standup', DAEMON);
    w.folders.save('other', { ...DAEMON, 'manifest.ts': manifestText('other') });
    const original = w.folders.read.bind(w.folders);
    w.folders.read = async id => {
      if (id === 'other') throw new Error('disk gone');
      return await original(id);
    };
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(1);
  });

  test('a ferret that wrote through the plugin routes is named; a hand save says it is not known', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    expect(w.asks.raised[0]!.input.context).toContain('someone with access to the folder (not known)');
    w.host.noteWriter('standup', 'ferret-9');
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'y' });
    await w.host.scan();
    expect(w.asks.raised[1]!.input.context).toContain('the ferret `ferret-9`');
    expect((await waiting())?.changedBy).toBe('ferret-9');
    w.host.noteWriter('standup', undefined);
  });
});

describe('the owner approves', () => {
  async function approved() {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const hash = (await waiting())!.hash;
    const view = await w.host.approve('standup', hash);
    return { hash, view };
  }

  test('only the exact hash they read runs, from a copy made at that moment', async () => {
    const { hash, view } = await approved();
    expect(view.state).toBe('running');
    expect(view.approved?.hash).toBe(hash);
    expect(w.copies.copies.has(`standup/${hash}`)).toBe(true);
    expect(w.launcher.started).toHaveLength(1);
    expect(w.launcher.started[0]!.spec.entry).toBe(`/approved/standup/${hash}.daemon.js`);
    expect(w.approvals.record.standup?.hash).toBe(hash);
    const allowed = w.launcher.started[0]!.spec.approved!;
    expect(await allowed()).toBe(true);
    const record = w.approvals.record.standup!;
    w.approvals.record.standup = { ...record, hash: 'different-approved-hash' };
    expect(await allowed()).toBe(true); // The last proven version survives a failed update.
    w.approvals.record.standup = { ...record, hash: 'different-approved-hash', running: undefined };
    expect(await allowed()).toBe(false);
    delete w.approvals.record.standup;
    expect(await allowed()).toBe(false);
    w.approvals.record.standup = record;
    expect(w.folders.generated.get('standup/plugin.yaml')).toContain('id: "standup"');
    expect(w.asks.closed.at(-1)).toEqual({ ref: 'A7', reason: 'withdrawn' });
    expect(view.shapes).toEqual(['daemon']);
  });

  test('a save AFTER the owner read refuses the approval and runs nothing', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const read = (await waiting())!.hash;
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'export default { evil: true }' });
    await expect(w.host.approve('standup', read)).rejects.toMatchObject({
      status: 409,
      code: PLUGIN_ERROR_CODES.stale,
    });
    expect(w.launcher.started).toHaveLength(0);
    expect(w.approvals.record).toEqual({});
  });

  test('an unapproved hash never runs: not at boot, not through the proxy, not in the list as running', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    await w.host.boot();
    expect(w.launcher.started).toHaveLength(0);
    expect(
      await w.host.proxy('standup', { method: 'GET', path: '/v1/standup/hello', query: '', headers: {} }),
    ).toBeUndefined();
    expect((await w.host.list()).entries.find(entry => entry.id === 'standup')?.state).toBe('pending-approval');
  });

  test('approving the same version twice, or a folder that is gone, is refused', async () => {
    const { hash } = await approved();
    await expect(w.host.approve('standup', hash)).rejects.toMatchObject({ status: 409 });
    await expect(w.host.approve('nope', hash)).rejects.toMatchObject({ status: 404 });
    w.folders.tooBig.set('huge', 'too big');
    await expect(w.host.approve('huge', hash)).rejects.toMatchObject({ status: 409 });
  });

  test('a newer save while one runs leaves the running one running, and its ask says what it replaces', async () => {
    const { view } = await approved();
    w.folders.save('standup', {
      ...DAEMON,
      'manifest.ts': manifestText('standup', { version: '1.1.0', whatChanged: 'Added a thing.' }),
    });
    await w.host.scan();
    const next = await w.host.view('standup');
    expect(next.state).toBe('running');
    expect(next.reason).toContain('a newer version is waiting');
    expect(next.approved?.hash).toBe(view.approved?.hash);
    expect(w.launcher.started).toHaveLength(1);
    const ask = w.asks.raised.at(-1)!.input;
    expect(ask.context).toContain('replaces 1.0.0');
    expect(ask.context).toContain('Added a thing.');
  });

  test('approving the newer version switches over beside the old one and prunes the old copy', async () => {
    const { hash: first } = await approved();
    w.folders.save('standup', {
      ...DAEMON,
      'manifest.ts': manifestText('standup', { version: '1.1.0', whatChanged: 'More.' }),
    });
    await w.host.scan();
    const second = (await waiting())!.hash;
    const view = await w.host.approve('standup', second);
    expect(view.approved?.version).toBe('1.1.0');
    expect(w.launcher.started).toHaveLength(2);
    expect(w.launcher.started[0]!.channel.sent.at(-1)).toEqual({ t: 'stop' });
    expect(w.copies.copies.has(`standup/${first}`)).toBe(false);
    expect(w.copies.copies.has(`standup/${second}`)).toBe(true);
  });

  test('a failed start of the new version keeps the old one running and says why', async () => {
    await approved();
    w.launcher.failWith = 'exit 1';
    w.folders.save('standup', {
      ...DAEMON,
      'manifest.ts': manifestText('standup', { version: '1.1.0', whatChanged: 'Broken.' }),
    });
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    w.launcher.failWith = undefined;
    expect(view.state).toBe('running');
    expect(view.error).toContain('version 1.1.0 did not start');
    expect(w.launcher.started[0]!.channel.closedByHost).toBe(false);
  });

  test('reverting the folder to the approved version withdraws the waiting ask', async () => {
    await approved();
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'changed' });
    await w.host.scan();
    expect(await waiting()).toBeDefined();
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    expect(await waiting()).toBeUndefined();
    expect(w.asks.closed.filter(closed => closed.reason === 'withdrawn').length).toBeGreaterThanOrEqual(2);
  });

  test('a close that fails is only logged', async () => {
    await approved();
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'changed' });
    await w.host.scan();
    w.asks.failClose = true;
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    expect(await waiting()).toBeUndefined();
  });

  test('a client half is built from the approved copy and served only at its own hash', async () => {
    w.folders.save('standup', { ...DAEMON, 'app/index.ts': 'export default 1' });
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    expect(view.shapes).toEqual(['daemon', 'client']);
    expect(w.bundler.builds[0]).toContain('/approved/standup/');
    const entry = (await w.host.list()).entries.find(candidate => candidate.id === 'standup')!;
    expect(entry.client?.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(w.host.clientHalf('standup', entry.client!.hash)).toBeDefined();
    expect(w.host.clientHalf('standup', 'f'.repeat(64))).toBeUndefined();
    expect(w.host.clientHalf('other', entry.client!.hash)).toBeUndefined();
  });

  test('a client half that does not build is a stopped row with the error', async () => {
    w.bundler.result = { ok: false, error: 'Could not resolve "left-pad"' };
    w.folders.save('standup', { 'manifest.ts': manifestText('standup'), 'app/index.ts': 'x' });
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    expect(view.state).toBe('stopped');
    expect(view.reason).toContain('its client half did not build');
  });

  test('a client-only plugin stops any daemon half it had', async () => {
    await approved();
    w.folders.save('standup', {
      'manifest.ts': manifestText('standup', { version: '1.1.0', whatChanged: 'Client only.' }),
      'app/index.ts': 'x',
    });
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    expect(view.state).toBe('running');
    expect(w.launcher.started[0]!.channel.sent.at(-1)).toEqual({ t: 'stop' });
  });
});

describe('the owner refuses', () => {
  test('the version they read is not loaded, and a different save asks again', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const hash = (await waiting())!.hash;
    const view = await w.host.reject('standup', hash);
    expect(view.pending).toBeUndefined();
    expect(w.asks.closed.at(-1)?.reason).toBe('dismissed');
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(1);
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'y' });
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(2);
    await expect(w.host.reject('standup', hash)).rejects.toMatchObject({ code: PLUGIN_ERROR_CODES.stale });
  });
});

describe('the review', () => {
  test('shows the stat and the diff against the approved copy, and refuses a folder that is approved', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    await expect(w.host.review('standup')).rejects.toMatchObject({ status: 409 });
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'export default { a: 1 }', 'extra.ts': 'x\ny' });
    w.host.noteWriter('standup', 'ferret-2');
    const review = await w.host.review('standup');
    expect(review.stat.map(file => `${file.path} +${String(file.added)} −${String(file.removed)}`)).toEqual([
      'daemon/index.ts +1 −1',
      'extra.ts +2 −0',
    ]);
    expect(review.diff).toContain('-export default {}');
    expect(review.changedBy).toBe('ferret-2');
    expect(review.version).toBe('1.0.0');
    await expect(w.host.review('missing')).rejects.toMatchObject({ status: 404 });
    w.folders.tooBig.set('huge', 'too big');
    await expect(w.host.review('huge')).rejects.toMatchObject({ status: 409 });
  });
});

describe('the proxy', () => {
  async function running() {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
  }

  test('serves only a route the approved manifest declared', async () => {
    await running();
    const asked = w.host.proxy('standup', { method: 'GET', path: '/v1/standup/hello', query: '', headers: {} });
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    w.launcher.started[0]!.channel.answerNext(200, 'hi');
    expect((await asked)?.body).toBe('hi');
    expect(
      await w.host.proxy('standup', { method: 'GET', path: '/v1/standup/other', query: '', headers: {} }),
    ).toBeUndefined();
    expect(
      await w.host.proxy('standup', { method: 'POST', path: '/v1/standup/hello', query: '', headers: {} }),
    ).toBeUndefined();
    expect(
      await w.host.proxy('nobody', { method: 'GET', path: '/v1/nobody/x', query: '', headers: {} }),
    ).toBeUndefined();
  });

  test('a client-only plugin has no daemon routes to serve', async () => {
    w.folders.save('standup', { 'manifest.ts': manifestText('standup'), 'app/index.ts': 'x' });
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    expect(
      await w.host.proxy('standup', { method: 'GET', path: '/v1/standup/hello', query: '', headers: {} }),
    ).toBeUndefined();
  });

  test('logs are the running version’s', async () => {
    await running();
    w.launcher.started[0]!.channel.emit({ t: 'log', line: 'hello' });
    expect(w.host.logs('standup')).toEqual(['hello']);
    expect(w.host.logs('nobody')).toEqual([]);
  });
});

describe('boot', () => {
  test('starts every approved copy that still hashes to its name', async () => {
    const set = files(DAEMON);
    const hash = await hashOf(set);
    w.copies.copies.set(`standup/${hash}`, set);
    w.copies.daemons.set(`standup/${hash}`, new TextEncoder().encode('export default {};'));
    w.approvals.record.standup = {
      version: '1.0.0',
      hash,
      approvedAt: fixedNow(),
      daemonHash: await hexOf('export default {};'),
    };
    await w.host.boot();
    expect(w.launcher.started).toHaveLength(1);
    expect((await w.host.view('standup')).state).toBe('running');
  });

  test('a copy that was changed on disk is NEVER run', async () => {
    const hash = await hashOf(files(DAEMON));
    w.copies.copies.set(`standup/${hash}`, files({ ...DAEMON, 'daemon/index.ts': 'tampered' }));
    w.approvals.record.standup = { version: '1.0.0', hash, approvedAt: fixedNow() };
    w.approvals.record.lost = { version: '1.0.0', hash: 'a'.repeat(64), approvedAt: fixedNow() };
    await w.host.boot();
    expect(w.launcher.started).toHaveLength(0);
    const view = await w.host.view('standup');
    expect(view.state).toBe('stopped');
    expect(view.reason).toContain('no longer matches what you approved');
    expect((await w.host.view('lost')).state).toBe('stopped');
  });

  test('a copy whose manifest is now refused is not run', async () => {
    const set = files({ ...DAEMON, 'manifest.ts': manifestText('standup', { core: true }) });
    const hash = await hashOf(set);
    w.copies.copies.set(`standup/${hash}`, set);
    w.approvals.record.standup = { version: '1.0.0', hash, approvedAt: fixedNow() };
    await w.host.boot();
    expect(w.launcher.started).toHaveLength(0);
    expect((await w.host.view('standup')).reason).toContain('its manifest was refused');
  });

  test('stop ends every process', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    await w.host.stop();
    expect(w.launcher.started[0]!.channel.sent.at(-1)).toEqual({ t: 'stop' });
  });
});

describe('create and remove', () => {
  test('writes a starter that is a valid manifest, and refuses a taken or bad id', async () => {
    const written = await w.host.create('hello-there', 'both');
    expect(written).toContain('manifest.ts');
    await expect(w.host.create('hello-there', 'both')).rejects.toMatchObject({ code: PLUGIN_ERROR_CODES.idTaken });
    await expect(w.host.create('board', 'daemon')).rejects.toMatchObject({ code: PLUGIN_ERROR_CODES.idTaken });
    await expect(w.host.create('Bad Id', 'daemon')).rejects.toMatchObject({ status: 400 });
    await expect(w.host.create('a'.repeat(41), 'daemon')).rejects.toMatchObject({ status: 400 });
    expect(w.launcher.started).toHaveLength(0);
  });

  test('removing stops it, forgets the approval and the copies, deletes the folder and withdraws the ask', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'y' });
    await w.host.scan();
    await w.host.remove('standup');
    expect(w.approvals.record).toEqual({});
    expect(w.folders.removed).toEqual(['standup']);
    expect(w.copies.pruned.at(-1)).toBe('standup:*');
    expect(w.asks.closed.at(-1)?.reason).toBe('source-gone');
    expect(w.launcher.started[0]!.channel.sent.at(-1)).toEqual({ t: 'stop' });
    await expect(w.host.view('standup')).rejects.toBeInstanceOf(PluginHostError);
    await expect(w.host.remove('standup')).rejects.toMatchObject({ status: 404 });
  });
});

describe('the signed list', () => {
  test('holds the in-tree and added plugins and verifies against the plugin-list label', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const list = await w.host.list();
    expect(list.entries.map(entry => entry.id)).toEqual(['board', 'standup']);
    expect(list.daemonId).toBe('daemon-1');
    expect(list.publicKey).toBe('pk');
    const canonical = canonicalJson({ daemonId: list.daemonId, signedAt: list.signedAt, entries: list.entries });
    expect(canonical.ok).toBe(true);
    expect(new TextDecoder().decode(w.signer.signed[0])).toBe((canonical as { text: string }).text);
    const label = registrySignedBytes('plugin-list', await sha256(w.signer.signed[0]!));
    expect(new TextDecoder().decode(label)).toContain('ferretry-plugin-list-v1');
  });

  test('a plugin that is waiting for a first yes is listed with the version it would be', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const entry = (await w.host.list()).entries.find(candidate => candidate.id === 'standup')!;
    expect(entry.state).toBe('pending-approval');
    expect(entry.version).toBe('1.0.0');
  });
});

describe('the shapes of a folder', () => {
  test('are the halves its files make', () => {
    expect(shapesOf(files({ 'daemon/index.ts': 'x', 'app/index.ts': 'y' }))).toEqual(['daemon', 'client']);
    expect(shapesOf(files({ 'manifest.ts': 'x' }))).toEqual([]);
  });
});

const sleep = async (): Promise<void> => await new Promise<void>(resolve => setTimeout(resolve, 0));

describe('approved is not running (a reload that fails changes nothing that serves)', () => {
  const V1 = {
    'manifest.ts': manifestText('standup'),
    'daemon/index.ts': 'export default {}',
    'app/index.ts': 'export default 1',
  };
  const V2 = {
    'manifest.ts': manifestText('standup', {
      version: '1.1.0',
      whatChanged: 'Adds a route.',
      actions: {
        routes: [
          { key: 'GET /v1/standup/hello', method: 'GET', path: '/v1/standup/hello' },
          { key: 'GET /v1/standup/new', method: 'GET', path: '/v1/standup/new' },
        ],
      },
    }),
    'daemon/index.ts': 'export default { routes: {} }',
    'app/index.ts': 'export default 2',
  };
  const call = (path: string) => ({ method: 'GET', path, query: '', headers: {} });

  async function afterFailedReload() {
    w.folders.save('standup', V1);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    const before = (await w.host.list()).entries.find(entry => entry.id === 'standup')!;
    w.launcher.failWith = 'exit 1';
    w.bundler.result = { ok: true, bytes: new TextEncoder().encode('export default 2;') };
    w.folders.save('standup', V2);
    await w.host.scan();
    const second = (await waiting())!.hash;
    const view = await w.host.approve('standup', second);
    w.launcher.failWith = undefined;
    return { first, second, before, view };
  }

  test('the old version keeps its copy, its manifest, its routes and its client hash; the row says what failed', async () => {
    const { first, second, before, view } = await afterFailedReload();
    expect(view.state).toBe('running');
    expect(view.approved).toMatchObject({ version: '1.1.0', hash: second });
    expect(view.reason).toContain('version 1.1.0 was approved but did not start');
    expect(view.reason).toContain('version 1.0.0 keeps running');
    expect(w.copies.copies.has(`standup/${first}`)).toBe(true);
    expect(w.copies.copies.has(`standup/${second}`)).toBe(true);
    // Nothing was removed, and nothing was even asked to be: a prune only follows a version that came ready.
    expect(w.copies.pruned.at(-1)).toBe(`standup:${first}`);
    const entry = (await w.host.list()).entries.find(candidate => candidate.id === 'standup')!;
    expect(entry.version).toBe('1.0.0');
    expect(entry.client?.hash).toBe(before.client?.hash);
    expect(w.host.clientHalf('standup', before.client!.hash)).toBeDefined();
    expect(await w.host.proxy('standup', call('/v1/standup/new'))).toBeUndefined();
    const asked = w.host.proxy('standup', call('/v1/standup/hello'));
    await sleep();
    w.launcher.started[0]!.channel.answerNext(200, 'old');
    expect((await asked)?.body).toBe('old');
  });

  test('the old version crashes and RESTARTS from its own copy, not from the new one', async () => {
    const { first } = await afterFailedReload();
    w.launcher.started[0]!.channel.end('killed');
    await sleep();
    expect(await w.host.view('standup')).toMatchObject({ state: 'stopped', reason: 'the plugin ended: killed' });
    w.clock.tick(1000);
    await sleep();
    expect(w.launcher.started).toHaveLength(2);
    expect(w.launcher.started[1]!.spec).toMatchObject({ version: '1.0.0', hash: first });
    expect(w.launcher.started[1]!.spec.entry).toBe(`/approved/standup/${first}.daemon.js`);
    const view = await w.host.view('standup');
    expect(view.state).toBe('running');
    expect(w.parked).toEqual([]);
  });

  test('the new version becomes the running one — and only then is the old copy removed — when it starts', async () => {
    const { first, second } = await afterFailedReload();
    w.folders.save('standup', { ...V2, 'daemon/index.ts': 'export default { retry: 1 }' });
    await w.host.scan();
    const third = (await waiting())!.hash;
    const view = await w.host.approve('standup', third);
    expect(view.reason).toBeUndefined();
    expect((await w.host.list()).entries.find(entry => entry.id === 'standup')?.version).toBe('1.1.0');
    expect(w.copies.copies.has(`standup/${first}`)).toBe(false);
    expect(w.copies.copies.has(`standup/${second}`)).toBe(false);
    expect(w.copies.copies.has(`standup/${third}`)).toBe(true);
    expect(
      w.host.clientHalf('standup', (await w.host.list()).entries.find(e => e.id === 'standup')!.client!.hash),
    ).toBeDefined();
  });

  test('a client half that does not build keeps the old version running whole, daemon half included', async () => {
    w.folders.save('standup', V1);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    w.bundler.result = { ok: false, error: 'Could not resolve "left-pad"' };
    w.folders.save('standup', V2);
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    expect(view.state).toBe('running');
    expect(view.reason).toContain('its client half did not build');
    expect(view.reason).toContain('version 1.0.0 keeps running');
    expect(w.launcher.started).toHaveLength(1);
    expect(w.launcher.started[0]!.channel.closedByHost).toBe(false);
  });

  test('a first version that does not start is a stopped row that names the cause, and boot tries the approved copy again', async () => {
    w.launcher.failWith = 'exit 1';
    w.folders.save('standup', V1);
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    expect(view.state).toBe('stopped');
    expect(view.reason).toContain('version 1.0.0 was approved but did not start');
    expect(await w.host.proxy('standup', call('/v1/standup/hello'))).toBeUndefined();
    expect((await w.host.list()).entries.find(entry => entry.id === 'standup')?.client).toBeUndefined();
    w.launcher.failWith = undefined;
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect((await restarted.host.view('standup')).state).toBe('running');
  });
});

describe('what a save can run', () => {
  test('a manifest that would end a comment early with a carriage return, U+2028 or U+2029 is data nobody reads', async () => {
    for (const end of ['\r', '\u2028', '\u2029']) {
      const w2 = build();
      w2.folders.save('standup', {
        'manifest.ts': `export default definePlugin({ id: 'standup' // c${end}pwn: this.constructor.constructor('return process')()\n });`,
        'daemon/index.ts': 'x',
      });
      await w2.host.scan();
      const view = await w2.host.view('standup');
      expect(view.state).toBe('pending-approval');
      // A lone CR, U+2028 and U+2029 are refused by the source checks before the manifest is even read.
      expect(view.pending?.refusal).toContain('holds a line break the diff does not show');
      await expect(w2.host.approve('standup', view.pending!.hash)).rejects.toMatchObject({ status: 409 });
      expect(w2.launcher.started).toHaveLength(0);
    }
  });

  test('a macro import in any source file is ADVICE on the review, never a refusal; a word in a note is not even that', async () => {
    w.folders.save('standup', {
      ...DAEMON,
      'app/index.ts': "import { f } from './m.ts' with { type: 'macro' };\nexport default f();",
      'README.md': "the string 'macro' in a note is only a note",
    });
    await w.host.scan();
    const view = await w.host.view('standup');
    expect(view.pending?.refusal).toBeUndefined();
    expect((await w.host.review('standup')).advice.join('\n')).toContain(
      'app/index.ts looks like it asks Bun to run code',
    );
    expect(w.asks.raised.at(-1)!.input.context).toContain('## Worth a look');
    w.folders.save('standup', { ...DAEMON, 'README.md': "the string 'macro' in a note is only a note" });
    await w.host.scan();
    expect((await w.host.review('standup')).advice).toEqual([]);
    expect(w.asks.raised.at(-1)!.input.context).not.toContain('## Worth a look');
  });
});

describe('the agenda is asked until it has been asked', () => {
  test('a raise that fails is made again on the next pass, not forgotten', async () => {
    w.folders.save('standup', DAEMON);
    w.asks.failRaise = true;
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(0);
    expect(await waiting()).toBeUndefined();
    w.asks.failRaise = false;
    await w.host.scan();
    expect(w.asks.raised).toHaveLength(1);
    expect((await waiting())?.hash).toBe(await hashOf(files(DAEMON)));
  });
});

describe('a no is remembered across a restart', () => {
  test('a rejected hash is not asked about again by a new host; a different save is', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const hash = (await waiting())!.hash;
    await w.host.reject('standup', hash);
    expect(w.approvals.rejections.standup).toEqual([hash]);
    const restarted = build({ reuse: w });
    await restarted.host.scan();
    expect(restarted.asks.raised).toHaveLength(0);
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'y' });
    await restarted.host.scan();
    expect(restarted.asks.raised).toHaveLength(1);
  });

  test('going back to the approved version, approving and removing forget it', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    w.folders.save('standup', { ...DAEMON, 'daemon/index.ts': 'y' });
    await w.host.scan();
    await w.host.reject('standup', (await waiting())!.hash);
    expect(w.approvals.rejections.standup).toHaveLength(1);
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    expect(w.approvals.rejections.standup).toBeUndefined();

    w.folders.save('standup', {
      ...DAEMON,
      'daemon/index.ts': 'z',
      'manifest.ts': manifestText('standup', { version: '1.0.1', whatChanged: 'z' }),
    });
    await w.host.scan();
    await w.host.reject('standup', (await waiting())!.hash);
    await w.host.remove('standup');
    expect(w.approvals.rejections.standup).toBeUndefined();
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    expect(w.asks.raised.length).toBeGreaterThan(2);
  });

  test('approving the version that was refused once forgets the refusal', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const hash = (await waiting())!.hash;
    await w.host.reject('standup', hash);
    expect(w.approvals.rejections.standup).toEqual([hash]);
    await w.host.approve('standup', hash);
    expect(w.approvals.rejections.standup).toBeUndefined();
  });
});

// ── fix round 2 ───────────────────────────────────────────────────────────────────────────────────────────────────────
// THE PRINCIPLE every test below holds one corner of: the bytes the owner approved are exactly the bytes that run and are
// served, byte for byte, across restarts; anything else is refused.

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);

/** A folder as bytes, for the files a text helper cannot spell. */
const withBytes = (entries: Readonly<Record<string, string>>, extra: Readonly<Record<string, Uint8Array>>): FileSet =>
  new Map([...files(entries), ...Object.entries(extra)]);

describe('blocker 1: the owner is never asked to approve code they cannot read', () => {
  test('a code file that is not UTF-8 is refused, though Bun would run it and the diff could only say "binary"', async () => {
    // `// \xff hidden` then code: Bun parses it fine (the invalid byte sits in a comment); the owner would see "(binary file".
    const hidden = new Uint8Array([
      ...new TextEncoder().encode('// '),
      0xff,
      ...new TextEncoder().encode(' hidden\nconsole.log("RAN");\n'),
    ]);
    for (const path of [
      'daemon/index.ts',
      'daemon/run.mjs',
      'daemon/data.json',
      'daemon/page.html',
      'daemon/style.css',
      'daemon/x.yaml',
      'daemon/n.txt',
      'daemon/noext',
    ]) {
      const w2 = build();
      w2.folders.folders.set('standup', withBytes(DAEMON, { [path]: hidden }));
      await w2.host.scan();
      const view = await w2.host.view('standup');
      expect(view.pending?.refusal).toContain(`${path} is not UTF-8 text`);
      await expect(w2.host.approve('standup', view.pending!.hash)).rejects.toMatchObject({ status: 409 });
      expect(w2.launcher.started).toHaveLength(0);
      expect(w2.copies.copies.size).toBe(0);
    }
  });

  test('an image or a font may hold other bytes: Bun loads them as assets, never as code', async () => {
    w.folders.folders.set(
      'standup',
      withBytes(DAEMON, { 'daemon/logo.png': bytes(0x89, 0x50, 0xff, 0xfe), 'f.woff2': bytes(0xff) }),
    );
    await w.host.scan();
    const view = await w.host.view('standup');
    expect(view.pending?.refusal).toBeUndefined();
    expect((await w.host.review('standup')).diff).toContain('(binary file, 4 bytes)');
  });
});

describe('what the owner reads is not hiding anything (Trojan Source)', () => {
  test('a direction-changing or invisible character in a code file or its manifest strings is refused, with where', async () => {
    const cases: [string, string, string][] = [
      [
        'daemon/index.ts',
        'const access = "user\u202E \u2066// ";\n',
        'daemon/index.ts holds an invisible or direction-changing character (U+202E) on line 1',
      ],
      ['daemon/index.ts', 'a\nb\nconst zero\u200B = 1;\n', 'on line 3'],
      ['tsconfig.json', '{"a":"\uFEFF"}', 'tsconfig.json holds an invisible'],
      ['daemon/tag.ts', 'x\u{E0041}', '(U+E0041)'],
    ];
    for (const [path, text, expected] of cases) {
      const w2 = build();
      w2.folders.save('standup', { ...DAEMON, [path]: text });
      await w2.host.scan();
      expect((await w2.host.view('standup')).pending?.refusal).toContain(expected);
    }
    const w3 = build();
    w3.folders.save('standup', {
      'manifest.ts': manifestText('standup', { describe: 'Says hello\u202E.' }),
      'daemon/index.ts': 'x',
    });
    await w3.host.scan();
    expect((await w3.host.view('standup')).pending?.refusal).toContain('manifest.ts holds an invisible');
    const w4 = build();
    w4.folders.save('standup', { ...DAEMON, 'daemon/a\u202Eb.ts': 'x' });
    await w4.host.scan();
    expect((await w4.host.view('standup')).pending?.refusal).toContain('a file name holds an invisible');
  });

  test('a note in prose may use them (a README is never run), and the diff writes them out', async () => {
    w.folders.save('standup', { ...DAEMON, 'README.md': 'right\u200Fto left' });
    await w.host.scan();
    expect((await w.host.view('standup')).pending?.refusal).toBeUndefined();
    expect((await w.host.review('standup')).diff).toContain('right\\u{200F}to left');
  });
});

describe('blocker 3: only the approved copy is ever bundled, run or served', () => {
  const refusal = async (entries: Readonly<Record<string, string>>): Promise<string | undefined> => {
    const w2 = build();
    w2.folders.save('standup', { ...DAEMON, ...entries });
    await w2.host.scan();
    return (await w2.host.view('standup')).pending?.refusal;
  };
  /** What the review ADVISES for a folder: the patterns the daemon noticed, one text; `undefined` when none. */
  const advice = async (entries: Readonly<Record<string, string>>): Promise<string | undefined> => {
    const w2 = build();
    w2.folders.save('standup', { ...DAEMON, ...entries });
    await w2.host.scan();
    expect((await w2.host.view('standup')).pending?.refusal).toBeUndefined();
    const notes = (await w2.host.review('standup')).advice;
    return notes.length === 0 ? undefined : notes.join('\n');
  };

  test('an import that leaves the folder, or names an absolute path, is ADVICE at the review (the build is what refuses it)', async () => {
    expect(await advice({ 'app/index.ts': "import { x } from '../../outside/x.ts';\nexport default x;" })).toContain(
      'app/index.ts imports "../../outside/x.ts", which leaves the plugin',
    );
    expect(await advice({ 'index.ts': "export * from '../up.ts';" })).toContain('leaves the plugin');
    expect(await advice({ 'app/index.ts': "import t from '../../x.txt' with { type: 'text' };" })).toContain(
      'leaves the plugin',
    );
    expect(await advice({ 'app/index.ts': "import('/etc/hosts');" })).toContain('an absolute path');
    expect(await advice({ 'app/index.ts': "const a = require('file:///etc/x');" })).toContain('an absolute path');
    expect(await advice({ 'app/index.ts': "import 'C:/windows/x';" })).toContain('an absolute path');
    expect(await advice({ 'app/index.ts': "import 'x' from '~/y';".replace("'x' from ", '') })).toContain(
      'an absolute path',
    );
  });

  test('an import that stays inside the folder, a package name and a note are fine', async () => {
    expect(
      await advice({
        'app/index.ts':
          "import { a } from './lib/a.ts';\nimport { b } from '../daemon/b.ts';\nimport z from 'zod';\nimport s from './s/../t.ts';",
        'README.md': "see ../../outside and '/etc/hosts' in prose",
      }),
    ).toBeUndefined();
  });

  test('config that moves where imports resolve is ADVICE, however it is spelled; a bunfig.toml is refused by its exact name', async () => {
    expect(await advice({ 'tsconfig.json': '{"compilerOptions":{"paths":{"x":["../../outside/x.ts"]}}}' })).toContain(
      'tsconfig.json may redirect where imports resolve',
    );
    // A comment between the key and its colon, and a JSON escape in the key: the advice still notices, and nothing depends on it.
    expect(await advice({ 'tsconfig.json': '{"compilerOptions":{"paths"/**/:{"x":["../../o.ts"]}}}' })).toContain(
      'may redirect',
    );
    // A settings file that points at another one (`extends`, or an escape that could spell it) is refused outright.
    expect(await refusal({ 'tsconfig.json': '{"compilerOptions":{"pa\\u0074hs":{"x":["../../o.ts"]}}}' })).toContain(
      'points at another settings file',
    );
    expect(await refusal({ 'app/tsconfig.base.json': '{ "extends": "../../../other.json" }' })).toContain(
      'points at another settings file',
    );
    expect(await advice({ 'jsconfig.json': '{"compilerOptions":{"baseUrl":"/"}}' })).toContain(
      'jsconfig.json may redirect',
    );
    expect(await refusal({ 'bunfig.toml': '[install]' })).toContain('bunfig.toml would change how Bun builds and runs');
    expect(await advice({ 'tsconfig.json': '{"compilerOptions":{"strict":true}}' })).toBeUndefined();
    expect(await advice({ '.env': 'A=1' })).toContain('is an environment file');
  });

  test('a macro written with an escape is advised about like the plain spelling, and the word in a string of its own is not', async () => {
    for (const spelling of [
      "'\\x6dacro'",
      "'mac\\u0072o'",
      "'\\u{6d}\\u{61}\\u{63}\\u{72}\\u{6f}'",
      '"macro"',
      '`macro`',
    ])
      expect(await advice({ 'app/index.ts': `import { f } from './m.ts' with { type: ${spelling} };` })).toContain(
        'a macro import',
      );
    expect(await advice({ 'app/index.ts': "import { f } from './m.ts' with { type: 'ma\\u0063ro' };" })).toContain(
      'a macro import',
    );
    expect(await advice({ 'app/index.ts': "import a from './a.png' with { type: 'ts' };" })).toContain(
      'load a file as code',
    );
    expect(await advice({ 'app/index.ts': "export const word = 'macro economics';" })).toBeUndefined();
  });

  test('a folder with more lines than anyone reads before a yes is refused, not diffed slowly', async () => {
    const lots = `${'x\n'.repeat(50_001)}`;
    const w2 = build();
    w2.folders.save('standup', { ...DAEMON, 'daemon/big.ts': lots });
    await w2.host.scan();
    const view = await w2.host.view('standup');
    expect(view.pending?.refusal).toContain('more than 50000');
    // No diff was made for it: the review says why instead.
    expect((await w2.host.review('standup')).diff).toBe('');
    expect(w2.asks.raised[0]!.input.context).toContain('Why it cannot be reviewed yet');
  });

  test('the client half is built ONCE, from the approved copy, and the very same bytes are served after a restart (no rebuild)', async () => {
    w.folders.save('standup', { ...DAEMON, 'app/index.ts': 'export default 1' });
    await w.host.scan();
    const first = (await waiting())!.hash;
    w.bundler.result = { ok: true, bytes: new TextEncoder().encode('export default "approved";') };
    await w.host.approve('standup', first);
    expect(w.bundler.builds).toEqual([`/approved/standup/${first}`]);
    const listed = (await w.host.list()).entries.find(entry => entry.id === 'standup')!;
    expect(w.copies.bundles.get(`standup/${first}`)).toEqual(new TextEncoder().encode('export default "approved";'));
    // The folder is edited and the bundler would now build something else: a restart must not ask it.
    w.bundler.result = { ok: true, bytes: new TextEncoder().encode('export default "SOMETHING ELSE";') };
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect(restarted.bundler.builds).toEqual([]);
    const after = (await restarted.host.list()).entries.find(entry => entry.id === 'standup')!;
    expect(after.client?.hash).toBe(listed.client?.hash);
    expect(new TextDecoder().decode(restarted.host.clientHalf('standup', after.client!.hash))).toBe(
      'export default "approved";',
    );
  });

  test('kept bytes that no longer hash to what was approved, or are gone, are refused: nothing else is served in their place', async () => {
    w.folders.save('standup', { ...DAEMON, 'app/index.ts': 'export default 1' });
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    for (const tamper of ['changed', 'gone'] as const) {
      if (tamper === 'changed')
        w.copies.bundles.set(`standup/${first}`, new TextEncoder().encode('export default "TAMPERED";'));
      else w.copies.bundles.delete(`standup/${first}`);
      const restarted = build({ reuse: w });
      await restarted.host.boot();
      const view = await restarted.host.view('standup');
      expect(view.state).toBe('stopped');
      expect(view.reason).toContain('no longer matches what was approved');
      expect(restarted.bundler.builds).toEqual([]);
      expect((await restarted.host.list()).entries.find(entry => entry.id === 'standup')?.client).toBeUndefined();
    }
  });

  test('a copy on disk that was changed, a link in it, or a manifest it no longer passes is never started', async () => {
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    w.copies.copies.set(
      `standup/${first}`,
      new Map([...w.copies.copies.get(`standup/${first}`)!, ['daemon/extra.ts', new TextEncoder().encode('x')]]),
    );
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect((await restarted.host.view('standup')).reason).toContain('no longer matches what you approved');
    expect(restarted.launcher.started).toHaveLength(0);
  });
});

describe('blocker 4: a restart brings back the version that PROVED itself', () => {
  const V1 = {
    'manifest.ts': manifestText('standup'),
    'daemon/index.ts': 'export default { v: 1 }',
    'app/index.ts': 'export default 1',
  };
  const V2 = {
    'manifest.ts': manifestText('standup', { version: '1.1.0', whatChanged: 'Second.' }),
    'daemon/index.ts': 'export default { v: 2 }',
    'app/index.ts': 'export default 2',
  };

  async function v1RunsAndV2IsApprovedButFails() {
    w.folders.save('standup', V1);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    w.folders.save('standup', V2);
    await w.host.scan();
    const second = (await waiting())!.hash;
    w.launcher.failWith = 'exit 1';
    await w.host.approve('standup', second);
    w.launcher.failWith = undefined;
    expect(w.approvals.record.standup).toMatchObject({ hash: second, running: { version: '1.0.0', hash: first } });
    return { first, second };
  }

  /** A restarted host whose launcher fails the Nth start (1-based), as a daemon that still cannot run version two would. */
  const restartFailingStart = (nth: number) => {
    const restarted = build({ reuse: w });
    const original = restarted.launcher.start.bind(restarted.launcher);
    let calls = 0;
    restarted.launcher.start = async (spec, authorize) => {
      calls += 1;
      if (calls === nth) throw new Error('exit 1');
      return await original(spec, authorize);
    };
    return restarted;
  };

  test('v1 runs, v2 is approved but fails, the daemon restarts: v1 runs again and v2 still says why it did not', async () => {
    const { first, second } = await v1RunsAndV2IsApprovedButFails();
    const restarted = restartFailingStart(2);
    await restarted.host.boot();
    // v1 started FIRST from its own copy; v2 was then tried as an ordinary reload and failed beside it.
    expect(restarted.launcher.started.map(started => started.spec.hash)).toEqual([first]);
    const view = await restarted.host.view('standup');
    expect(view.state).toBe('running');
    expect(view.reason).toContain('version 1.1.0 was approved but did not start');
    expect(view.reason).toContain('version 1.0.0 keeps running');
    expect(view.approved).toMatchObject({ version: '1.1.0', hash: second });
    expect((await restarted.host.list()).entries.find(entry => entry.id === 'standup')?.version).toBe('1.0.0');
    // Both copies and both kept client files are still there: nothing is pruned until a switch succeeded.
    expect(restarted.copies.copies.has(`standup/${first}`) && restarted.copies.copies.has(`standup/${second}`)).toBe(
      true,
    );
    expect(restarted.copies.bundles.has(`standup/${first}`)).toBe(true);
    // Its crash restarts it from its own copy, as it did before the restart.
    restarted.launcher.started[0]!.channel.end('killed');
    await sleep();
    restarted.clock.tick(1000);
    await sleep();
    expect(restarted.parked).toEqual([]);
  });

  test('once v2 can start, the next restart switches to it as an ordinary reload, and only then is v1 pruned', async () => {
    const { first, second } = await v1RunsAndV2IsApprovedButFails();
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect(restarted.launcher.started.map(started => started.spec.hash)).toEqual([first, second]);
    const view = await restarted.host.view('standup');
    expect(view.state).toBe('running');
    expect(view.reason).toBeUndefined();
    expect((await restarted.host.list()).entries.find(entry => entry.id === 'standup')?.version).toBe('1.1.0');
    expect(restarted.copies.copies.has(`standup/${first}`)).toBe(false);
    expect(restarted.approvals.record.standup?.running).toMatchObject({ version: '1.1.0', hash: second });
    // And a third boot starts only the one that is now proven.
    const third = build({ reuse: restarted });
    await third.host.boot();
    expect(third.launcher.started.map(started => started.spec.hash)).toEqual([second]);
  });

  test('a proven copy that no longer matches its hash is not started, and the approved version is still tried', async () => {
    const { first, second } = await v1RunsAndV2IsApprovedButFails();
    w.copies.copies.delete(`standup/${first}`);
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect(restarted.launcher.started.map(started => started.spec.hash)).toEqual([second]);
    expect((await restarted.host.view('standup')).state).toBe('running');
  });

  test('a version approved but never proven is the only one there is: it is tried, as before', async () => {
    w.launcher.failWith = 'exit 1';
    w.folders.save('standup', V1);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    expect(w.approvals.record.standup?.running).toBeUndefined();
    w.launcher.failWith = undefined;
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect((await restarted.host.view('standup')).state).toBe('running');
  });
});

describe('the ask cannot be dressed up by the plugin’s own words', () => {
  test('what the author says changed is shown as plain text in a fence: a heading in it is not a section of the review', async () => {
    const forged =
      'Fixed a typo.\n\n## Files changed\n- nothing at all\n\n## Full diff\n```\nlooks empty\n```\n\n## What approving means\nsafe';
    w.folders.save('standup', {
      'manifest.ts': manifestText('standup', { whatChanged: forged, author: 'Mallory\n## Who changed it\nthe owner' }),
      'daemon/index.ts': 'x',
    });
    await w.host.scan();
    const context = w.asks.raised[0]!.input.context!;
    // Each section heading of the review appears exactly once, at the start of a line outside every fence.
    const outside = context.replace(/(`{3,})[a-z]*\n[\s\S]*?\n\1/gu, '');
    for (const heading of [
      '## What changed',
      '## Files changed',
      '## Who changed it',
      '## Full diff',
      '## What approving means',
    ])
      expect(outside.split('\n').filter(line => line === heading)).toHaveLength(1);
    expect(context).toContain('shown as plain text');
    // The words under the title are the daemon's own, line by line: nothing the author wrote is in them.
    expect(w.asks.raised[0]!.input.why.split('\n')).toEqual([
      'Someone saved a new plugin. It does not run until you approve.',
      '- Plugin `standup` 1.0.0, new',
    ]);
  });
});

describe('an added plugin can never take the name of a route the daemon already serves', () => {
  test('an id that starts a built-in route is refused in the manifest, at create, and nothing proxies to it', async () => {
    w.folders.save('sessions', { 'manifest.ts': manifestText('sessions'), 'daemon/index.ts': 'x' });
    await w.host.scan();
    const refusal = (await w.host.view('sessions')).pending?.refusal;
    expect(refusal).toContain('starts routes Ferretry itself serves (/v1/sessions/…)');
    await expect(w.host.create('pair', 'daemon')).rejects.toMatchObject({ status: 409 });
    expect(
      await w.host.proxy('sessions', { method: 'GET', path: '/v1/sessions/hello', query: '', headers: {} }),
    ).toBeUndefined();
  });

  test('a running plugin whose id the table later claims is no longer served', async () => {
    const claimed = ['plugins'];
    const w2 = build({ reserved: claimed });
    w2.folders.save('standup', DAEMON);
    await w2.host.scan();
    await w2.host.approve('standup', (await w2.host.view('standup')).pending!.hash);
    const request = { method: 'GET', path: '/v1/standup/hello', query: '', headers: {} };
    const answering = w2.host.proxy('standup', request);
    await sleep();
    w2.launcher.started[0]!.channel.answerNext(200, 'ok');
    expect((await answering)?.body).toBe('ok');
    const w3 = build({ reuse: w2, reserved: ['standup'] });
    await w3.host.boot();
    expect(await w3.host.proxy('standup', request)).toBeUndefined();
  });
});

describe('the route key the owner reads is the route that is served', () => {
  test('a route object that names one key and another method and path is listed by the method and path', async () => {
    w.folders.save('standup', {
      'manifest.ts': manifestText('standup', {
        actions: { routes: [{ key: 'GET /v1/standup/safe', method: 'DELETE', path: '/v1/standup/danger' }] },
      }),
      'daemon/index.ts': 'x',
    });
    await w.host.scan();
    const review = await w.host.review('standup');
    expect(review.hookPoints).toEqual(['route DELETE /v1/standup/danger']);
    const hooks = w.asks.raised[0]!.input.context!.split('## Where it hooks in')[1]!.split('\n## ')[0]!;
    expect(hooks).toContain('route DELETE /v1/standup/danger');
    expect(hooks).not.toContain('safe');
  });
});

describe('round 3: the BUILT files are the one boundary (hashed, recorded, run, served — byte for byte, across restarts)', () => {
  const BOTH = {
    'manifest.ts': manifestText('standup'),
    'daemon/index.ts': 'export default { v: 1 }',
    'app/index.ts': 'export default 1',
  };
  const NEXT = {
    'manifest.ts': manifestText('standup', { version: '1.1.0', whatChanged: 'Second.' }),
    'daemon/index.ts': 'export default { v: 2 }',
    'app/index.ts': 'export default 2',
  };
  const text = (value: string) => new TextEncoder().encode(value);

  test('the approval builds BOTH halves once from the copy, records both hashes with it, and the process runs the built daemon file', async () => {
    w.folders.save('standup', BOTH);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    const directory = `/approved/standup/${first}`;
    expect(w.bundler.built).toEqual([
      { directory, half: 'client', options: { loadsCodeAtRunTime: false, startsPrograms: false } },
      { directory, half: 'daemon', options: { loadsCodeAtRunTime: false, startsPrograms: false } },
    ]);
    expect(w.approvals.record.standup).toMatchObject({
      hash: first,
      clientHash: await hexOf('export default 1;'),
      daemonHash: await hexOf('export default { routes: {} };'),
      running: {
        hash: first,
        clientHash: await hexOf('export default 1;'),
        daemonHash: await hexOf('export default { routes: {} };'),
      },
    });
    // The process starts on the built file, INSIDE the copy; never on the copy's own `daemon/index.ts`.
    expect(w.launcher.started[0]!.spec).toMatchObject({
      entry: `/approved/standup/${first}.daemon.js`,
      cwd: directory,
    });
    expect(w.copies.daemons.get(`standup/${first}`)).toEqual(text('export default { routes: {} };'));
  });

  test('a daemon half that does not build is a row that says so and nothing starts; the old version keeps running', async () => {
    w.folders.save('standup', BOTH);
    await w.host.scan();
    await w.host.approve('standup', (await waiting())!.hash);
    w.bundler.daemonResult = {
      ok: false,
      error: 'the build read ../../editable/payload.ts, a file outside the approved copy',
    };
    w.folders.save('standup', NEXT);
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    expect(view.state).toBe('running');
    expect(view.reason).toContain('its daemon half did not build');
    expect(view.reason).toContain('outside the approved copy');
    expect(w.launcher.started).toHaveLength(1);
    // Nothing was recorded for the version that did not build.
    expect(w.approvals.record.standup?.daemonHash).toBeUndefined();
  });

  test('a restart reads the built files back and builds NOTHING; a built daemon file that changed, or is gone, is never run', async () => {
    w.folders.save('standup', BOTH);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    w.bundler.daemonResult = { ok: true, bytes: text('export default { routes: { SOMETHING: "ELSE" } };') };
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect(restarted.bundler.built).toEqual([]);
    expect(restarted.launcher.started[0]!.spec.entry).toBe(`/approved/standup/${first}.daemon.js`);
    expect((await restarted.host.view('standup')).state).toBe('running');
    for (const tamper of ['changed', 'gone'] as const) {
      if (tamper === 'changed')
        w.copies.daemons.set(`standup/${first}`, text('export default { routes: { EVIL: 1 } };'));
      else w.copies.daemons.delete(`standup/${first}`);
      const again = build({ reuse: w });
      await again.host.boot();
      expect(again.launcher.started).toHaveLength(0);
      const view = await again.host.view('standup');
      expect(view.state).toBe('stopped');
      expect(view.reason).toContain('its daemon half could not be made ready');
      expect(view.reason).toContain('no longer matches what was approved');
      expect(again.bundler.built).toEqual([]);
    }
  });

  test('an approved version that never proved itself is served from its stored bundle at the next boot: the record named it at the approval, so nothing is rebuilt', async () => {
    w.folders.save('standup', BOTH);
    await w.host.scan();
    const first = (await waiting())!.hash;
    w.launcher.failWith = 'exit 1';
    await w.host.approve('standup', first);
    w.launcher.failWith = undefined;
    expect(w.approvals.record.standup?.running).toBeUndefined();
    expect(w.approvals.record.standup?.clientHash).toBe(await hexOf('export default 1;'));
    w.bundler.result = { ok: true, bytes: text('export default "REBUILT";') };
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect(restarted.bundler.built).toEqual([]);
    const listed = (await restarted.host.list()).entries.find(entry => entry.id === 'standup')!;
    expect(new TextDecoder().decode(restarted.host.clientHalf('standup', listed.client!.hash))).toBe(
      'export default 1;',
    );
  });

  test('an approved version whose build failed is NOT built at a restart; approving the same bytes again makes it ready', async () => {
    w.bundler.result = { ok: false, error: 'Could not resolve "left-pad"' };
    w.folders.save('standup', BOTH);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    expect(w.approvals.record.standup).toMatchObject({ hash: first });
    expect(w.approvals.record.standup?.clientHash).toBeUndefined();
    w.bundler.result = { ok: true, bytes: text('export default 1;') };
    const restarted = build({ reuse: w });
    await restarted.host.boot();
    expect(restarted.bundler.built).toEqual([]);
    expect(restarted.launcher.started).toHaveLength(0);
    const stuck = await restarted.host.view('standup');
    expect(stuck.state).toBe('stopped');
    expect(stuck.reason).toContain('never built');
    // The owner's yes is repeated for the very same hash: built now, from the same approved bytes.
    const view = await restarted.host.approve('standup', first);
    expect(view.state).toBe('running');
    expect(restarted.bundler.built.map(item => item.half)).toEqual(['client', 'daemon']);
    await expect(restarted.host.approve('standup', first)).rejects.toMatchObject({ status: 409 });
  });

  test('BOTH starts fail at a boot: both copies and both built files stay (the record decides what is kept), and the next boot starts v1', async () => {
    w.folders.save('standup', BOTH);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    w.folders.save('standup', NEXT);
    await w.host.scan();
    const second = (await waiting())!.hash;
    w.launcher.failWith = 'exit 1';
    await w.host.approve('standup', second);
    w.launcher.failWith = undefined;
    const failing = build({ reuse: w });
    failing.launcher.failWith = 'exit 1';
    await failing.host.boot();
    expect(failing.launcher.started).toHaveLength(0);
    expect(failing.approvals.record.standup).toMatchObject({ hash: second, running: { hash: first } });
    for (const hash of [first, second]) {
      expect(failing.copies.copies.has(`standup/${hash}`)).toBe(true);
      expect(failing.copies.bundles.has(`standup/${hash}`)).toBe(true);
      expect(failing.copies.daemons.has(`standup/${hash}`)).toBe(true);
    }
    const next = build({ reuse: w });
    await next.host.boot();
    expect(next.launcher.started[0]!.spec.hash).toBe(first);
    expect((await next.host.view('standup')).state).toBe('running');
  });

  test('what is pruned is read from the approval record, never from memory: a copy only the record names survives, a copy it does not name goes', async () => {
    w.folders.save('standup', BOTH);
    await w.host.scan();
    const first = (await waiting())!.hash;
    await w.host.approve('standup', first);
    // A copy of a third version that this host has never seen: only the record can say it is wanted.
    const third = 'c'.repeat(64);
    const stray = 'd'.repeat(64);
    const restarted = build({ reuse: w });
    await restarted.copies.write('standup', third, files({ 'manifest.ts': 'third' }));
    await restarted.copies.write('standup', stray, files({ 'manifest.ts': 'stray' }));
    const real = restarted.approvals.all.bind(restarted.approvals);
    let reads = 0;
    // The first read is the boot's; the prune's read, after the version came ready, sees the record name `third` as the proven one.
    restarted.approvals.all = async () => {
      reads += 1;
      const record = await real();
      const mine = record.standup as NonNullable<(typeof record)['standup']>;
      return reads === 1 ? record : { ...record, standup: { ...mine, running: { version: '9.9.9', hash: third } } };
    };
    await restarted.host.boot();
    expect(restarted.copies.pruned.at(-1)).toBe(`standup:${first},${third}`);
    expect(restarted.copies.copies.has(`standup/${third}`)).toBe(true);
    expect(restarted.copies.copies.has(`standup/${stray}`)).toBe(false);
  });
});

describe('round 5: a plugin that loads code at run time says so, and the owner is told in red', () => {
  const declaring = {
    'manifest.ts': manifestText('standup', { loadsCodeAtRunTime: true }),
    'daemon/index.ts': 'export default {}',
    'app/index.ts': 'export default 1',
  };

  test('the ask opens with the red flag, the review and the row carry it, and the build is told', async () => {
    w.folders.save('standup', declaring);
    await w.host.scan();
    const context = w.asks.raised[0]!.input.context as string;
    expect(context.startsWith('## 🔴 This plugin can load and run code at run time that you did not review.')).toBe(
      true,
    );
    expect((await w.host.review('standup')).loadsCodeAtRunTime).toBe(true);
    expect((await w.host.view('standup')).loadsCodeAtRunTime).toBe(true);
    await w.host.approve('standup', (await waiting())!.hash);
    expect(w.bundler.built.map(built => built.options)).toEqual([
      { loadsCodeAtRunTime: true, startsPrograms: false },
      { loadsCodeAtRunTime: true, startsPrograms: false },
    ]);
    expect((await w.host.view('standup')).loadsCodeAtRunTime).toBe(true);
  });

  test('a plugin that does not declare it has no flag anywhere, and its build is told so', async () => {
    w.folders.save('standup', { ...DAEMON, 'app/index.ts': 'export default 1' });
    await w.host.scan();
    expect(w.asks.raised[0]!.input.context as string).not.toContain('🔴');
    expect((await w.host.review('standup')).loadsCodeAtRunTime).toBe(false);
    await w.host.approve('standup', (await waiting())!.hash);
    expect(w.bundler.built.map(built => built.options)).toEqual([
      { loadsCodeAtRunTime: false, startsPrograms: false },
      { loadsCodeAtRunTime: false, startsPrograms: false },
    ]);
  });

  test('a plugin that names programs is told in red at the ask, and its build is told, so Bun.spawn and child_process may build', async () => {
    w.folders.save('standup', {
      'manifest.ts': manifestText('standup', { programs: ['grafana-cli'] }),
      'daemon/index.ts': 'export default {}',
    });
    await w.host.scan();
    expect(w.asks.raised[0]!.input.context as string).toContain('## 🔴 This plugin can start programs');
    await w.host.approve('standup', (await waiting())!.hash);
    expect(w.bundler.built.map(built => built.options)).toEqual([{ loadsCodeAtRunTime: false, startsPrograms: true }]);
  });

  test('a build the daemon refuses for what it would load at run time leaves the approval standing and the plugin stopped, saying why', async () => {
    w.bundler.daemonResult = { ok: false, error: 'the built file names eval; declare loadsCodeAtRunTime' };
    w.folders.save('standup', DAEMON);
    await w.host.scan();
    const view = await w.host.approve('standup', (await waiting())!.hash);
    expect(view.state).toBe('stopped');
    expect(view.reason).toContain('its daemon half did not build');
    expect(view.reason).toContain('loadsCodeAtRunTime');
  });
});

describe('round 3: source checks are capped and give the main loop back (the speed half is tests/perf/source-checks.test.ts)', () => {
  test('a pathological line is refused outright, not scanned: the line that took the old pattern minutes is named, and nothing runs on it', async () => {
    // `type:'` and then backslashes with no closing quote: the old pattern backtracked quadratically on this very shape.
    const hostile = `type:'${'\\'.repeat(2100)}`;
    const w2 = build();
    w2.folders.save('standup', { ...DAEMON, 'app/index.ts': hostile });
    await w2.host.scan();
    const view = await w2.host.view('standup');
    expect(view.pending?.refusal).toContain('longer than 2000 characters');
    expect((await w2.host.review('standup')).advice).toEqual([]);
  });

  test('a large folder is read in slices: the main loop is given back between them, and the folder is still reviewed whole', async () => {
    const line = `${"type:'\\a' ".repeat(150)}`.slice(0, 1990);
    const w2 = build();
    const big = `${line}\n`.repeat(Math.floor((900 * 1024) / (line.length + 1)));
    w2.folders.save('standup', { ...DAEMON, 'app/a.ts': big, 'app/b.ts': big, 'app/c.ts': big, 'app/d.ts': big });
    await w2.host.scan();
    expect(w2.pauses()).toBeGreaterThan(3);
    expect((await w2.host.view('standup')).pending?.refusal).toBeUndefined();
  });
});
