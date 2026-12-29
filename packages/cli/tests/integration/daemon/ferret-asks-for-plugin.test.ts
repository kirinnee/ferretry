/**
 * A FERRET ASKS FOR A PLUGIN, A PERSON DECIDES, on the real daemon with "Ferretry settings" OFF (as every new machine has it): the ask is a
 * real Request with an item, no file moves before the yes, and the ferret can neither read the asks nor answer one.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
    'config/plugins.yaml': '# mine\nwork: on\nplugins:\n  lessons: off\n  streaming: off\n',
  });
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
}
const asks = async (): Promise<readonly Ask[]> =>
  (JSON.parse((await daemon.call('GET', '/v1/plugins/asks')).text) as { asks: Ask[] }).asks;

describe('a ferret asks for a plugin', () => {
  test('the ask waits as one Request with its item; the file has not moved; the owner’s own switch still works beside it', async () => {
    const before = file();
    const said = await wish({ ids: ['lessons'], to: 'on', why: 'I want to file what I learned' });
    expect(said.status, said.text).toBe(200);
    expect(said.text).toContain('Asked the owner to turn Lessons on');
    expect(file()).toBe(before);
    const [ask] = await asks();
    expect(ask).toMatchObject({ phase: 'open', why: 'I want to file what I learned' });
    expect(ask?.ask).toMatch(/^A\d+$/u);
    expect(existsSync(join(daemon.home, 'state', 'kernel', 'plugin-asks.json'))).toBe(true);
    const own = await daemon.call('POST', '/v1/plugins/switch', { id: 'streaming', to: 'on' });
    expect(JSON.parse(own.text), own.text).toMatchObject({ outcome: 'applied' });
    expect((await asks())[0]?.phase).toBe('open');
  }, 30_000);

  test('the ferret can neither list the asks, answer one, nor switch a plugin itself', async () => {
    const [ask] = await asks();
    const before = file();
    expect((await daemon.call('GET', '/v1/plugins/asks', undefined, asFerret())).status).toBe(403);
    for (const answer of ['yes', 'no'])
      expect(
        (await daemon.call('POST', '/v1/plugins/asks/answer', { id: ask?.id, etag: ask?.etag, answer }, asFerret()))
          .status,
      ).toBe(403);
    expect((await daemon.call('POST', '/v1/plugins/switch', { id: 'lessons', to: 'on' }, asFerret())).status).toBe(403);
    expect(file()).toBe(before);
    expect((await asks())[0]?.phase).toBe('open');
  }, 30_000);

  test('an answer on the item itself changes nothing, and what guards is not askable', async () => {
    const guard = await wish({ ids: ['warden'], to: 'off', why: 'It wakes me' });
    expect(guard.text).toContain('Warden cannot be asked off');
    const other = await wish({ ids: ['packs'], to: 'off', why: 'I never use them' });
    expect(other.text).toContain('one open ask at a time');
  }, 30_000);

  test('the yes of the person makes the change and offers the restart; the comments of the file stay', async () => {
    const [ask] = await asks();
    const yes = await daemon.call('POST', '/v1/plugins/asks/answer', { id: ask?.id, etag: ask?.etag, answer: 'yes' });
    expect(JSON.parse(yes.text), yes.text).toEqual({ outcome: 'allowed', restartNeeded: true });
    expect(file()).toContain('# mine');
    expect(file()).toContain('lessons: on');
    expect((await asks()).map(each => each.phase)).toEqual(['restart']);
  }, 30_000);
});
