import { beforeEach, describe, expect, test } from 'bun:test';
import { catalogSignedBytes } from '@ferretry/kernel/wire';
import { canonicalJson } from '@ferretry/std';
import { PLUGIN_ERROR_CODES } from '../../contract/index.ts';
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

function build(options: { inTree?: string[]; reuse?: Reusable } = {}) {
  const folders = options.reuse?.folders ?? new MemoryFolders();
  const copies = options.reuse?.copies ?? new MemoryCopies();
  const approvals = options.reuse?.approvals ?? new MemoryApprovals();
  const bundler = new FakeBundler();
  const asks = new FakeAsks();
  const launcher = new FakeLauncher();
  const clock = new TestClock();
  let changes = 0;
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
    inTree: () => (options.inTree ?? ['board']).map(id => ({ id, version: '5.0.0', core: false, on: true })),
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
  };
}

let w: ReturnType<typeof build>;
beforeEach(() => {
  w = build();
});

const waiting = async (id = 'standup') => (await w.host.view(id)).pending;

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
    expect(w.asks.raised[1]!.input.context).toContain('the ferret ferret-9');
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
    expect(w.launcher.started[0]!.spec.entry).toBe(`/approved/standup/${hash}/daemon/index.ts`);
    expect(w.approvals.record.standup?.hash).toBe(hash);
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
    expect(ask.title).toContain('(replaces 1.0.0)');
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
    await Promise.resolve();
    await Promise.resolve();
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
    w.approvals.record.standup = { version: '1.0.0', hash, approvedAt: fixedNow() };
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
    const label = catalogSignedBytes('plugin-list', await sha256(w.signer.signed[0]!));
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
    const prunedBefore = w.copies.pruned.length;
    const before = (await w.host.list()).entries.find(entry => entry.id === 'standup')!;
    w.launcher.failWith = 'exit 1';
    w.bundler.result = { ok: true, bytes: new TextEncoder().encode('export default 2;') };
    w.folders.save('standup', V2);
    await w.host.scan();
    const second = (await waiting())!.hash;
    const view = await w.host.approve('standup', second);
    w.launcher.failWith = undefined;
    return { first, second, before, view, prunedBefore };
  }

  test('the old version keeps its copy, its manifest, its routes and its client hash; the row says what failed', async () => {
    const { first, second, before, view, prunedBefore } = await afterFailedReload();
    expect(view.state).toBe('running');
    expect(view.approved).toMatchObject({ version: '1.1.0', hash: second });
    expect(view.reason).toContain('version 1.1.0 was approved but did not start');
    expect(view.reason).toContain('version 1.0.0 keeps running');
    expect(w.copies.copies.has(`standup/${first}`)).toBe(true);
    expect(w.copies.copies.has(`standup/${second}`)).toBe(true);
    expect(w.copies.pruned).toHaveLength(prunedBefore);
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
    expect(w.launcher.started[1]!.spec.entry).toBe(`/approved/standup/${first}/daemon/index.ts`);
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
      expect(view.pending?.refusal).toContain('could not be read as data');
      await expect(w2.host.approve('standup', view.pending!.hash)).rejects.toMatchObject({ status: 409 });
      expect(w2.launcher.started).toHaveLength(0);
    }
  });

  test('a macro import in any source file is refused at the review; a word in a note is not', async () => {
    w.folders.save('standup', {
      ...DAEMON,
      'app/index.ts': "import { f } from './m.ts' with { type: 'macro' };\nexport default f();",
      'README.md': "the string 'macro' in a note is only a note",
    });
    await w.host.scan();
    const view = await w.host.view('standup');
    expect(view.pending?.refusal).toContain('app/index.ts asks Bun to run code while it is built');
    await expect(w.host.approve('standup', view.pending!.hash)).rejects.toMatchObject({ status: 409 });
    w.folders.save('standup', { ...DAEMON, 'README.md': "the string 'macro' in a note is only a note" });
    await w.host.scan();
    expect((await w.host.view('standup')).pending?.refusal).toBeUndefined();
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
