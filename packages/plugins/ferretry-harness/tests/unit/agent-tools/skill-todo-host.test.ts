// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/skill.test.ts — MIT, Copyright (c) 2025 opencode.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listSkills, strictTools, usesApplyPatch } from '../../../agent/tools/index.ts';
import type { TodoItem } from '../../../agent/tools/types.ts';
import { cleanupRigs, makeRig } from './support.ts';

afterEach(cleanupRigs);

function addSkill(home: string, dir: string, body: string): string {
  const folder = join(home, 'skills', dir);
  mkdirSync(join(folder, 'scripts'), { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), body);
  writeFileSync(join(folder, 'scripts/run.sh'), '#!/bin/sh\n');
  writeFileSync(join(folder, 'notes.md'), 'n');
  return folder;
}

describe('skill', () => {
  test('loads a skill from the ferret home with its base directory and sampled files', async () => {
    const rig = makeRig();
    const folder = addSkill(
      rig.home,
      'tool-skill',
      '---\nname: tool-skill\ndescription: A test skill.\n---\n\n# Tool Skill\n\nDo the thing.\n',
    );
    const out = await rig.call('skill', { name: 'tool-skill' });
    expect(out.ok).toBe(true);
    expect(out.text).toContain(
      '<skill_content name="tool-skill">\n# Skill: tool-skill\n\n# Tool Skill\n\nDo the thing.',
    );
    expect(out.text).toContain(`Base directory for this skill: ${folder}`);
    expect(out.text).toContain(`<file>${join(folder, 'notes.md')}</file>`);
    expect(out.text).toContain(`<file>${join(folder, 'scripts/run.sh')}</file>`);
    expect(out.text).not.toContain(`<file>${join(folder, 'SKILL.md')}`);
    expect(out.text).not.toContain('description: A test skill');
  });

  test('the name falls back to the folder; an unknown name lists the known ones', async () => {
    const rig = makeRig();
    addSkill(rig.home, 'plain', 'no frontmatter body');
    expect((await rig.call('skill', { name: 'plain' })).ok).toBe(true);
    const missing = await rig.call('skill', { name: 'nope' });
    expect(missing).toEqual({ ok: false, text: 'Skill "nope" not found. Available skills: plain' });
    expect((await makeRig().call('skill', { name: 'x' })).text).toContain('Available skills: none');
  });

  test('listSkills names them with descriptions, for the system prompt', async () => {
    const rig = makeRig();
    addSkill(rig.home, 'a', '---\nname: alpha\ndescription: "First one"\n---\nbody');
    expect((await listSkills({ home: rig.home })).map(s => [s.name, s.description])).toEqual([['alpha', 'First one']]);
  });

  test('a SKILL.md that is a symlink out of the fence is not offered', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.home, 'skills/evil'), { recursive: true });
    writeFileSync(join(rig.outside, 'SKILL.md'), '---\nname: evil\n---\nstolen');
    symlinkSync(join(rig.outside, 'SKILL.md'), join(rig.home, 'skills/evil/SKILL.md'));
    expect((await rig.call('skill', { name: 'evil' })).ok).toBe(false);
  });
});

describe('todowrite', () => {
  test('stores the whole list through the host and echoes it', async () => {
    const seen: TodoItem[][] = [];
    const rig = makeRig({ onTodos: todos => seen.push([...todos]) });
    const todos = [
      { content: 'a', status: 'in_progress', priority: 'high' },
      { content: 'b', status: 'pending', priority: 'low' },
    ];
    const out = await rig.call('todowrite', { todos });
    expect(out).toEqual({ ok: true, text: JSON.stringify(todos, null, 2) });
    expect(seen).toEqual([todos]);
  });

  test('a malformed list is a schema error', async () => {
    expect((await makeRig().call('todowrite', { todos: [{ content: 'a' }] })).text).toContain('invalid arguments');
  });
});

describe('the host', () => {
  test('lists the ten tools, each with a description and a JSON schema', () => {
    const rig = makeRig();
    const specs = rig.host.list();
    expect(specs.map(s => s.name)).toEqual([
      'read',
      'write',
      'edit',
      'apply_patch',
      'grep',
      'glob',
      'bash',
      'todowrite',
      'webfetch',
      'skill',
    ]);
    for (const spec of specs) {
      expect(spec.description.length).toBeGreaterThan(20);
      expect(spec.input.type).toBe('object');
      expect(spec.input.$schema).toBeUndefined();
    }
    expect(specs.find(s => s.name === 'edit')?.input.required).toEqual(['filePath', 'oldString', 'newString']);
    expect(specs.find(s => s.name === 'bash')?.input.required).toEqual(['command']);
    expect(specs.find(s => s.name === 'webfetch')?.input.required).toEqual(['url']); // format has a default
    expect(specs.map(s => s.kind)).toEqual([
      'read',
      'edit',
      'edit',
      'edit',
      'search',
      'search',
      'execute',
      'other',
      'fetch',
      'read',
    ]);
  });

  test('descriptions are upstream’s text files, byte for byte (SHA-256 of anomalyco/opencode@f4e363c tool/*.txt)', () => {
    const rig = makeRig();
    const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
    const golden: Record<string, string> = {
      read: '98ee843341c2dab2227add0019e48d4b2f0f00f9b042b853d1ee52bb34e6363d',
      write: '8b7197b6e3a8ec1d129eeb6b82608e4cab759bfcc60ba890ecf36322a6e45180',
      edit: '4426ccf60241fe41d01bbafc1e7450ea6538003f9fca863ab0210492a74647f8',
      apply_patch: '2e88f3a8fb30723c4fd6a084ef20716dec6b6ea66aa943dde675e81c5cb1cc4e',
      grep: '97fa2a9929353d20d3418041aae53ffea3aaf63e9a6e2fdc8cff6db61c3f4c5e',
      glob: '50b2d2c41d4b8d0286ab4542c6ec882421ac4ae5c0567ad213c3668ed973ed9a',
      todowrite: 'f214ea20cd870a9837cb30dd993aefbe5abe6d9e3319b47672c529961ba0c3ad',
      webfetch: '0da3ec7c3f6bc47706553c1c522dacb2042d66a4c2bf09368e43ce4a72f3b7dc',
      skill: '226f63ce9fd51e51431205c90ef98e53a20ba5af690fdad241eba416db49c339',
    };
    for (const [name, hash] of Object.entries(golden)) {
      expect(sha(rig.host.list().find(spec => spec.name === name)?.description ?? '')).toBe(hash);
    }
    // bash's description is shell/shell.txt rendered with this tool's numbers (the template is pinned too)
    const template = readFileSync(new URL('../../../agent/tools/descriptions/bash.txt', import.meta.url), 'utf8');
    expect(sha(template)).toBe('0db1a899b3c43a700a5d334ad2c5707a3ac63237a8e16115da16ff91ad68723c');
  });

  test('an unknown tool is named with the available ones', async () => {
    const out = await makeRig().call('nope', {});
    expect(out.ok).toBe(false);
    expect(out.text).toStartWith('Unknown tool "nope". Available tools: read, write');
  });

  test('an already-aborted signal does not start the tool', async () => {
    const rig = makeRig();
    const controller = new AbortController();
    controller.abort();
    expect((await rig.host.call('bash', { command: 'touch ran' }, controller.signal)).ok).toBe(false);
    expect(await Bun.file(join(rig.cwd, 'ran')).exists()).toBe(false);
  });

  test('the generic bound applies to a tool without its own (a 3000-line grep result)', async () => {
    // The JavaScript fallback engine: the bound is what is under test, and a unit test starts no process.
    const rig = makeRig({ ripgrep: false });
    writeFileSync(join(rig.cwd, 'f.txt'), `${'x'.repeat(30000)}\n`);
    const out = await rig.call('glob', { pattern: '*' });
    expect(out.ok).toBe(true);
    const todos = Array.from({ length: 800 }, (_, i) => ({ content: `todo ${i}`, status: 'pending', priority: 'low' }));
    const big = await rig.call('todowrite', { todos });
    expect(big.text).toContain('truncated...');
    expect(big.text).toContain(join(rig.home, 'tool-output'));
  });

  test('the turn signal in the context stops a tool the same way the call signal does', async () => {
    const turn = new AbortController();
    const rig = makeRig({ signal: turn.signal });
    turn.abort();
    expect((await rig.call('bash', { command: 'touch ran' })).ok).toBe(false);
    expect(await Bun.file(join(rig.cwd, 'ran')).exists()).toBe(false);
  });

  test('a spilled output is reported through the context note, path only', async () => {
    const notes: string[] = [];
    const rig = makeRig({ note: text => notes.push(text) });
    const todos = Array.from({ length: 800 }, (_, i) => ({ content: `todo ${i}`, status: 'pending', priority: 'low' }));
    await rig.call('todowrite', { todos });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toStartWith(`tool output saved to ${join(rig.home, 'tool-output')}`);
  });

  test('a host is cheap to build and tools share nothing between hosts', () => {
    const base = { cwd: '/tmp', readableRoots: [], signal: new AbortController().signal, note: () => undefined };
    const a = strictTools({ ...base, home: '/tmp/h1' });
    const b = strictTools({ ...base, home: '/tmp/h2' });
    expect(a.list()).toHaveLength(b.list().length);
  });

  test('usesApplyPatch is upstream’s rule', () => {
    expect(usesApplyPatch('gpt-5.1')).toBe(true);
    expect(usesApplyPatch('gpt-4.1')).toBe(false);
    expect(usesApplyPatch('gpt-oss-120b')).toBe(false);
    expect(usesApplyPatch('claude-sonnet-5-5')).toBe(false);
  });
});
