import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildRebuildVerbs } from '../../cli/lib/rebuild-commands.ts';
import { weighExample } from '../../daemon/lib/rebuild/words.ts';

const RECEIPT = { task: 'F12', round: 3, same: false };

function rig(files: Record<string, string> = {}) {
  const sent: { route: string; body: unknown }[] = [];
  const tasks: unknown[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init: { body?: unknown; params?: { task?: unknown } } = {}) => {
      sent.push({ route, body: init.body });
      tasks.push(init.params?.task);
      return RECEIPT;
    },
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const readText = async (path: string): Promise<string> => {
    const text = files[path];
    if (text === undefined) throw new Error('no such file');
    return text;
  };
  const verbs = buildRebuildVerbs(client, io, readText);
  const run = (verb: keyof typeof verbs, args: readonly string[], options: VerbInvocation['options'] = {}) =>
    verbs[verb]({ args, options } as VerbInvocation);
  return { sent, tasks, out, err, run };
}

describe('fy round weigh', () => {
  test('sends the weighing of the file and says it was recorded', async () => {
    const weighing = weighExample('a'.repeat(40));
    const r = rig({ 'w.json': JSON.stringify(weighing) });
    expect(await r.run('round weigh', ['F12'], { file: 'w.json' })).toBe(0);
    expect(r.sent).toEqual([{ route: 'POST /v1/rounds/:task/weigh', body: weighing }]);
    expect(r.out.join('')).toContain('recorded for F12 round 3');
  });

  test('refuses a file that is missing, not JSON or not a weighing, and sends nothing', async () => {
    const r = rig({ 'bad.json': '{nope', 'odd.json': '{"sha":"x"}' });
    for (const file of ['gone.json', 'bad.json', 'odd.json'])
      expect(await r.run('round weigh', ['F12'], { file })).toBe(2);
    expect(await r.run('round weigh', ['F12'])).toBe(2);
    expect(r.sent).toEqual([]);
    expect(r.err.join('')).toContain('is not JSON');
  });
});

describe('a task written with its &', () => {
  test('is the same task for weigh, checkpoint and redesign', async () => {
    const r = rig({ 'w.json': JSON.stringify(weighExample('a'.repeat(40))) });
    await r.run('round weigh', ['&F12'], { file: 'w.json' });
    await r.run('round checkpoint', ['&F12'], { answer: 'go-on', why: 'fine' });
    await r.run('round redesign', ['&F12'], { keep: true, why: 'fine' });
    await r.run('round weigh', ['F12'], { file: 'w.json' });
    expect(r.tasks).toEqual(['F12', 'F12', 'F12', 'F12']);
    expect(await r.run('round checkpoint', ['&'], { answer: 'go-on', why: 'x' })).toBe(2);
  });
});

describe('fy round checkpoint', () => {
  test('sends the answer and the reasons, and refuses an answer it does not know', async () => {
    const r = rig();
    expect(await r.run('round checkpoint', ['F12'], { answer: 'not-worth-it', why: 'too dear' })).toBe(0);
    expect(r.sent[0]?.body).toEqual({ answer: 'not-worth-it', why: 'too dear' });
    expect(await r.run('round checkpoint', ['F12'], { answer: 'maybe', why: 'x' })).toBe(2);
    expect(await r.run('round checkpoint', ['F12'], { answer: 'go-on' })).toBe(2);
    expect(r.sent.length).toBe(1);
  });
});

describe('fy round redesign', () => {
  test('keeps, or sends the text of the page', async () => {
    const r = rig({ 'page.md': 'build it as a queue' });
    expect(await r.run('round redesign', ['F12'], { keep: true, why: 'fine' })).toBe(0);
    expect(await r.run('round redesign', ['F12'], { new: 'page.md', why: 'wrong shape' })).toBe(0);
    expect(r.sent.map(each => each.body)).toEqual([
      { answer: 'keep', why: 'fine' },
      { answer: 'new', why: 'wrong shape', page: 'build it as a queue' },
    ]);
  });

  test('wants exactly one of --keep and --new, a reason, and a page of 8000 characters at most', async () => {
    const r = rig({ 'page.md': 'x'.repeat(8001) });
    expect(await r.run('round redesign', ['F12'], { keep: true, new: 'page.md', why: 'w' })).toBe(2);
    expect(await r.run('round redesign', ['F12'], { why: 'w' })).toBe(2);
    expect(await r.run('round redesign', ['F12'], { keep: true })).toBe(2);
    expect(await r.run('round redesign', ['F12'], { new: 'page.md', why: 'w' })).toBe(2);
    expect(r.err.join('')).toContain('shorten it');
    expect(r.sent).toEqual([]);
  });
});

describe('a file that is too long', () => {
  test('is refused with the size it may have and what to shorten, and nothing is sent', async () => {
    const r = rig({ 'big.md': 'x'.repeat(512 * 1024 + 1) });
    expect(await r.run('round redesign', ['F12'], { new: 'big.md', why: 'wrong shape' })).toBe(2);
    expect(r.err.join('')).toContain('big.md is longer than 524288 bytes: shorten the design page');
    expect(r.sent).toEqual([]);
  });
});
