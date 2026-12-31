import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * Settings › "What agents may control", through the REAL routes of a REAL 5.0 daemon (c58 batch-1: Save was refused
 * with "this change also sets the machine setting agentControl, which no file of Runtimes holds"). The switches are
 * `agentControl` in `limits.yaml`, Ferrets' file; the real `fy machine set agent-control` and the page's own writes
 * (`PUT /v1/config/file`, the same route the Agents tab uses) change that file, and everything is read back from the
 * daemon's own Machine view (what Ferrets reads for every agent action) and from the file on disk.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }]);
});
afterAll(async () => await daemon?.dispose());

const limitsOnDisk = async (): Promise<string | undefined> =>
  await readFile(join(daemon.home, 'config/limits.yaml'), 'utf8').catch(() => undefined);

/** What the daemon's Machine view says agents may control now. */
const control = async (): Promise<Record<string, boolean>> => {
  const ran = await daemon.fy('owner', ['machine', '--json']);
  expect(ran.code, ran.err).toBe(0);
  return (ran.json as { agentControl: Record<string, boolean> }).agentControl;
};

describe('what agents may control, saved and read back through the real daemon', () => {
  it('starts at the defaults with no limits.yaml', async () => {
    should(await limitsOnDisk()).equal(undefined);
    should(await control()).deepEqual({
      terminals: true,
      browsers: true,
      files: true,
      ferretrySettings: true,
      pageScripts: true,
    });
  });

  it('a tightening applies at once: the file says it and the Machine view reads it back', async () => {
    const ran = await daemon.fy('owner', ['machine', 'set', 'agent-control', 'terminals', 'off']);
    expect(ran.code, ran.err + ran.out).toBe(0);
    should(await limitsOnDisk()).containEql('terminals: false');
    should((await control()).terminals).equal(false);
  });

  it('the page’s own write (PUT /v1/config/file with the etag it read) is accepted, and keeps the owner’s other keys', async () => {
    const read = await daemon.call('GET', '/v1/config/file?path=limits.yaml');
    expect(read.status).toBe(200);
    const file = JSON.parse(read.text) as { text: string; etag: string };
    const text = `# mine\n${file.text.replace('terminals: false', 'terminals: true\n  browsers: false')}`;
    const wrote = await daemon.call('PUT', '/v1/config/file', { path: 'limits.yaml', text, etag: file.etag });
    expect(wrote.status, wrote.text).toBe(200);
    should(JSON.parse(wrote.text).outcome).equal('applied');
    should(await limitsOnDisk()).containEql('# mine');
    const now = await control();
    should([now.terminals, now.browsers]).deepEqual([true, false]);
  });

  it('the owner at the machine widening a switch is put into effect', async () => {
    const off = await daemon.fy('owner', ['machine', 'set', 'agent-control', 'scripts', 'off']);
    expect(off.code, off.err + off.out).toBe(0);
    should((await control()).pageScripts).equal(false);
    const ran = await daemon.fy('owner', ['machine', 'set', 'agent-control', 'scripts', 'on']);
    expect(ran.code, ran.err + ran.out).toBe(0);
    should((await control()).pageScripts).equal(true);
  });

  it('an agent widening a switch is refused by the daemon and the switch does not move', async () => {
    const asAgent = { authorization: `Bearer ${daemon.tokenOf('f1')}` };
    const read = await daemon.call('GET', '/v1/config/file?path=limits.yaml', undefined, asAgent);
    const file = JSON.parse(read.text) as { text: string; etag: string };
    const wrote = await daemon.call(
      'PUT',
      '/v1/config/file',
      { path: 'limits.yaml', text: file.text.replace('browsers: false', 'browsers: true'), etag: file.etag },
      asAgent,
    );
    should(wrote.status).equal(403);
    should(wrote.text).containEql('owner_only');
    should((await control()).browsers).equal(false);
  });

  it('with a switch off in limits.yaml, saving auto-resume and the default runtime still applies (machine.settings carries no agentControl)', async () => {
    const before = await control();
    should(before.browsers).equal(false);

    const resume = await daemon.fy('owner', ['machine', 'set', 'auto-resume', 'off', '--yes']);
    expect(resume.code, resume.err + resume.out).toBe(0);
    should(resume.err + resume.out).not.containEql('agentControl');
    const runtime = await daemon.fy('owner', ['machine', 'set', 'default-runtime', 'automatic', '--yes']);
    expect(runtime.code, runtime.err + runtime.out).toBe(0);
    should(runtime.err + runtime.out).not.containEql('agentControl');

    const shown = (await daemon.fy('owner', ['machine', '--json'])).json as { autoResume: boolean };
    should(shown.autoResume).equal(false);
    should(await control()).deepEqual(before);
  });
});
