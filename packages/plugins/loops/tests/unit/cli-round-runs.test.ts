import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildRunVerbs } from '../../cli/lib/run-commands.ts';
import { CONFIG } from '../support/rounds-rig.ts';

const ROW = {
  task: 'F12',
  project: 'unfiled',
  lead: 'fy-lead',
  state: 'active',
  pause: 'none',
  reason: null,
  config: CONFIG,
  startedAt: 1,
  generation: 1,
  endedAt: null,
};

function rig(row: object = ROW) {
  const sent: { route: string; init: { params?: Record<string, string>; body?: unknown } }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init: never) => {
      sent.push({ route, init });
      return row;
    },
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const verbs = buildRunVerbs(client, io);
  return {
    sent,
    out,
    err,
    run: (verb: keyof typeof verbs, args: readonly string[], options: VerbInvocation['options'] = {}) =>
      verbs[verb]({ args, options } as VerbInvocation),
  };
}

describe('fy round start | stop | status', () => {
  test('start sends the runtimes, the folder and the repository as one body', async () => {
    const r = rig();
    const code = await r.run('round start', ['F12'], {
      folder: '/work/lead',
      builder: 'claude-build',
      reviewer: ['codex-a', 'glm-b'],
      repo: 'o/r',
      branch: 'work/x',
      fixer: 'claude-fix',
    });
    expect(code).toBe(0);
    expect(r.sent[0]?.route).toBe('POST /v1/rounds/:task/start');
    expect(r.sent[0]?.init.body).toEqual({
      folder: '/work/lead',
      runtimes: { builder: 'claude-build', fixer: 'claude-fix', reviewers: ['codex-a', 'glm-b'] },
      repo: { owner: 'o', name: 'r' },
      branch: 'work/x',
    });
    expect(r.out[0]).toContain('F12  active');
  });

  test.each([
    [{ builder: 'a', reviewer: 'b' }, '--folder'],
    [{ folder: '/w', reviewer: 'b' }, '--builder'],
    [{ folder: '/w', builder: 'a' }, '--reviewer'],
    [{ folder: '/w', builder: 'a', reviewer: 'b', repo: 'nope' }, '--repo is owner/name'],
  ])('a start that is missing words is usage, and nothing is sent', async (options, sentence) => {
    const r = rig();
    expect(await r.run('round start', ['F12'], options as never)).toBe(2);
    expect(r.err.join('')).toContain(sentence);
    expect(r.sent).toEqual([]);
  });

  test('a run pausing for an emergency says so (a run that goes on, or one the pause already ended, does not)', async () => {
    const held = rig({ ...ROW, pause: 'held' });
    await held.run('round status', ['F12']);
    expect(held.out[0]).toContain('F12  active (pausing for an emergency: held)');
    const ended = rig({ ...ROW, state: 'stopped', pause: 'held' });
    await ended.run('round status', ['F12']);
    expect(ended.out[0]).not.toContain('pausing');
    const going = rig();
    await going.run('round status', ['F12']);
    expect(going.out[0]).not.toContain('paused');
  });

  test('stop sends the reason, status reads, and both name the task', async () => {
    const r = rig();
    await r.run('round stop', ['F12'], { reason: 'wrong approach' });
    expect(r.sent[0]?.init.body).toEqual({ reason: 'wrong approach' });
    await r.run('round status', ['F12'], { json: true });
    expect(r.sent[1]?.route).toBe('GET /v1/rounds/:task/run');
    expect(JSON.parse(r.out[1] ?? '{}').state).toBe('active');
    expect(await r.run('round status', [])).toBe(2);
  });
});
