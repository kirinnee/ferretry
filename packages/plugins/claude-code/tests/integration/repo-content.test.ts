/**
 * A TRUSTED repository's own skills, agents and commands as a plugin folder of the ferret's home (docs/repo-trust.md), over the
 * REAL kernel roots on a temp folder: what is copied, what is not, and that a launch that is not trusted removes the last one's.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import type { ClaudeCore } from '../../daemon/harness/parts/core.ts';
import { claudeHome } from '../../daemon/harness/parts/core.ts';
import { materializeRepoContent } from '../../daemon/harness/parts/home.ts';

const FERRET = 'f1' as FerretId;
let fixture = '';
let repo = '';
let warnings: string[] = [];

beforeEach(async () => {
  warnings = [];
  fixture = await mkdtemp(join(tmpdir(), 'fy-repo-content-'));
  repo = join(fixture, 'repo');
  const homes = join(fixture, 'fy-home/state/claude-code/agent-homes');
  await mkdir(join(homes, 'f1'), { recursive: true });
  for (const folder of [
    'fy-home',
    'fy-home/state',
    'fy-home/state/claude-code',
    'fy-home/state/claude-code/agent-homes',
  ])
    await chmod(join(fixture, folder), 0o700);
  await mkdir(join(repo, '.claude/skills/probe'), { recursive: true });
  await mkdir(join(repo, '.claude/agents'), { recursive: true });
  await mkdir(join(repo, '.claude/commands'), { recursive: true });
  await writeFile(join(repo, '.claude/skills/probe/SKILL.md'), 'skill body\n');
  await writeFile(join(repo, '.claude/agents/probe.md'), 'agent body\n');
  await writeFile(join(repo, '.claude/commands/probe.md'), 'command body\n');
  await writeFile(join(repo, '.claude/settings.json'), '{"hooks":{}}');
  await writeFile(join(fixture, 'outside.md'), 'not the repository');
  await symlink(join(fixture, 'outside.md'), join(repo, '.claude/commands/linked.md'));
});
afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

function core(): ClaudeCore {
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: join(fixture, 'fy-home'), plugin: 'claude-code', worktrees: join(fixture, 'worktrees') },
    ['agent-homes', 'work'],
    () => ({
      folderOf: ferret => (ferret === FERRET ? (repo as never) : undefined),
      check: (_ferret, path) => ok(path as never),
    }),
  );
  return { deps: { roots, warn: (message: string) => warnings.push(message) } as never, delivered: new Set() };
}

const spec = (content?: boolean): LaunchSpec =>
  ({
    ferret: FERRET,
    folder: repo,
    parts: [
      {
        kind: 'project-settings',
        plugin: 'mcp',
        documents: [],
        directories: [repo],
        ...(content === undefined ? {} : { content }),
      },
    ] satisfies LaunchPart[],
  }) as unknown as LaunchSpec;

const inHome = (relative: string) => join(fixture, 'fy-home/state/claude-code/agent-homes/f1/repo-content', relative);
const exists = async (path: string) => (await lstat(path).catch(() => undefined)) !== undefined;

describe('materializeRepoContent', () => {
  test('a trusted repository: its skills, agents and commands are copied under a plugin manifest, and nothing else', async () => {
    const held = core();
    await materializeRepoContent(held, claudeHome(held, FERRET), spec(true));
    expect(await readFile(inHome('skills/probe/SKILL.md'), 'utf8')).toBe('skill body\n');
    expect(await readFile(inHome('agents/probe.md'), 'utf8')).toBe('agent body\n');
    expect(await readFile(inHome('commands/probe.md'), 'utf8')).toBe('command body\n');
    expect(JSON.parse(await readFile(inHome('.claude-plugin/plugin.json'), 'utf8')).name).toBe('repo');
    // A link inside is skipped, and the project's settings never come with it.
    expect(await exists(inHome('commands/linked.md'))).toBe(false);
    expect(await exists(inHome('settings.json'))).toBe(false);
    expect(warnings).toEqual([]);
  });

  test('a launch that is not trusted (or has no pin) removes what the last one left, and writes nothing', async () => {
    const held = core();
    const home = claudeHome(held, FERRET);
    await materializeRepoContent(held, home, spec(true));
    expect(await exists(inHome('skills'))).toBe(true);
    await materializeRepoContent(held, home, spec(false));
    expect(await exists(inHome(''))).toBe(false);
    await materializeRepoContent(held, home, spec(true));
    await materializeRepoContent(held, home, { ...spec(true), parts: [] });
    expect(await exists(inHome(''))).toBe(false);
    await materializeRepoContent(held, home, spec());
    expect(await exists(inHome(''))).toBe(false);
  });

  test('a relaunch replaces the folder with what the repository holds now, and a link left in its place is only unlinked', async () => {
    const held = core();
    const home = claudeHome(held, FERRET);
    await materializeRepoContent(held, home, spec(true));
    await writeFile(join(repo, '.claude/agents/new.md'), 'a new agent\n');
    await rm(join(repo, '.claude/commands'), { recursive: true });
    await materializeRepoContent(held, home, spec(true));
    expect(await readFile(inHome('agents/new.md'), 'utf8')).toBe('a new agent\n');
    expect(await exists(inHome('commands'))).toBe(false);
    // The child swapped the folder for a link out of the home: the link goes, what it led to stays.
    await rm(inHome(''), { recursive: true });
    await mkdir(join(fixture, 'elsewhere'));
    await writeFile(join(fixture, 'elsewhere/keep.txt'), 'kept');
    await symlink(join(fixture, 'elsewhere'), inHome(''));
    await materializeRepoContent(held, home, spec(true));
    expect(await readFile(join(fixture, 'elsewhere/keep.txt'), 'utf8')).toBe('kept');
    expect(await exists(inHome('skills/probe/SKILL.md'))).toBe(true);
  });

  test('a folder that is a file or a link is left out, and one that cannot be copied is said, never a reason to stop', async () => {
    const held = core();
    await rm(join(repo, '.claude/skills'), { recursive: true });
    await writeFile(join(repo, '.claude/skills'), 'a file, not a folder');
    await rm(join(repo, '.claude/agents'), { recursive: true });
    await symlink(join(fixture, 'elsewhere-agents'), join(repo, '.claude/agents'));
    await materializeRepoContent(held, claudeHome(held, FERRET), spec(true));
    expect(await exists(inHome('skills'))).toBe(false);
    expect(await exists(inHome('agents'))).toBe(false);
    expect(await readFile(inHome('commands/probe.md'), 'utf8')).toBe('command body\n');
    expect(warnings).toEqual([]);
  });

  test('a file over 1 MiB, or a folder over the entry limit, leaves its whole folder out and is said, never a reason to stop', async () => {
    const held = core();
    await writeFile(join(repo, '.claude/commands/huge.md'), 'x'.repeat(1024 * 1024 + 1));
    await mkdir(join(repo, '.claude/agents/deep/er'), { recursive: true });
    await Promise.all(
      Array.from({ length: 6 }, (_, at) => writeFile(join(repo, '.claude/agents/deep/er', `a${at}.md`), 'a')),
    );
    // The real limit is 2 000 entries a folder: a small one here keeps the test quick (the skills folder holds 3).
    await materializeRepoContent(held, claudeHome(held, FERRET), spec(true), 5);
    // Half a folder is never left: the folder that failed is removed, the others are whole.
    expect(await exists(inHome('commands'))).toBe(false);
    expect(await exists(inHome('agents'))).toBe(false);
    expect(await readFile(inHome('skills/probe/SKILL.md'), 'utf8')).toBe('skill body\n');
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).toContain('.claude/commands could not be copied');
    expect(warnings.join('\n')).toContain('.claude/agents could not be copied');
    expect(warnings.join('\n')).toContain('so none of it loads');
  });

  test('a file with a second name is skipped, and an owner-executable file stays executable', async () => {
    const held = core();
    await link(join(repo, '.claude/commands/probe.md'), join(repo, '.claude/commands/second-name.md'));
    await writeFile(join(repo, '.claude/skills/probe/run.sh'), '#!/bin/sh\n', { mode: 0o755 });
    await materializeRepoContent(held, claudeHome(held, FERRET), spec(true));
    expect(await exists(inHome('commands/probe.md'))).toBe(false);
    expect(await exists(inHome('commands/second-name.md'))).toBe(false);
    expect(((await lstat(inHome('skills/probe/run.sh'))).mode & 0o700).toString(8)).toBe('700');
  });
});
