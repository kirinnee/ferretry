import { it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder } from '@ferretry/app/testing/browser';
const packageRoot = import.meta.dir;
for (let n = 1; n <= 10; n++)
  it(`probe ${n}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'probe-'));
    const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', `fixtures/zz-probe-${n}.tsx`], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const bad = stderr.split('\n').filter(l => /No matching export|could not resolve|Could not resolve/i.test(l)).slice(0, 3).join(' | ');
    console.log(`PROBE ${n} code=${code} ${bad}`);
    await rm(directory, { force: true, recursive: true });
  }, 240_000);
