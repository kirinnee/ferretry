import { afterAll, describe, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon } from './support/real-daemon.ts';

setDefaultTimeout(180_000);
const said = (label: string, ran: { code: number; out: string; err: string }) =>
  console.log(`\n=== ${label} (exit ${String(ran.code)})\n${ran.out}${ran.err === '' ? '' : `\n[stderr] ${ran.err}`}`);

describe('probe: a first loops.yaml with a build: block, check, confirm, check', () => {
  it('walks the steps', async () => {
    const daemon = await bootRealDaemon(
      [],
      {
        'config/loops.yaml': 'build:\n  engine: rebuild\n  rounds: 9\n  minutes:\n    builder: 60\n',
        'config/connections.yaml': 'relay:\n  - source: discovery\n    enabled: false\n',
      },
    );
    try {
      said('1 fy config check (before)', await daemon.fy('owner', ['config', 'check']));
      const listed = await daemon.fy('owner', ['config', 'confirm']);
      said('2 fy config confirm (the list)', listed);
      const etag = /etag:\s*(\S+)/u.exec(listed.out)?.[1];
      console.log(`etag found: ${etag === undefined ? 'NONE' : 'yes'}`);
      said('3 fy config confirm loops.yaml (no terminal, no etag)', await daemon.fy('owner', ['config', 'confirm', 'loops.yaml']));
      if (etag !== undefined)
        said('4 fy config confirm loops.yaml --etag <full>', await daemon.fy('owner', ['config', 'confirm', 'loops.yaml', '--etag', etag]));
      said('5 fy config check (after)', await daemon.fy('owner', ['config', 'check']));
      said('6 fy config show loops.yaml', await daemon.fy('owner', ['config', 'show', 'loops.yaml']));
    } finally {
      await daemon.dispose();
    }
  });
});
