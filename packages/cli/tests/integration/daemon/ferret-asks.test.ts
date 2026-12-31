/**
 * A FERRET ASKS FOR A PLUGIN OR A SETTING, A PERSON DECIDES, on the real daemon with "Ferretry settings" switched OFF by the person: the ask is a
 * real Request with an item, no file moves before the yes, and the ferret reads the asks and answers none.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }]);
  // The person's own switch, so that the file is there and in effect.
  await daemon.call('POST', '/v1/plugins/switch', { id: 'streaming', to: 'off' });
}, 120_000);
afterAll(async () => {
  await daemon?.dispose();
}, 30_000);

const file = (): string => readFileSync(join(daemon.home, 'config', 'plugins.yaml'), 'utf8');
const asFerret = () => ({ authorization: `Bearer ${daemon.tokenOf('f1')}` });
const wish = async (input: Record<string, unknown>) =>
  await daemon.call('POST', '/v1/agent/tools', { tool: 'plugin_ask', input }, asFerret());
interface Ask {
  readonly id: string;
  readonly etag: string;
  readonly phase: string;
  readonly ask?: string;
  readonly ferret: string;
  readonly why: string;
  readonly undo?: { readonly etag: string; readonly kind: string; readonly leftMs: number; readonly passkey: boolean };
}
const wishSettings = async (changes: readonly Record<string, unknown>[], why = 'The big build needs more room') =>
  await daemon.call('POST', '/v1/agent/tools', { tool: 'config_ask', input: { changes, why } }, asFerret());
/** What the chat of the ferret draws: its Requests, and how each ended. */
const inChat = async (): Promise<readonly { id: string; state: string; ended?: { said: string } }[]> =>
  (JSON.parse((await daemon.call('GET', '/v1/ferrets/f1/requests')).text) as { requests: never[] }).requests;
const asks = async (): Promise<readonly Ask[]> =>
  (JSON.parse((await daemon.call('GET', '/v1/config/asks')).text) as { asks: Ask[] }).asks;

describe('a ferret asks for a plugin', () => {
  test('the ask waits as one Request with its item; the file has not moved; the owner’s own switch still works beside it', async () => {
    const before = file();
    const said = await wish({ ids: ['rounds'], to: 'on', why: 'Two of us build and review' });
    expect(said.status, said.text).toBe(200);
    expect(said.text).toContain('Asked the owner to turn Loops on');
    expect(file()).toBe(before);
    const [ask] = await asks();
    expect(ask).toMatchObject({ phase: 'open', why: 'Two of us build and review' });
    expect(ask?.ask).toMatch(/^A\d+$/u);
    // The chat of the ferret that asked draws it.
    expect((await inChat()).map(each => [each.id, each.state])).toEqual([[String(ask?.ask), 'open']]);
    expect(existsSync(join(daemon.home, 'state', 'kernel', 'ferret-asks.json'))).toBe(true);
    const own = await daemon.call('POST', '/v1/plugins/switch', { id: 'streaming', to: 'on' });
    expect(JSON.parse(own.text), own.text).toMatchObject({ outcome: 'applied' });
    expect((await asks())[0]?.phase).toBe('open');
  }, 30_000);

  test('the ferret may read the asks; it can neither answer one nor switch a plugin itself', async () => {
    const [ask] = await asks();
    const before = file();
    const read = await daemon.call('GET', '/v1/config/asks', undefined, asFerret());
    expect(read.status).toBe(200);
    expect(read.text).toContain(ask?.id ?? 'no ask');
    for (const answer of ['yes', 'no'])
      expect(
        (await daemon.call('POST', '/v1/config/asks/answer', { id: ask?.id, etag: ask?.etag, answer }, asFerret()))
          .status,
      ).toBe(403);
    expect((await daemon.call('POST', '/v1/plugins/switch', { id: 'rounds', to: 'on' }, asFerret())).status).toBe(403);
    expect(file()).toBe(before);
    expect((await asks())[0]?.phase).toBe('open');
  }, 30_000);

  test('an answer on the item itself changes nothing, and what guards is not askable', async () => {
    const guard = await wish({ ids: ['warden'], to: 'off', why: 'It wakes me' });
    expect(guard.text).toContain('Warden cannot be asked off');
    const other = await wish({ ids: ['packs'], to: 'off', why: 'I never use them' });
    expect(other.text).toContain('one open ask at a time');
  }, 30_000);

  test('the yes of the person makes the change and offers the restart', async () => {
    const [ask] = await asks();
    const yes = await daemon.call('POST', '/v1/config/asks/answer', { id: ask?.id, etag: ask?.etag, answer: 'yes' });
    expect(JSON.parse(yes.text), yes.text).toEqual({ outcome: 'allowed', restartNeeded: true });
    expect(file()).toContain('rounds: on');
    expect((await asks()).map(each => each.phase)).toEqual(['restart']);
    expect((await inChat())[0]).toMatchObject({ state: 'ended', ended: { said: 'yes' } });
  }, 30_000);
});

describe('a ferret asks for a setting', () => {
  // Every machine starts with the switch on; this describe is about a person who turned it off.
  beforeAll(async () => {
    const off = await daemon.fy('owner', ['machine', 'set', 'agent-control', 'settings', 'off']);
    expect(off.code, off.err + off.out).toBe(0);
  }, 60_000);
  const limits = (): string => {
    const path = join(daemon.home, 'config', 'limits.yaml');
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  };
  const more = [{ path: 'limits.yaml', key: ['fleet', 'memoryMax'], value: '40G' }];

  test('the switch "Ferretry settings" is off, so it may write nothing; it may ask, and nothing moves', async () => {
    const written = await daemon.call(
      'POST',
      '/v1/agent/tools',
      { tool: 'config_write', input: { path: 'limits.yaml', text: 'fleet:\n  memoryMax: 40G\n' } },
      asFerret(),
    );
    expect(written.text).toContain('does not let agents control Ferretry settings');
    const before = limits();
    const said = await wishSettings(more);
    expect(said.text).toContain('Asked the owner to change limits.yaml');
    expect(limits()).toBe(before);
    const open = (await asks()).find(each => each.phase === 'open');
    expect(open).toMatchObject({
      files: [{ path: 'limits.yaml', lines: [{ key: 'fleet › memoryMax', to: '40G' }] }],
    });
  }, 30_000);

  test('what is never askable, against the files this daemon really declares', async () => {
    for (const change of [
      { path: 'gate.yaml', key: ['security'], value: {} },
      { path: 'plugins.yaml', key: ['work'], value: 'on' },
      { path: 'git-accounts.yaml', key: ['x'], value: 1 },
      { path: './limits.yaml', key: ['fleet', 'memoryMax'], value: '40G' },
      { path: 'profiles/../gate.yaml', key: ['security'], value: {} },
      { path: 'limits.yaml', key: ['agentControl', 'ferretrySettings'], value: true },
      { path: 'limits.yaml', key: ['agentControl'], value: { pageScripts: true } },
      { path: 'warden.yaml', key: ['enabled'], value: false },
      { path: 'warden.yaml', key: ['jev'], value: { key: '${secret:JEV}' } },
    ])
      expect([change.path, (await wishSettings([change])).text]).toEqual([
        change.path,
        expect.stringContaining('cannot be asked for'),
      ]);
  }, 30_000);

  test('the yes of the person writes exactly that, in effect at once; the no holds', async () => {
    const open = (await asks()).find(each => each.phase === 'open');
    const was = limits();
    const yes = await daemon.call('POST', '/v1/config/asks/answer', { id: open?.id, etag: open?.etag, answer: 'yes' });
    expect(JSON.parse(yes.text), yes.text).toEqual({ outcome: 'allowed', restartNeeded: false });
    expect(limits()).toContain('memoryMax: 40G');
    // For ten seconds the daemon keeps what the file said, and a press puts it back, through the same writer; no text of it is on the card.
    const taking = (await asks()).find(each => each.id === open?.id);
    expect(taking?.undo, JSON.stringify(taking)).toMatchObject({ kind: 'undo', leftMs: expect.any(Number) });
    expect(JSON.stringify(taking)).not.toContain(was === '' ? 'memoryMax: 40G' : was);
    const undone = await daemon.call('POST', '/v1/config/asks/undo', {
      id: open?.id,
      etag: taking?.undo?.etag,
      answer: 'undo',
    });
    expect(JSON.parse(undone.text), undone.text).toMatchObject({ outcome: 'undone', restartNeeded: false });
    expect(limits()).toBe(was);
    expect((await asks()).find(each => each.id === open?.id)?.undo).toBeUndefined();
    expect(
      (await daemon.call('POST', '/v1/config/asks/undo', { id: open?.id, etag: taking?.undo?.etag, answer: 'undo' }))
        .status,
    ).toBe(409);
    expect(
      (await daemon.call('POST', '/v1/config/asks/undo', { id: open?.id, etag: 'x', answer: 'undo' }, asFerret()))
        .status,
    ).toBe(403);
    const status = await daemon.call('GET', '/v1/config/status');
    expect((JSON.parse(status.text) as { pending: unknown[] }).pending).toEqual([]);
    await wishSettings([{ path: 'agenda.yaml', key: ['deadlineWarnHours'], value: 5 }], 'You asked to be told earlier');
    const next = (await asks()).find(each => each.phase === 'open');
    await daemon.call('POST', '/v1/config/asks/answer', { id: next?.id, etag: next?.etag, answer: 'no' });
    expect((await inChat())[0]).toMatchObject({ state: 'ended', ended: { said: 'no' } });
    expect((await wishSettings([{ path: 'agenda.yaml', key: ['deadlineWarnHours'], value: 6 }])).text).toContain(
      'The owner said no',
    );
  }, 30_000);

  test('a look the person said yes to goes back by itself, or stays on Keep, and the security log has a line for each', async () => {
    writeFileSync(join(daemon.home, 'config', 'layout.yaml'), 'layout: default\n');
    const look = (): string => readFileSync(join(daemon.home, 'config', 'layout.yaml'), 'utf8');
    const lines = async (): Promise<
      readonly { actor: { kind: string }; subject?: string; outcome: string; detail?: Record<string, unknown> }[]
    > => (JSON.parse((await daemon.call('GET', '/v1/audit?limit=200')).text) as { records: never[] }).records;
    const said = await wishSettings([{ path: 'layout.yaml', key: ['theme'], value: 'night' }], 'It is easier to read');
    expect(said.status, said.text).toBe(200);
    const open = (await asks()).find(each => each.phase === 'open');
    await daemon.call('POST', '/v1/config/asks/answer', { id: open?.id, etag: open?.etag, answer: 'yes' });
    expect(look()).toContain('night');
    const taking = (await asks()).find(each => each.id === open?.id);
    expect(taking?.undo, JSON.stringify(taking)).toMatchObject({ kind: 'return' });
    // Nobody presses: the daemon puts it back at ten seconds, and says so in the security log.
    // The line comes after the file, so it is the line that is waited for.
    const line = async () => (await lines()).find(each => each.detail?.action === 'ferret-ask-return');
    let returned = await line();
    for (let waited = 0; returned === undefined && waited < 14_000; waited += 250) {
      await Bun.sleep(250);
      returned = await line();
    }
    expect(look()).not.toContain('night');
    expect(returned, JSON.stringify(await lines())).toMatchObject({
      actor: { kind: 'host' },
      subject: open?.id,
      outcome: 'succeeded',
      detail: { names: 'layout.yaml' },
    });
    expect(JSON.stringify(await lines())).not.toContain('night');
    // Keep: the look stays after the seconds, and the press is a line of its own.
    await wishSettings([{ path: 'layout.yaml', key: ['theme'], value: 'dusk' }], 'It is easier to read');
    const next = (await asks()).find(each => each.phase === 'open');
    await daemon.call('POST', '/v1/config/asks/answer', { id: next?.id, etag: next?.etag, answer: 'yes' });
    const again = (await asks()).find(each => each.id === next?.id);
    const kept = await daemon.call('POST', '/v1/config/asks/undo', {
      id: next?.id,
      etag: again?.undo?.etag,
      answer: 'keep',
    });
    expect(JSON.parse(kept.text), kept.text).toMatchObject({ outcome: 'kept' });
    expect(look()).toContain('dusk');
    // The line is written a moment after the answer is sent.
    let written = await lines();
    for (let tries = 0; tries < 20 && !written.some(line => line.detail?.outcome === 'kept'); tries += 1) {
      await Bun.sleep(100);
      written = await lines();
    }
    expect(
      written.find(line => line.detail?.outcome === 'kept'),
      JSON.stringify(written.filter(line => String(line.detail?.action ?? '').startsWith('ferret-ask'))),
    ).toMatchObject({
      outcome: 'succeeded',
      detail: { action: 'ferret-ask-undo', names: 'layout.yaml' },
    });
  }, 30_000);
});
