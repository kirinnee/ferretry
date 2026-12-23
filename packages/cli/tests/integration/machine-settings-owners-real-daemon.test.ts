import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * The Machine settings whose file another building block owns (c58 batch-1, after "What agents may control"): agenda mode
 * (`agenda.yaml`), the browser's mode and proxy (`browsers.yaml`), the public usage feed (`usage.yaml`). Each was a field of the
 * Runtimes `machine.settings` change, which Runtimes refuses ("no file of Runtimes holds ...") once the owner's file differs,
 * and which it would have reported as saved while saving nothing. Through the REAL routes of a REAL 5.0 daemon: the setting is
 * set where it lives, read back, and an unrelated machine setting still saves.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }]);
});
afterAll(async () => await daemon?.dispose());

const onDisk = async (file: string): Promise<string | undefined> =>
  await readFile(join(daemon.home, 'config', file), 'utf8').catch(() => undefined);

/** The page's own write of one owner's file: read it, write it back with the etag (what `PUT /v1/config/file` takes). */
const writeFile = async (path: string, text: string): Promise<{ status: number; outcome?: string }> => {
  const read = await daemon.call('GET', `/v1/config/file?path=${path}`);
  expect(read.status).toBe(200);
  const file = JSON.parse(read.text) as { etag: string };
  const wrote = await daemon.call('PUT', '/v1/config/file', { path, text, etag: file.etag });
  return {
    status: wrote.status,
    ...(wrote.status === 200 ? { outcome: (JSON.parse(wrote.text) as { outcome: string }).outcome } : {}),
  };
};

const machineJson = async (): Promise<Record<string, unknown>> => {
  const ran = await daemon.fy('owner', ['machine', '--json']);
  expect(ran.code, ran.err).toBe(0);
  return ran.json as Record<string, unknown>;
};

/** What `fy machine` says about agenda mode, as the person reads it. */
const agendaLine = async (): Promise<string | undefined> => {
  const ran = await daemon.fy('owner', ['machine']);
  expect(ran.code, ran.err).toBe(0);
  return ran.out
    .split('\n')
    .find(line => line.includes('Agenda mode for new ferrets'))
    ?.trim();
};

/** The regression: an unrelated machine setting still saves, whatever the owners' files hold. */
const unrelatedSaveStillWorks = async (): Promise<void> => {
  for (const state of ['off', 'on']) {
    const ran = await daemon.fy('owner', ['machine', 'set', 'auto-resume', state, '--yes']);
    expect(ran.code, ran.err + ran.out).toBe(0);
    should(ran.err + ran.out).not.containEql('no file of Runtimes holds');
    should((await machineJson()).autoResume).equal(state === 'on');
  }
};

describe('agenda mode, saved to agenda.yaml and read back through the real daemon', () => {
  it('starts on, with no agenda.yaml', async () => {
    should(await onDisk('agenda.yaml')).equal(undefined);
    should(await agendaLine()).equal('Agenda mode for new ferrets: on');
  });

  it('`fy machine set agenda-mode off` writes agendaMode into agenda.yaml (it was refused: "no file of Runtimes holds")', async () => {
    const ran = await daemon.fy('owner', ['machine', 'set', 'agenda-mode', 'off']);
    expect(ran.code, ran.err + ran.out).toBe(0);
    should(ran.err + ran.out).not.containEql('no file of Runtimes holds');
    should(await onDisk('agenda.yaml')).containEql('agendaMode: false');
    should(await agendaLine()).equal('Agenda mode for new ferrets: off');
  });

  it('with it off, saving an unrelated machine setting still applies and agenda mode stays off', async () => {
    await unrelatedSaveStillWorks();
    const runtime = await daemon.fy('owner', ['machine', 'set', 'default-runtime', 'automatic', '--yes']);
    expect(runtime.code, runtime.err + runtime.out).toBe(0);
    should(await agendaLine()).equal('Agenda mode for new ferrets: off');
  });

  it('the page’s own write (PUT /v1/config/file with the etag it read) is accepted and keeps the owner’s other keys', async () => {
    const wrote = await writeFile('agenda.yaml', `# mine\n${(await onDisk('agenda.yaml')) ?? ''}agendaNudge: false\n`);
    should(wrote).deepEqual({ status: 200, outcome: 'applied' });
    should(await onDisk('agenda.yaml'))
      .containEql('# mine')
      .and.containEql('agendaMode: false');
    should(await agendaLine()).equal('Agenda mode for new ferrets: off');
  });

  it('`fy machine set agenda-mode on` puts it back and leaves the rest', async () => {
    const ran = await daemon.fy('owner', ['machine', 'set', 'agenda-mode', 'on']);
    expect(ran.code, ran.err + ran.out).toBe(0);
    should(await onDisk('agenda.yaml'))
      .containEql('agendaNudge: false')
      .and.containEql('agendaMode: true');
    should(await agendaLine()).equal('Agenda mode for new ferrets: on');
  });

  it('a dry run writes nothing', async () => {
    const before = await onDisk('agenda.yaml');
    const ran = await daemon.fy('owner', ['machine', 'set', 'agenda-mode', 'off', '--dry-run']);
    expect(ran.code, ran.err + ran.out).toBe(0);
    should(await onDisk('agenda.yaml')).equal(before);
  });
});

describe('the browser’s mode and proxy (browsers.yaml) and the public usage feed (usage.yaml)', () => {
  it('are set in their owners’ files, and the Machine view no longer carries a copy of any of them', async () => {
    const browsers = await writeFile('browsers.yaml', 'mode: window\n');
    should(browsers.status).equal(200);
    const usage = await writeFile('usage.yaml', 'publicFeed: true\n');
    // The host's admin token at the machine: a loosening takes effect, as `docs/config-files.md` says.
    should(usage).deepEqual({ status: 200, outcome: 'applied' });
    should(await onDisk('browsers.yaml')).containEql('mode: window');
    should(await onDisk('usage.yaml')).containEql('publicFeed: true');
    const view = await machineJson();
    for (const key of ['browserMode', 'browserProxy', 'agendaMode', 'publicUsageFeed'])
      should(view).not.have.property(key);
  });

  it('with them changed in their own files, saving the settings Runtimes holds still applies (it was refused)', async () => {
    await unrelatedSaveStillWorks();
    const runtime = await daemon.fy('owner', ['machine', 'set', 'default-runtime', 'automatic', '--yes']);
    expect(runtime.code, runtime.err + runtime.out).toBe(0);
    should(await onDisk('browsers.yaml')).containEql('mode: window');
    should(await onDisk('usage.yaml')).containEql('publicFeed: true');
  });

  it('a machine.settings change that still names one of them is refused as a shape, and saves nothing', async () => {
    const staged = await daemon.call('POST', '/v1/runtimes/proposals', {
      change: {
        kind: 'machine.settings',
        defaultRuntime: null,
        browserPorts: 'random',
        browserFirewallFailure: 'warn',
        autoResume: true,
        publicUsageFeed: false,
      },
    });
    should(staged.status).be.aboveOrEqual(400);
    should(await onDisk('usage.yaml')).containEql('publicFeed: true');
  });
});

describe('a copy that takes "what agents may control" never leaves a copy of it in Runtimes', () => {
  // A copy needs a machine that is set up: one login, one profile, one runtime (synthetic, no credential).
  let setUp: RealDaemon;
  beforeAll(async () => {
    setUp = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
      'config/logins/test.yaml': 'harness: claude-code\nstore: ferretry\n',
      'config/profiles/plain.yaml': 'contents: []\n',
      'config/runtimes/play.yaml': 'login: test\nprofile: plain\n',
    });
  });
  afterAll(async () => await setUp?.dispose());

  it('leaves it on the other computer, says so in words, and changes nothing here, even when the copy is confirmed', async () => {
    const limits = async (): Promise<string | undefined> =>
      await readFile(join(setUp.home, 'config/limits.yaml'), 'utf8').catch(() => undefined);
    const mayControl = async (): Promise<Record<string, boolean>> => {
      const ran = await setUp.fy('owner', ['machine', '--json']);
      expect(ran.code, ran.err).toBe(0);
      return (ran.json as { agentControl: Record<string, boolean> }).agentControl;
    };
    // Agents may not drive terminals here; the other computer allows it, so taking its switches would loosen this one.
    const off = await setUp.fy('owner', ['machine', 'set', 'agent-control', 'terminals', 'off']);
    expect(off.code, off.err + off.out).toBe(0);
    const before = { limits: await limits(), mayControl: await mayControl() };
    should(before.limits).containEql('terminals: false');
    should(before.mayControl.terminals).equal(false);
    const same = async (): Promise<void> => {
      should(await limits()).equal(before.limits);
      should(await mayControl()).deepEqual(before.mayControl);
    };

    const exported = await setUp.call('GET', '/v1/runtimes/export');
    expect(exported.status, exported.text).toBe(200);
    // This machine's own export, as another machine's (a copy from itself is refused).
    const bundle = { ...(JSON.parse(exported.text) as object), machine: 'desktop', daemon: 'daemon-other' };
    const settings = [
      { path: 'controls', text: JSON.stringify({ agentControl: { terminals: true, browsers: true, files: false } }) },
    ];
    const reviewed = async (): Promise<{ fingerprint: string; items: { ref: string }[]; settings: unknown }> => {
      const review = await setUp.call('POST', '/v1/runtimes/clone/review', { bundle, settings });
      expect(review.status, review.text).toBe(200);
      return JSON.parse(review.text);
    };

    // The review names it as staying there, with the reason, and offers no key of it.
    const stays = [
      {
        path: 'controls',
        refused: 'Stays there: these settings are not copied yet. Set them here yourself.',
        keys: [],
      },
    ];
    should((await reviewed()).settings).deepEqual(stays);
    await same();

    // A first copy that carries the switches is refused in words, next to the setup here or in its place.
    const change = { kind: 'clone.import', bundle };
    for (const mode of ['alongside', 'replace']) {
      const refused = await setUp.call('POST', '/v1/runtimes/proposals', { change: { ...change, mode, settings } });
      should(refused.status).be.aboveOrEqual(400);
      should(refused.text).containEql('Settings are merged key by key only when a copy is repeated');
      await same();
    }

    // The confirmed copy lands without it.
    const staged = await setUp.call('POST', '/v1/runtimes/proposals', { change: { ...change, mode: 'alongside' } });
    expect(staged.status, staged.text).toBe(200);
    const { id } = JSON.parse(staged.text) as { id: string };
    const applied = await setUp.call('POST', `/v1/runtimes/proposals/${id}/apply`, {});
    expect(applied.status, applied.text).toBe(200);
    should((JSON.parse(applied.text) as { outcome: string }).outcome).equal('executed');
    await same();

    // A repeat copy that carries the switches is confirmed and lands too, and still writes none of them.
    const repeat = await reviewed();
    should(repeat.settings).deepEqual(stays);
    const carried = await setUp.call('POST', '/v1/runtimes/proposals', {
      change: {
        ...change,
        mode: 'update',
        reviewed: repeat.fingerprint,
        decisions: Object.fromEntries(repeat.items.map(item => [item.ref, 'keep'])),
        logins: {},
        settings,
      },
    });
    expect(carried.status, carried.text).toBe(200);
    const landed = await setUp.call(
      'POST',
      `/v1/runtimes/proposals/${(JSON.parse(carried.text) as { id: string }).id}/apply`,
      {},
    );
    expect(landed.status, landed.text).toBe(200);
    should((JSON.parse(landed.text) as { outcome: string }).outcome).equal('executed');
    await same();

    // A repeat copy that asks for the switch all the same is refused in words, and writes nothing.
    const again = await reviewed();
    should(again.settings).deepEqual(stays);
    const forced = await setUp.call('POST', '/v1/runtimes/proposals', {
      change: {
        ...change,
        mode: 'update',
        reviewed: again.fingerprint,
        decisions: Object.fromEntries(again.items.map(item => [item.ref, 'keep'])),
        logins: {},
        settings,
        settingsDecisions: { controls: { 'agentControl.terminals': 'take' } },
      },
    });
    should(forced.status).be.aboveOrEqual(400);
    should(forced.text).containEql('Settings were decided, but no settings were sent');
    await same();

    // Machine settings Runtimes does hold still save.
    const resume = await setUp.fy('owner', ['machine', 'set', 'auto-resume', 'off', '--yes']);
    expect(resume.code, resume.err + resume.out).toBe(0);
  });
});
