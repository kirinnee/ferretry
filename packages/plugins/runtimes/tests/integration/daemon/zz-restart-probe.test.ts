import { expect, it, setDefaultTimeout } from 'bun:test';
import { startFreshDaemon } from '../../support/fresh-daemon.ts';
import { CLEAN, OTHER, rig } from '../support/bad-login-rig.ts';

setDefaultTimeout(300_000);

it('PROBE: restart seconds with a HEALTHY login and runtimes that were only written as files', async () => {
  const daemon = await startFreshDaemon({ signedInToClaude: true });
  const t = rig(() => daemon);
  try {
    await t.applied({ kind: 'setup.import', include: ['claude-code'] });
    await t.put('logins/x.yaml', CLEAN);
    await t.put('logins/y.yaml', OTHER);
    await t.seed('x-one', 'x');
    await t.seed('y-one', 'y');
    const a = Date.now();
    await daemon.restart();
    console.log(`PROBE restart healthy+unpublished: ${Date.now() - a} ms`);
    await t.applied({ kind: 'runtime.rename', name: 'y-one', to: 'y-renamed' });
    const b = Date.now();
    await t.breakLogin('x', 'held');
    await daemon.restart();
    console.log(`PROBE restart held+published: ${Date.now() - b} ms`);
    expect(true).toBe(true);
  } finally {
    await daemon.stop();
  }
});
