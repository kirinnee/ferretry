/** THROWAWAY: one home, three starts: this build, the build before, this build again. Made-up words only. */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir } from 'node:fs/promises';
import { providedFor } from '../../../core/kernel/manifest/implement.ts';
import { startDaemon } from '../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../scripts/test/two-release/real-release.ts';
import { LEAD_FERRET, plantFerrets } from './bad-network/seed.ts';

setDefaultTimeout(300_000);
const step = Number(process.env.BACK_STEP);
const kept = process.env.BACK_DIR as string;
const say = (...words: unknown[]) => console.log('BACK', step, ...words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))));

test(`step ${step}`, async () => {
  const seed = async (home: string) => {
    if (step === 1) await plantFerrets(home);
    else await cp(`${kept}/home${step - 1}`, home, { recursive: true, force: true });
  };
  const daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, { version: '5.0.0', workOn: true, seed });
  const token = await daemon.adminToken();
  const call = async (method: string, path: string, body?: unknown, ferret?: string) => {
    const r = await fetch(`${daemon.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli', ...(ferret === undefined ? {} : { 'x-ferretry-session-id': ferret }), ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const half = (daemon.host.plugins.get('asks') as { half?: { provides?: Record<string, unknown> } }).half?.provides?.asksV2;
  const port = providedFor(half as never, { id: 'warden', permissions: {}, ownedSecretReferences: () => new Set<string>() } as never) as { raise(i: unknown, m: unknown): Promise<unknown> };
  const warden = async (key: string, title: string) => String(await port.raise({ kind: 'notice', title, why: 'Made-up words.', about: { kind: 'machine' }, raisedBy: 'daemon' }, { requestId: crypto.randomUUID(), raiseKey: key, mode: 'standing' }));
  const notify = async (line: string, noAck: boolean) => {
    const r = await call('POST', `/v1/ferrets/${LEAD_FERRET}/agenda`, { action: 'add', source: 'agent-raised', sourceRef: null, subject: line, title: line, kind: 'info', why: line, context: null, howToResolve: 'Read it.', surface: true, notice: true, ...(noAck ? { ack: false } : {}) }, LEAD_FERRET);
    say('fy notify', noAck ? '--no-ack' : '', r.status, r.status === 200 ? '' : r.text.slice(0, 200));
  };
  const list = async (what: string) => {
    for (const state of ['open', 'answered,dismissed']) {
      const r = await call('GET', `/v1/agenda/asks?state=${state}`);
      const rows = (JSON.parse(r.text) as { rows?: { id: string; title: string; noticeAs?: string; version?: number; type: string }[] }).rows ?? [];
      say(what, state, r.status, rows.map(x => [x.id, x.type, x.title, x.noticeAs ?? '-', `v${x.version ?? '-'}`].join(' | ')));
    }
  };
  const file = async () => (existsSync(`${daemon.home}/state/agenda/notices.json`) ? await Bun.file(`${daemon.home}/state/agenda/notices.json`).json() : 'none');
  const health = async () => { const r = await call('GET', '/v1/health'); return [r.status, r.text.slice(0, 160)]; };
  await list('at the start'); say('file', await file(), 'health', await health());
  if (step === 1) {
    await warden('warden:outage', 'The lantern shop does not answer');
    await warden('warden:hooks', 'The garden gate is open');
    await notify('The seeds are in', false);
    await notify('The pond is full', true);
    const rows = (JSON.parse((await call('GET', '/v1/agenda/asks')).text) as { rows: { id: string; version: number; noticeAs?: string }[] }).rows;
    const outage = rows.find(r => r.noticeAs === 'told' && r.id === 'A1') ?? rows.find(r => r.noticeAs === 'told');
    const act = await call('POST', '/v1/agenda/notices', { act: 'seen', asks: [{ id: outage?.id, version: outage?.version }] });
    say('seen', outage?.id, act.status, act.text);
  }
  if (step === 2) {
    // The build before: it reads the notices as it always did, raises, answers and writes beside the file it does not know.
    await warden('warden:outage', 'The lantern shop does not answer');
    await notify('The shed is painted', false);
    const open = (JSON.parse((await call('GET', '/v1/agenda/asks')).text) as { rows: { id: string; title: string }[] }).rows;
    const pond = open.find(r => r.title.includes('pond'));
    const got = await call('POST', `/v1/ferrets/${LEAD_FERRET}/agenda`, { action: 'resolve', id: pond?.id });
    say('Got it on the pond', pond?.id, got.status, got.status === 200 ? '' : got.text.slice(0, 200));
  }
  if (step === 3) {
    await warden('warden:outage', 'The lantern shop does not answer');
    await list('the same words again');
  }
  await list('at the end'); say('file', await file());
  say('state/agenda', await readdir(`${daemon.home}/state/agenda`).catch(() => 'none'));
  await mkdir(kept, { recursive: true });
  await call('GET', '/v1/health');
  const home = daemon.home;
  const copy = `${kept}/home${step}`;
  // The database is copied while the daemon still stands: a home as a sudden stop leaves it.
  await cp(home, copy, { recursive: true, filter: from => !/\.(sock|lock|pid)$/u.test(from) });
  await daemon.stop();
  expect(existsSync(copy)).toBe(true);
});
