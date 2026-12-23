import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProviderError, type ModelMessage, type ToolHost, type ToolOutcome } from '../../../contract/index.ts';
import { freeMode } from '../../../agent/modes/free/index.ts';
import { bashCall, emptyHost, Loop, never, rig, spec, type Rig } from '../../support/free/loop.ts';
import { cleanScratch } from '../../support/free/tmp.ts';

cleanScratch();

const text = (m: ModelMessage | undefined): string => JSON.stringify(m);
const fileOf = (r: Rig): { messages: ModelMessage[] } =>
  JSON.parse(readFileSync(join(r.sessionDir, 'transcript.json'), 'utf8'));
const lastGood = (r: Rig): { messages: ModelMessage[] } =>
  JSON.parse(readFileSync(join(r.sessionDir, '.state', 'transcript.last_good.json'), 'utf8'));
const content = (m: ModelMessage | undefined): string =>
  m?.role === 'user' && typeof m.content === 'string' ? m.content : '';

async function bash(r: Rig, host: ToolHost, command: string): Promise<string> {
  const out = await r.driver.tools(host).call('bash', { command, description: 'x' }, never);
  return out.text;
}

/** A model call that ran one bash command, and its result. */
async function oneCall(r: Rig, loop: Loop, id: string, command: string): Promise<void> {
  await loop.prepare();
  loop.answer(bashCall(id, command));
  loop.result(id, await bash(r, emptyHost, command));
}

describe('the first message and the files', () => {
  test('the first call writes transcript.json; the first user message carries the <context> block then the request', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('fix the bug');
    const sent = await loop.prepare();
    expect(sent.length).toBe(1);
    const first = content(sent[0]);
    expect(first).toStartWith('<context>\n<environment>\ncwd: ');
    expect(first).toContain('os: Linux 7.0 (x64)');
    expect(first).toContain('date: 2026-12-08');
    expect(first).toContain(`git repository: ${r.env.cwd}`);
    expect(first).toEndWith('</context>\n\nfix the bug');
    expect(fileOf(r).messages).toEqual(sent as never);
  });

  test('instruction files and skills come from the agent core, each file cut at 40 000', async () => {
    const r = rig({
      files: [
        { path: '/h/AGENTS.md', scope: 'user', text: 'prefer jq' },
        { path: '/w/AGENTS.md', scope: 'project', text: `${'p'.repeat(40_000)}OVER` },
      ],
      skills: [{ name: 'deploy', description: 'ship it', path: '/s/deploy/SKILL.md' }],
    });
    const loop = new Loop(r);
    loop.prompt('task');
    const first = content((await loop.prepare())[0]);
    expect(first).toContain('<user_instructions path="/h/AGENTS.md">\nprefer jq\n</user_instructions>');
    expect(first).toContain(`${'p'.repeat(40_000)}\n…[truncated; full file: /w/AGENTS.md]`);
    expect(first).not.toContain('OVER');
    expect(first).toContain('- deploy: ship it (/s/deploy/SKILL.md)');
  });

  test("the system prompt names this session's transcript.json and the contract's image part", async () => {
    const r = rig();
    const prompt = await r.driver.system(r.env);
    expect(prompt).toContain(`stored in ${join(r.sessionDir, 'transcript.json')}.`);
    expect(prompt).toContain('add it as an image part, {"type": "image", "mediaType"');
    expect(prompt).not.toContain('{image_part}');
  });

  test('the tool list is bash alone, whatever the host offers', () => {
    const r = rig();
    const host: ToolHost = {
      list: () => [spec('read'), spec('files__read')],
      call: async () => ({ ok: true, text: '' }),
    };
    expect(
      r.driver
        .tools(host)
        .list()
        .map(t => t.name),
    ).toEqual(['bash']);
  });

  test('a first message that is not the same shape as text still takes the block', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.messages = [
      {
        role: 'user',
        content: [
          { type: 'image', mediaType: 'image/png', data: 'AA==' },
          { type: 'text', text: 'look' },
        ],
      },
    ];
    loop.turn = 1;
    const first = (await loop.prepare())[0] as Extract<ModelMessage, { role: 'user' }>;
    expect(first.content).toEqual([
      { type: 'image', mediaType: 'image/png', data: 'AA==' },
      { type: 'text', text: expect.stringMatching(/^<context>[\s\S]*<\/context>\n\nlook$/) },
    ]);
  });

  test('no messages at all is left alone', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.turn = 1;
    expect(await loop.prepare()).toEqual([]);
  });
});

describe('the model edits transcript.json with jq, and the next call sends the edit', () => {
  test('an edit made while idle is what the next call sends, with a note and the new messages after it', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await oneCall(r, loop, 'c1', 'true');
    await loop.endTurn();
    await loop.prepare(); // the file now holds the whole history
    const before = fileOf(r).messages.length;

    // the model drops everything but the first message, with jq
    const file = join(r.sessionDir, 'transcript.json');
    const trimmed = Bun.spawn(['jq', '{messages: [.messages[0]]}', file], { stdout: 'pipe' });
    writeFileSync(file, await new Response(trimmed.stdout).text());

    loop.answer([{ type: 'text', text: 'done' }]);
    loop.prompt('and now?');
    const next = await loop.prepare();
    expect(next.length).toBe(4); // first, the answer and the prompt that came after the file was written, then the note
    expect(text(next[0])).toContain('task');
    expect(next[1]).toEqual({ role: 'assistant', parts: [{ type: 'text', text: 'done' }] });
    expect(content(next[2])).toBe('and now?');
    expect(content(next[3])).toContain(
      `[harness] loaded your edited transcript.json (${before} -> 1 items; the 2 items of the current turn were appended after them).`,
    );
    expect(fileOf(r).messages).toEqual(next as never);
  });

  test('mid-turn: the model edits through its bash tool; what the turn produced is kept after the edit', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    loop.answer(bashCall('c1', 'x'));
    const file = join(r.sessionDir, 'transcript.json');
    loop.result(
      'c1',
      await bash(r, emptyHost, `jq '{messages: [.messages[0]]}' ${file} > ${file}.new && mv ${file}.new ${file}`),
    );
    const next = await loop.prepare();
    expect(next.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(text(next[3])).toContain('[harness] loaded your edited transcript.json (1 -> 1 items; the 2 items');
  });

  test('a file that is not JSON leaves the history alone and says so', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    writeFileSync(join(r.sessionDir, 'transcript.json'), '{"messages": [');
    const next = await loop.prepare();
    expect(next.length).toBe(2);
    expect(content(next[1])).toStartWith('[harness] transcript.json was edited but could not be loaded (');
    // the file is written again from the history, so the model finds it whole
    expect(fileOf(r).messages.length).toBe(2);
  });

  test('a message that is not one of the contract says which one, and is not sent', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    writeFileSync(
      join(r.sessionDir, 'transcript.json'),
      JSON.stringify({ messages: [{ role: 'user', content: 'a' }, { role: 'bot' }] }),
    );
    const next = await loop.prepare();
    expect(content(next.at(-1))).toContain('messages[1] is not a message');
  });

  test('an untouched file is not an edit', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    loop.answer([{ type: 'text', text: 'ok' }]);
    const next = await loop.prepare();
    expect(next.length).toBe(3); // the prompt, the answer and the status line
    expect(JSON.stringify(next)).not.toContain('loaded your edited');
  });
});

describe('a provider 400 on an edit restores the last accepted transcript', () => {
  async function editedAfterTwoCalls() {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await oneCall(r, loop, 'c1', 'true');
    await oneCall(r, loop, 'c2', 'true');
    const before = loop.messages.length;
    const file = join(r.sessionDir, 'transcript.json');
    // the model deletes the answer of the first call but keeps its result: an orphan the provider will refuse
    const edited = fileOf(r);
    edited.messages.splice(1, 1);
    writeFileSync(file, JSON.stringify(edited));
    const sent = await loop.prepare();
    return { r, loop, before, sent, file };
  }

  test('restored, noted with the provider words, then the retry sends the good history plus what the turn added', async () => {
    const { r, loop, sent } = await editedAfterTwoCalls();
    expect(text(sent.at(-1))).toContain('loaded your edited transcript.json');
    const verdict = await r.driver.onProviderError?.(
      new ProviderError('messages.1: tool_result without a tool_use', 'bad-request', { status: 400 }),
    );
    expect(verdict).toBe('retry');
    const retry = await loop.prepare(); // the loop still holds the refused history; the driver's answer replaces it
    expect(retry.map(m => m.role).slice(0, 3)).toEqual(['user', 'assistant', 'tool']);
    expect(text(retry.at(-1))).toContain(
      '[harness] the API rejected your edited transcript (HTTP 400); the last accepted transcript was restored. Error: messages.1: tool_result without a tool_use',
    );
    expect(text(retry.at(-1))).not.toContain('loaded your edited');
    expect(fileOf(r).messages).toEqual(retry as never);
    expect(retry.filter(m => m.role === 'assistant').length).toBe(2);
  });

  test('a 400 when nothing was edited is not blamed on an edit', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    expect(await r.driver.onProviderError?.(new ProviderError('bad', 'bad-request', { status: 400 }))).toBe('fail');
  });

  test('other kinds of error are the loop’s to handle', async () => {
    const { r } = await editedAfterTwoCalls();
    expect(await r.driver.onProviderError?.(new ProviderError('slow', 'rate-limit', { status: 429 }))).toBe('fail');
    expect(await r.driver.onProviderError?.(new ProviderError('no', 'auth', { status: 401 }))).toBe('fail');
  });

  test('a 422 that blames something other than the messages is not the edit', async () => {
    const { r } = await editedAfterTwoCalls();
    expect(
      await r.driver.onProviderError?.(
        new ProviderError('tools[0].name: missing field', 'bad-request', { status: 422 }),
      ),
    ).toBe('fail');
  });

  test('an accepted edit becomes the last good one', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await oneCall(r, loop, 'c1', 'true');
    const file = join(r.sessionDir, 'transcript.json');
    const first = fileOf(r);
    writeFileSync(file, JSON.stringify({ messages: [first.messages[0]] }));
    await loop.prepare(); // sends the edit...
    loop.answer([{ type: 'text', text: 'fine' }]); // ...and the provider takes it
    const next = await loop.prepare();
    // the edited history as it was sent: the prompt, what the turn added after the edit, and the note about it
    expect(lastGood(r).messages.length).toBe(4);
    expect(text(lastGood(r).messages[3])).toContain('loaded your edited transcript.json');
    expect(next.length).toBeGreaterThan(4);
  });

  test('a 400 with no good copy to go back to fails', async () => {
    const { r } = await editedAfterTwoCalls();
    const { rmSync } = await import('node:fs');
    rmSync(join(r.sessionDir, '.state', 'transcript.last_good.json'));
    expect(await r.driver.onProviderError?.(new ProviderError('bad', 'bad-request', { status: 400 }))).toBe('fail');
  });
});

describe('one emergency compaction on a context overflow', () => {
  async function longSession(calls = 10) {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    for (let i = 0; i < calls; i += 1) await oneCall(r, loop, `c${i}`, `echo ${i}`);
    return { r, loop };
  }

  test('the middle becomes one note, the history is backed up, and the loop gets the new history', async () => {
    const { r, loop } = await longSession();
    const sent = await loop.prepare();
    const compacted = await r.driver.compactNow(never);
    expect(compacted).toBeDefined();
    expect(compacted?.messages.length).toBeLessThan(sent.length);
    expect(compacted?.messages[0]).toEqual(sent[0] as never);
    expect(content(compacted?.messages[1])).toContain('[harness] emergency compaction');
    expect(compacted?.compaction).toEqual({
      trigger: 'overflow',
      tokensBefore: 1000,
      tokensAfter: expect.any(Number),
    });
    expect(compacted?.compaction.tokensAfter).toBeLessThan(1000);
    expect(existsSync(join(r.sessionDir, '.state', 'transcript.before_compaction_t001.json'))).toBe(true);
    expect(fileOf(r).messages).toEqual(compacted?.messages as never);
    // the retry sends what compaction left, with no edit noted
    loop.messages = [...(compacted?.messages ?? [])];
    const retry = await loop.prepare();
    expect(retry.length).toBe(compacted?.messages.length as number);
  });

  test('only once for an overflow; after an accepted call the allowance is back', async () => {
    const { r, loop } = await longSession(14);
    await loop.prepare();
    const first = await r.driver.compactNow(never);
    expect(first).toBeDefined();
    expect(await r.driver.compactNow(never)).toBeUndefined();
    loop.messages = [...(first?.messages ?? [])];
    await loop.prepare(); // the retry
    loop.answer(bashCall('z', 'x'));
    loop.result('z', await bash(r, emptyHost, 'echo z'));
    for (let i = 0; i < 12; i += 1) await oneCall(r, loop, `d${i}`, `echo ${i}`);
    await loop.prepare();
    expect(await r.driver.compactNow(never)).toBeDefined();
  });

  test('a history too short to cut, or none yet, has nothing to give', async () => {
    const r = rig();
    expect(await r.driver.compactNow(never)).toBeUndefined();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    expect(await r.driver.compactNow(never)).toBeUndefined();
  });

  test('without a provider-reported size the sizes are the rough ones', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    for (let i = 0; i < 8; i += 1) {
      await loop.prepare();
      loop.messages.push({ role: 'assistant', parts: bashCall(`c${i}`, `echo ${i}`) });
      loop.result(`c${i}`, 'x'.repeat(4000));
    }
    await loop.prepare();
    const compacted = await r.driver.compactNow(never);
    expect(compacted?.compaction.tokensBefore).toBeGreaterThan(compacted?.compaction.tokensAfter ?? Infinity);
    expect(compacted?.compaction.tokensBefore).toBeGreaterThan(1000);
  });
});

describe('the status line, resuming and the notes', () => {
  test('after a model call the next call carries the status line, from the provider counts only', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await oneCall(r, loop, 'c1', 'true');
    const next = await loop.prepare();
    expect(content(next.at(-1))).toBe(
      '[harness] turn 1 | context 1,000 / 200,000 tokens | total in 1,000 (cached 400) out 50 | $0.01 | 0.0 min elapsed',
    );
  });

  test('no cost when the provider reported none; the minutes are the clock', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    loop.answer(bashCall('c1', 'true'), { input: 5, output: 1, cached: 0, cost: undefined } as never);
    loop.result('c1', 'ok');
    r.clock.t += 90_000;
    const next = await loop.prepare();
    expect(content(next.at(-1))).toBe(
      '[harness] turn 1 | context 5 / 200,000 tokens | total in 5 (cached 0) out 1 | 1.5 min elapsed',
    );
  });

  test('the end of a turn leaves its line for the first call of the next, once', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await oneCall(r, loop, 'c1', 'true');
    loop.answer([{ type: 'text', text: 'done' }]);
    await loop.endTurn(180_000);
    loop.prompt('more');
    const next = await loop.prepare();
    const lines = next.filter(m => content(m).startsWith('[harness] turn')).map(content);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain('| 3.0 min elapsed');
    const again = await loop.prepare();
    expect(again.filter(m => content(m).startsWith('[harness] turn')).length).toBe(1);
  });

  test('the status line can be turned off', async () => {
    const r = rig({ options: { statusLine: false } });
    const loop = new Loop(r);
    loop.prompt('task');
    await oneCall(r, loop, 'c1', 'true');
    await loop.endTurn();
    const next = await loop.prepare();
    expect(JSON.stringify(next)).not.toContain('[harness] turn');
  });

  test('a new driver over the same folder resumes: the file is the history, and what the journal has beyond it is added', async () => {
    const root = rig().root;
    const first = rig({ root });
    const loop = new Loop(first);
    loop.prompt('task');
    await oneCall(first, loop, 'c1', 'true');
    await oneCall(first, loop, 'c2', 'true');
    const journal: ModelMessage[] = [...loop.messages, { role: 'user', content: 'carry on' }];
    await loop.prepare(); // the file now holds the history and the status line
    // the model trims the file while the process is down: the prompt and the status line stay
    const file = join(first.sessionDir, 'transcript.json');
    const kept = fileOf(first).messages;
    writeFileSync(file, JSON.stringify({ messages: [kept[0], kept.at(-1)] }));
    const second = rig({ root });
    const again = new Loop(second);
    again.messages = journal;
    again.turn = 2;
    const sent = await again.prepare();
    // what the journal has beyond the file is the new prompt only: what the model deleted stays deleted
    expect(sent.map(m => m.role)).toEqual(['user', 'user', 'user']);
    expect(content(sent[1])).toStartWith('[harness] turn 1');
    expect(content(sent[2])).toBe('carry on');
    // the first message already has its block: it is not added twice
    expect(content(sent[0]).match(/<context>/g)?.length).toBe(1);
  });

  test('a resumed session whose anchor is gone still takes the person’s new message', async () => {
    const root = rig().root;
    const first = rig({ root });
    const loop = new Loop(first);
    loop.prompt('task');
    await loop.prepare();
    const { rmSync } = await import('node:fs');
    rmSync(join(first.sessionDir, '.state', 'anchor'));
    const second = rig({ root });
    const again = new Loop(second);
    again.messages = [...loop.messages, { role: 'user', content: 'carry on' }];
    again.turn = 2;
    const sent = await again.prepare();
    expect(sent.map(content)).toEqual([expect.stringContaining('<context>'), 'carry on']);
  });

  test('a restart after a first turn of ONE call keeps the answer and the person’s new message', async () => {
    const root = rig().root;
    const first = new Loop(rig({ root }));
    first.prompt('task');
    // The loop journals what the mode handed back, the <context> block included.
    const journal: ModelMessage[] = [
      ...(await first.prepare()),
      { role: 'assistant', parts: [{ type: 'text', text: 'done' }] },
      { role: 'user', content: 'carry on' },
    ];
    const again = new Loop(rig({ root }));
    again.messages = journal;
    again.turn = 2;
    expect(await again.prepare()).toEqual(journal);
  });

  test('a file that cannot be read is not resumed: the loop’s history is used', async () => {
    const r = rig();
    mkdirSync(r.sessionDir, { recursive: true });
    writeFileSync(join(r.sessionDir, 'transcript.json'), '{nope');
    const loop = new Loop(r);
    loop.prompt('task');
    const sent = await loop.prepare();
    expect(content(sent[0])).toContain('<context>');
  });
});

describe('the bash tool through the mode', () => {
  test('the result ends with the exit line and the output is kept under log/outputs/t<turn>_c<k>.txt', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    const tools = r.driver.tools(emptyHost);
    const out = await tools.call('bash', { command: 'echo hello; exit 4', description: 'Say hello' }, never);
    expect(out).toEqual({ ok: true, text: expect.stringMatching(/^hello\n\[exit 4, \d+\.\ds\]$/) });
    expect(readFileSync(join(r.sessionDir, 'log', 'outputs', 't001_c1.txt'), 'utf8')).toBe(
      '$ echo hello; exit 4\nhello\n',
    );
    await tools.call('bash', { command: 'echo two', description: 'x' }, never);
    expect(existsSync(join(r.sessionDir, 'log', 'outputs', 't001_c2.txt'))).toBe(true);
    loop.answer([{ type: 'text', text: 'done' }]);
    loop.prompt('again');
    await loop.prepare();
    await tools.call('bash', { command: 'echo three', description: 'x' }, never);
    expect(existsSync(join(r.sessionDir, 'log', 'outputs', 't002_c1.txt'))).toBe(true);
  });

  test('a 120 s default, a per-call timeout, and a kill says so', async () => {
    const r = rig();
    const out = await r.driver
      .tools(emptyHost)
      .call('bash', { command: 'sleep 30', timeout_s: 1, description: 'Wait' }, never);
    expect(out).toEqual({ ok: true, text: '[killed after 1s timeout]' });
  });

  test('the default timeout is a setting', async () => {
    const r = rig({ options: { bashTimeoutS: 1 } });
    const out = await r.driver.tools(emptyHost).call('bash', { command: 'sleep 30', description: 'Wait' }, never);
    expect(out.text).toBe('[killed after 1s timeout]');
  });

  test('a bad call is answered to the model, not thrown', async () => {
    const r = rig();
    const tools = r.driver.tools(emptyHost);
    expect(await tools.call('bash', { description: 'x' }, never)).toMatchObject({
      ok: false,
      text: expect.stringContaining('missing or invalid argument(s) command'),
    });
    expect(await tools.call('bash', { command: 'ls', timeout_s: 0 }, never)).toMatchObject({
      ok: false,
      text: expect.stringContaining('between 1 and 86400'),
    });
    expect(await tools.call('nope', {}, never)).toEqual({ ok: false, text: 'unknown tool nope' });
    expect(await tools.call('bash', 'ls', never)).toMatchObject({ ok: false });
  });

  test('a long output is cut in the middle and says where the whole is', async () => {
    const r = rig({ options: { toolOutputMaxChars: 100 } });
    const out = await r.driver.tools(emptyHost).call('bash', { command: 'seq 1 2000', description: 'x' }, never);
    expect(out.text).toMatch(/\.\.\.|…\[\d+ chars truncated; full output: .*outputs\/t000_c1\.txt\]…/);
    expect(out.text.length).toBeLessThan(400);
  });

  test("the provider credential, its plan's variables and the daemon token are not in the command's environment", async () => {
    const r = rig();
    mkdirSync(r.env.home, { recursive: true });
    writeFileSync(
      join(r.env.home, 'provider-plan.json'),
      JSON.stringify({ wire: 'openai-chat', keyVar: 'PLAN_KEY', baseUrlVar: 'PLAN_URL' }),
    );
    const planned = rig({
      root: r.root,
      options: {
        env: {
          PATH: process.env.PATH,
          PLAN_KEY: 'k',
          PLAN_URL: 'u',
          ANTHROPIC_AUTH_TOKEN: 'sk',
          FY_TOKEN: 't',
          KEEP: 'yes',
        },
      },
    });
    const out = await bash(planned, emptyHost, 'env | grep -E "PLAN_|ANTHROPIC|FY_TOKEN" | wc -l; echo $KEEP');
    expect(out).toStartWith('0\nyes\n'); // the plan's variables, the secret and the daemon token are gone; the rest stays
    const guarded = await bash(r, emptyHost, 'env | grep -E "SECRET|FY_TOKEN|ANTHROPIC" | wc -l');
    expect(guarded).toStartWith('0\n');
  });

  test('a plan that is not readable names nothing', async () => {
    const r = rig();
    mkdirSync(r.env.home, { recursive: true });
    writeFileSync(join(r.env.home, 'provider-plan.json'), 'nope');
    expect(await bash(r, emptyHost, 'echo ok')).toStartWith('ok\n');
  });

  test('a cancelled call is a plain refusal to continue', async () => {
    const r = rig();
    const abort = new AbortController();
    const pending = r.driver.tools(emptyHost).call('bash', { command: 'sleep 30', description: 'x' }, abort.signal);
    await Bun.sleep(150);
    abort.abort();
    expect(await pending).toEqual({ ok: false, text: 'cancelled before the command finished' });
  });
});

describe('MCP from bash: the fy-mcp shim', () => {
  const calls: unknown[] = [];
  const host: ToolHost = {
    list: () => [
      {
        ...spec('files__read', 'Read a file.\nMore'),
        input: { type: 'object', properties: { path: { type: 'string' } } },
      },
      spec('broken__x'),
      spec('read'),
    ],
    call: async (name, input): Promise<ToolOutcome> => {
      calls.push({ name, input });
      if (name === 'broken__x') throw new Error('server did not start');
      const path = (input as { path?: string }).path;
      return path === 'missing' ? { ok: false, text: 'no such file' } : { ok: true, text: `contents of ${path}` };
    },
  };

  async function withShim(run: (r: Rig) => Promise<void>): Promise<void> {
    const r = rig();
    const loop = new Loop(r);
    r.driver.tools(host);
    loop.prompt('task');
    await loop.prepare();
    try {
      await run(r);
    } finally {
      r.driver.close();
    }
  }
  const sh = (r: Rig, command: string): Promise<string> => bash(r, host, command);
  const body = (s: string): string => s.replace(/\n?\[exit \d+, \d+\.\ds\]$/, '');
  const code = (s: string): number => Number(/\[exit (\d+),/.exec(s)?.[1]);

  test('the first message names the servers and the shim', async () => {
    const r = rig();
    const loop = new Loop(r);
    r.driver.tools(host);
    loop.prompt('task');
    const first = content((await loop.prepare())[0]);
    expect(first).toContain('<mcp_servers>');
    expect(first).toContain('- files\n- broken');
    expect(first).not.toContain('- read');
  });

  test("fy-mcp is first on the command's PATH and answers list, describe and call", () =>
    withShim(async r => {
      expect(await sh(r, 'command -v fy-mcp')).toStartWith(join(r.sessionDir, '.state', 'mcp', 'bin', 'fy-mcp'));
      const list = await sh(r, 'fy-mcp files');
      expect(body(list)).toBe('read — Read a file.');
      expect(code(list)).toBe(0);
      const described = await sh(r, 'fy-mcp files read');
      expect(described).toContain('input schema:');
      expect(described).toContain('"path"');
      const call = await sh(r, 'fy-mcp files read \'{"path":"a b.txt"}\'');
      expect(body(call)).toBe('contents of a b.txt');
      expect(code(call)).toBe(0);
      expect(calls.at(-1)).toEqual({ name: 'files__read', input: { path: 'a b.txt' } });
    }));

  test('arguments with quotes, dollars and newlines arrive intact (they never pass through another shell)', () =>
    withShim(async r => {
      const out = await sh(r, `fy-mcp files read '{"path":"it\\"s $HOME\\n$(date)"}'`);
      expect(body(out)).toBe('contents of it"s $HOME\n$(date)');
    }));

  test('a tool error exits 1, a bad call exits 2, a failing server exits 1', () =>
    withShim(async r => {
      const failed = await sh(r, 'fy-mcp files read \'{"path":"missing"}\'');
      expect([body(failed), code(failed)]).toEqual(['no such file', 1]);
      const noServer = await sh(r, 'fy-mcp nowhere');
      expect(body(noServer)).toBe('fy-mcp: no MCP server named nowhere. Servers: files, broken');
      expect(code(noServer)).toBe(2);
      expect(code(await sh(r, "fy-mcp files read '[1]'"))).toBe(2);
      expect(code(await sh(r, 'fy-mcp files nothing'))).toBe(2);
      const down = await sh(r, "fy-mcp broken x '{}'");
      expect([body(down), code(down)]).toEqual(['fy-mcp: server did not start', 1]);
      expect(code(await sh(r, 'fy-mcp'))).toBe(2);
    }));

  test('several at once do not mix up their answers', () =>
    withShim(async r => {
      const out = await sh(
        r,
        'for i in 1 2 3 4 5 6; do (fy-mcp files read "{\\"path\\":\\"p$i\\"}" > /dev/null; true) & done; wait; fy-mcp files read \'{"path":"last"}\'',
      );
      expect(body(out)).toBe('contents of last');
      expect(calls.filter(c => (c as { input: { path?: string } }).input.path?.startsWith('p')).length).toBe(6);
    }));

  test('closing the driver removes the mailbox', async () => {
    const r = rig();
    await bash(r, host, 'true');
    const shim = join(r.sessionDir, '.state', 'mcp', 'bin', 'fy-mcp');
    expect(existsSync(shim)).toBe(true);
    r.driver.close();
    expect(existsSync(shim)).toBe(false);
  });

  test('no MCP servers: no shim, no note', async () => {
    const r = rig();
    const loop = new Loop(r);
    r.driver.tools(emptyHost);
    loop.prompt('task');
    const first = content((await loop.prepare())[0]);
    await bash(r, emptyHost, 'true');
    expect(existsSync(join(r.sessionDir, '.state', 'mcp'))).toBe(false);
    expect(first).not.toContain('mcp_servers');
  });
});

describe('freeMode', () => {
  test('is a ModeDriver the loop can use as it stands', () => {
    const r = rig();
    const driver = freeMode(r.deps);
    expect(typeof driver.prepareCall).toBe('function');
    expect(typeof driver.compactNow).toBe('function');
    expect(typeof driver.onProviderError).toBe('function');
  });

  test('takes the command environment and the secret names from the deps the agent core passes', async () => {
    const r = rig();
    const driver = freeMode({
      ...r.deps,
      shellEnv: { PATH: process.env.PATH ?? '/usr/bin:/bin', FROM_CORE: 'yes' },
      secretVars: ['FROM_CORE'],
    });
    const out = await driver.tools(emptyHost).call('bash', { command: 'echo "[$FROM_CORE]"', description: 'x' }, never);
    expect(out.text).toStartWith('[]\n');
  });

  test('an explicit option beats what the deps carry', async () => {
    const r = rig();
    const driver = freeMode(
      { ...r.deps, shellEnv: { PATH: process.env.PATH ?? '/usr/bin:/bin', FROM_CORE: 'no' } },
      { env: { PATH: process.env.PATH, FROM_CORE: 'yes' } },
    );
    const out = await driver.tools(emptyHost).call('bash', { command: 'echo $FROM_CORE', description: 'x' }, never);
    expect(out.text).toStartWith('yes\n');
  });

  test('options still apply when the deps carry an empty environment', async () => {
    const r = rig();
    const driver = freeMode(r.deps, { env: { PATH: process.env.PATH, FROM_OPTION: 'yes' } });
    const out = await driver.tools(emptyHost).call('bash', { command: 'echo $FROM_OPTION', description: 'x' }, never);
    expect(out.text).toStartWith('yes\n');
  });
});
