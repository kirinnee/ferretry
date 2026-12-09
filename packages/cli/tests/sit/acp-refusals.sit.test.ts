import { describe, it } from 'bun:test';
import { dirname, join } from 'node:path';
import should from 'should';
import pkg from '../../package.json' with { type: 'json' };
import { defaultCommand } from './driver.ts';

// SIT: `fy acp` is a ferret's agent and never acts as the owner. The slim root refuses the owner's credential and `--as-owner`
// BEFORE it loads the agent or reads a byte of standard input, so these runs need no agent home, plan or daemon.
const binEntry = Object.values(pkg.bin)[0] ?? 'bin/fy.ts';
const command = defaultCommand(binEntry, join(dirname(import.meta.path), '..', '..'));

async function run(
  args: readonly string[],
  env: Record<string, string>,
): Promise<{ code: number; err: string; out: string }> {
  const base: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && !name.startsWith('FY_')) base[name] = value;
  const proc = Bun.spawn([...command, ...args], {
    env: { ...base, NO_COLOR: '1', ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, err, out };
}

describe('fy acp refusals (SIT)', () => {
  it('refuses the owner credential, saying why, and starts nothing', async () => {
    const result = await run(['acp'], {
      FY_TOKEN: 'fyo_owner',
      FY_AGENT_MODE: 'strict',
      FY_AGENT_HOME: '/nonexistent',
    });
    should(result.code).equal(2);
    should(result.err).containEql('never runs with the owner');
    should(result.err).not.containEql('fyo_owner');
    should(result.out).equal('');
  });

  it('refuses --as-owner and any argument', async () => {
    const asOwner = await run(['--as-owner', 'acp'], {});
    should(asOwner.code).equal(2);
    should(asOwner.err).containEql('--as-owner is refused');
    const extra = await run(['acp', 'bogus'], {});
    should(extra.code).equal(2);
    should(extra.err).containEql('takes no arguments');
  });
});
