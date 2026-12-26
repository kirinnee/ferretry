/** A DIAGNOSTIC step, never in the table: what the profile and component commands say on a live daemon (used to write step 11). */
import { type Facts, type StepDef } from '../ctx.ts';

export const x2: StepDef = {
  id: 'x2',
  name: 'Probe: profile and component commands',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const out: Record<string, string> = {};
    const run = (label: string, args: string[], input?: string): void => {
      const ran = ctx.world.fy(args, input === undefined ? {} : { input });
      out[label] = `rc=${String(ran.code)} ${(ran.out + ran.err).slice(0, 1500)}`;
    };
    run('runtime ls', ['runtime', 'ls']);
    const rt = ctx.world.fy(['runtime', 'ls']).out;
    const block = rt.split('\n').findIndex(l => l.startsWith(ctx.runtime));
    const profile = /Profile: (\S+)/u.exec(rt.split('\n')[block + 1] ?? '')?.[1] ?? '';
    out.profile = profile;
    run('profile show', ['profile', 'show', profile]);
    run('claude settings ls', ['harness', 'claude-code', 'settings', 'ls']);
    run('claude hooks ls', ['harness', 'claude-code', 'hooks', 'ls']);
    run('codex settings ls', ['harness', 'codex', 'settings', 'ls']);
    run('codex hooks ls', ['harness', 'codex', 'hooks', 'ls']);
    run('mcp show', ['mcp', 'show', 'ferretry']);
    run('claude settings add help', ['harness', 'claude-code', 'hooks', 'add', '--help']);
    const profileFile = await ctx.world.api('GET', `/v1/config/file?path=profiles/${profile}.yaml`);
    out['profile file'] = profileFile.text.slice(0, 900);
    run('config ls', ['config', 'ls']);
    const runtimeFile = await ctx.world.api('GET', `/v1/config/file?path=runtimes/${ctx.runtime}.yaml`);
    out['runtime file'] = runtimeFile.text.slice(0, 800);
    return { results: Object.entries(out).map(([k, v]) => `## ${k}\n${v}`) };
  },
};
