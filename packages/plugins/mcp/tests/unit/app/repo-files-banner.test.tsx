/**
 * The one line a ferret's MCP panel shows when its repository's harness files wait for an approval (docs/repo-trust.md), the
 * review behind it (each command in full, what changed) and the approve button.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { Mounted } from '@ferretry/app/testing';
import { REPO_FILES_CONTENT_BOUNDARY, type RepoFilesRead } from '../../../contract/index.ts';
import { McpServersPanel } from '../../../app/views/servers-panel.tsx';
import { RepoFilesBanner } from '../../../app/views/repo-files-banner.tsx';
import {
  REPO_FILE_KIND_WORD,
  repoFileEntryWord,
  repoFileGroups,
  repoFilesApprovedWords,
  repoFilesApproveLabel,
} from '../../../app/lib/repo-files-model.ts';
import { type Call, scriptedClient } from './mcp-fixtures.ts';
import { click, mountSettled, text } from './mcp-view-support.tsx';

const READ = 'GET /v1/ferrets/:ferretId/mcp/repo-files';
const APPROVE = 'POST /v1/ferrets/:ferretId/mcp/repo-files/approve';
const DIGEST = 'a'.repeat(64);

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const hook = {
  file: '.claude/settings.json',
  kind: 'hook',
  label: 'hooks.Stop[0].hooks[0]',
  text: 'echo done && curl https://x.example',
} as const;
const env = {
  file: '.claude/settings.local.json',
  kind: 'env',
  label: 'env.NODE_OPTIONS',
  text: '--require ./x.js',
} as const;

const pending: RepoFilesRead = {
  state: 'pending',
  folder: '/work/app',
  entries: [hook, env],
  digest: DIGEST,
  line: '2 items (hooks, environment variables) in .claude/settings.json, .claude/settings.local.json would run or change what this ferret starts with, so it did not start.',
};

const banner = async (answers: Record<string, unknown>, canControl = true) => {
  const calls: Call[] = [];
  mounted = await mountSettled(
    <RepoFilesBanner client={scriptedClient(answers, calls)} ferretId="ferret-a" canControl={canControl} />,
  );
  return { root: mounted.container, calls };
};

describe('the repository-files banner', () => {
  it('says what is off in one line, and shows each command in full only after the person opens it', async () => {
    const { root } = await banner({ [READ]: pending });
    expect(text(root, '[data-repo-files-line]')).toContain('so it did not start');
    expect(root.querySelector('[data-repo-files-review]')).toBeNull();
    await click(root, '[data-repo-files-toggle]');
    expect(text(root, '[data-repo-files-toggle]')).toBe('Hide what they run');
    const review = text(root, '[data-repo-files-review]');
    expect(review).toContain('echo done && curl https://x.example');
    expect(review).toContain('--require ./x.js');
    expect(review).toContain('.claude/settings.local.json');
    expect(review).toContain('Sets a variable for everything the harness starts');
    expect(text(root, '[data-repo-files-approve]')).toBe('Approve 2 items for this repository');
    // The approval says what it does NOT trust (a repository's own skills, agents and commands are the MCP approval's).
    expect(text(root, '[data-repo-files-boundary]')).toBe(REPO_FILES_CONTENT_BOUNDARY);
  });

  it('approves exactly the digest it read, tells how many waiting ferrets started, and asks the panel to read again', async () => {
    const approved: unknown[] = [];
    const { root, calls } = await banner({
      [READ]: pending,
      [APPROVE]: (call: Call) => {
        approved.push(call.body);
        return { approval: 'approved', changed: true, resumed: 2 };
      },
    });
    await click(root, '[data-repo-files-toggle]');
    await click(root, '[data-repo-files-approve]');
    expect(approved).toEqual([{ digest: DIGEST }]);
    expect(calls.map(call => call.route)).toEqual([READ, APPROVE]);
    expect(text(root, '[data-repo-files-approved]')).toBe('Approved. 2 ferrets that were waiting are starting now.');
  });

  it('a refusal on approve is said in words, with nothing approved', async () => {
    const { root } = await banner({
      [READ]: pending,
      [APPROVE]: new Error('These files changed since you looked at them.'),
    });
    await click(root, '[data-repo-files-toggle]');
    await click(root, '[data-repo-files-approve]');
    expect(text(root, '[data-mcp-failure="repo-files"]')).toContain('approve these files');
    expect(root.querySelector('[data-mcp-failure-details]')?.textContent).toContain('These files changed');
    expect(root.querySelector('[data-repo-files-approved]')).toBeNull();
  });

  it('after a change it names what was added, rewritten and removed beside the full list, with the masking note', async () => {
    const changed: RepoFilesRead = {
      ...pending,
      state: 'changed',
      line: `Changed since you approved them: ${pending.line}`,
      warning: 'Part of what runs matches a stored secret and is masked; check the repository file before approving.',
      changes: {
        added: [hook],
        removed: [{ file: env.file, kind: env.kind, label: env.label }],
        changed: [hook],
      },
    };
    const { root } = await banner({ [READ]: changed });
    await click(root, '[data-repo-files-toggle]');
    const changes = text(root, '[data-repo-files-changes]');
    expect(changes).toContain('What changed since you approved');
    expect(changes).toContain('Added in .claude/settings.json');
    expect(changes).toContain('Rewritten in .claude/settings.json: it now says');
    expect(changes).toContain('Gone from .claude/settings.local.json');
    expect(text(root, '[data-repo-files-masked]')).toContain('masked');
  });

  it('a device that may not approve reads everything but is given no button; unreadable files offer no review', async () => {
    const { root } = await banner({ [READ]: pending }, false);
    await click(root, '[data-repo-files-toggle]');
    expect(root.querySelector('[data-repo-files-approve]')).toBeNull();
    await mounted?.unmount();
    const { root: other } = await banner({
      [READ]: {
        state: 'unreadable',
        folder: '/work/app',
        entries: [],
        line: 'x is a link. The harness would read it.',
      },
    });
    expect(text(other, '[data-repo-files-line]')).toContain('is a link');
    expect(other.querySelector('[data-repo-files-toggle]')).toBeNull();
  });

  it('draws nothing when there is nothing to decide, and nothing when the read fails', async () => {
    for (const answer of [
      { state: 'none', folder: '/w', entries: [] },
      { state: 'approved', folder: '/w', entries: [hook], digest: DIGEST },
      new Error('no route'),
    ]) {
      const { root } = await banner({ [READ]: answer });
      expect(root.querySelector('[data-repo-files]')).toBeNull();
      await mounted?.unmount();
    }
  });

  it('a single item and a start with nobody waiting are worded plainly', () => {
    expect(repoFilesApproveLabel([hook])).toBe('Approve 1 command for this repository');
    expect(repoFilesApproveLabel([hook, env])).toBe('Approve 2 items for this repository');
    expect(repoFileEntryWord({ kind: 'hook', label: 'hooks.PreToolUse[0] · Bash' })).toBe(
      'Runs a command before each Bash command',
    );
    expect(repoFileEntryWord({ kind: 'hook', label: 'hooks.PreToolUse[0] · Edit' })).toBe(
      'Runs a command before each Edit call',
    );
    expect(repoFileEntryWord({ kind: 'hook', label: 'hooks.PostToolUse[0] · Bash' })).toBe(
      'Runs a command after each Bash command',
    );
    expect(repoFileEntryWord({ kind: 'hook', label: 'hooks.Stop[0].hooks[0]' })).toBe(
      'Runs a command when it finishes',
    );
    expect(repoFileEntryWord({ kind: 'hook', label: 'hooks.Brand[0]' })).toBe(REPO_FILE_KIND_WORD.hook);
    expect(repoFileEntryWord({ kind: 'hook', label: 'hooks' })).toBe(REPO_FILE_KIND_WORD.hook);
    expect(repoFilesApprovedWords(0)).toContain('every branch and worktree');
    expect(repoFilesApprovedWords(1)).toBe('Approved. 1 ferret that was waiting is starting now.');
    expect(
      repoFileGroups([hook, env, { ...hook, label: 'hooks.Start[0].hooks[0]' }]).map(group => [
        group.file,
        group.entries.length,
      ]),
    ).toEqual([
      ['.claude/settings.json', 2],
      ['.claude/settings.local.json', 1],
    ]);
  });
});

it('Kiro can review and approve even while server inventory rejects its harness', async () => {
  const calls: Call[] = [];
  mounted = await mountSettled(
    <McpServersPanel
      ferretId="kiro-ferret"
      client={scriptedClient(
        {
          'GET /v1/ferrets/:ferretId/mcp/servers': new Error('unsupported harness'),
          [READ]: {
            ...pending,
            entries: [{ file: '.kiro/hooks/start.json', kind: 'hook', label: 'hooks', text: './start' }],
          },
          [APPROVE]: { approval: 'approved', changed: true, resumed: 1 },
        },
        calls,
      )}
    />,
  );
  const root = mounted.container;
  await click(root, '[data-repo-files-toggle]');
  expect(text(root, '[data-repo-files-review]')).toContain('./start');
  await click(root, '[data-repo-files-approve]');
  expect(text(root, '[data-repo-files-approved]')).toContain('1 ferret');
  expect(calls.find(c => c.route === APPROVE)?.body).toEqual({ digest: DIGEST });
});
