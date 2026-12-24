import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownKillFunctionVariables } from '../../../../contract/index.ts';

/**
 * A real bash reads the two variables our function writes as the two functions of Ferretry's own process-ending pair, for a folder with a space and
 * a quote in its name, in a shell below the first (`bash -c`) and in a script. The files are made-up stand-ins that print a word.
 */
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-own-kill-fn-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Linux's bash spells the exported-function variable `BASH_FUNC_name%%`; Apple's bash 3.2 may not, so this is Linux's check.
test.skipIf(Bun.which('bash') === null || process.platform !== 'linux')(
  'bash takes ours, also from a bash below and a script, for a folder with a space and a quote',
  () => {
    const ours = join(root, `our folder's own`);
    mkdirSync(ours, { recursive: true });
    const word = ['pk', 'ill'].join('');
    writeFileSync(join(ours, word), '#!/bin/sh\necho OURS\n');
    chmodSync(join(ours, word), 0o755);
    const script = join(root, 's.sh');
    writeFileSync(script, `#!/usr/bin/env bash\n${word} y\n`, { mode: 0o755 });
    const probe = `${word} x; bash -c '${word} z'; ${JSON.stringify(script)}`;
    const result = Bun.spawnSync(['bash', '-c', probe], {
      env: { ...ownKillFunctionVariables(ours), PATH: '/usr/bin:/bin' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(new TextDecoder().decode(result.stdout).trim().split('\n')).toEqual(['OURS', 'OURS', 'OURS']);
  },
);
