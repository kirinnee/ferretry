import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * `fy plugin on|off` against a REAL 5.0 daemon: the real `fy` process writes `config/plugins.yaml` through the kernel's
 * person-only route. Read back from the file the daemon keeps, so a verb that said "turned on" and wrote nothing, or an
 * agent that got through, cannot pass. Work starts off (the default); an autonomous ferret `f1` is seeded to try it.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
    'config/plugins.yaml': '# mine\nplugins:\n  voice: off # keep me\n',
  });
});
afterAll(async () => await daemon?.dispose());

const file = async (): Promise<string> => await readFile(join(daemon.home, 'config/plugins.yaml'), 'utf8');

describe('fy plugin on|off: the real write', () => {
  it('refuses an agent with the kernel’s own words and leaves the file as it was', async () => {
    const before = await file();
    const ran = await daemon.fy('f1', ['plugin', 'on', 'agenda']);
    expect(ran.code).not.toBe(0);
    should(ran.out).not.containEql('Turned');
    should(await file()).equal(before);
  });

  it('turns Agenda on for the owner by setting work: on, keeps the comments, and is a no-op the second time', async () => {
    const ran = await daemon.fy('owner', ['plugin', 'on', 'agenda']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out).containEql('Turned Agenda on. Board and Agenda come on together.');
    const text = await file();
    should(text)
      .match(/^work: on$/mu)
      .and.containEql('# mine')
      .and.containEql('voice: off # keep me');
    const again = await daemon.fy('owner', ['plugin', 'on', 'agenda']);
    expect(again.code, again.err).toBe(0);
    should(again.out).equal('Agenda is already on.\n');
    should(await file()).equal(text);
  });

  it('turns one work plugin off with its own line only', async () => {
    const ran = await daemon.fy('owner', ['plugin', 'off', 'agenda']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out).equal('Turned Agenda off.\n');
    should(await file())
      .match(/^work: on$/mu)
      .and.containEql('agenda: off');
  });
});
