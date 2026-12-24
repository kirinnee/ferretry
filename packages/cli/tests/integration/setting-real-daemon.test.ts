import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settingAnswersIn } from '@ferretry/kernel/manifest';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * `fy setting set` on a setting of the computer, as a ferret runs it, through the real doors of a real daemon: refused while
 * the owner did not let agents change settings, one key changed once they did, what allows more held with the old value in
 * effect, and none of the owner's own doors open to the ferret.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
    'config/packs.yaml': '# mine\nlimits:\n  interactiveChildren: 5\n',
  });
});
afterAll(async () => await daemon?.dispose());

const packs = async (): Promise<string> => await readFile(join(daemon.home, 'config/packs.yaml'), 'utf8');
const stateOf = async (path: string): Promise<string | undefined> => {
  const status = JSON.parse((await daemon.call('GET', '/v1/config/status')).text) as {
    files: { path: string; state: string }[];
  };
  return status.files.find(file => file.path === path)?.state;
};

describe('a ferret changes a setting of the computer', () => {
  it('is refused, and changes nothing, while the switch is off', async () => {
    const off = await daemon.fy('owner', ['machine', 'set', 'agent-control', 'settings', 'off']);
    expect(off.code, off.err).toBe(0);
    const ran = await daemon.fy('f1', ['setting', 'set', 'helpers.at-once', '3']);
    expect(ran.code).toBe(1);
    should(ran.err).containEql('Ferretry settings');
    should(settingAnswersIn(ran.out)).deepEqual([]);
    should(await packs()).containEql('interactiveChildren: 5');
  });

  it('changes the one key at once when the owner allows it, and says what was there', async () => {
    const on = await daemon.fy('owner', ['machine', 'set', 'agent-control', 'settings', 'on']);
    expect(on.code, on.err + on.out).toBe(0);
    const ran = await daemon.fy('f1', ['setting', 'set', 'helpers.at-once', '3']);
    expect(ran.code, ran.err).toBe(0);
    should(settingAnswersIn(ran.out)).deepEqual([{ name: 'helpers.at-once', old: '5', value: '3' }]);
    should(await packs())
      .containEql('# mine')
      .and.containEql('interactiveChildren: 3');
    should(await stateOf('packs.yaml')).equal('ok');
  });

  it('asks for more: it is held, said to wait, and a second change does not mix into it', async () => {
    const ran = await daemon.fy('f1', ['setting', 'set', 'helpers.at-once', '40']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out).containEql('waits for the owner');
    should(await stateOf('packs.yaml')).equal('pending');
    const before = await packs();
    const second = await daemon.fy('f1', ['setting', 'set', 'helpers.depth', '1']);
    expect(second.code).toBe(1);
    should(second.err).containEql('already has a change that waits');
    should(await packs()).equal(before);
  });

  it('can not reach what only the person may do: write, allow or widen as the owner', async () => {
    const asFerret = { authorization: `Bearer ${daemon.tokenOf('f1')}` };
    const file = JSON.parse((await daemon.call('GET', '/v1/config/file?path=packs.yaml')).text) as { etag: string };
    const tries: readonly (readonly [string, string, unknown])[] = [
      ['PUT', '/v1/config/file', { path: 'packs.yaml', text: 'enabled: true\n', etag: file.etag }],
      ['POST', '/v1/config/confirm', { path: 'packs.yaml', etag: file.etag }],
      ['PATCH', '/v1/ferrets/agent-control', { pageScripts: true }],
    ];
    for (const [method, path, body] of tries) {
      const answer = await daemon.call(method, path, body, asFerret);
      should([path, answer.status]).deepEqual([path, 403]);
    }
    should(await stateOf('packs.yaml')).equal('pending');
  });
});
