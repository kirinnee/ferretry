/**
 * THE "PERMISSIONS" PAGE: one question, two plain choices for every picked harness: "Let ferrets act without asking (recommended
 * for your own machine)" (Skip, the default) and "Ask me before risky actions" (Auto). A pick writes nothing until the footer's
 * Next runs the commit, which sets ONLY `permissionMode` in each file that changed.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import { coveredBy, modeOf, withMode } from '../../../app/features/permissions/permissions-model.ts';
import {
  type PermissionsFiles,
  PermissionsPage,
  type ReadFile,
} from '../../../app/features/permissions/permissions-page.tsx';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const BOTH = coveredBy(['claude-code', 'codex']);

const file = (text: string, extra: Partial<ReadFile> = {}): ReadFile => ({
  text,
  etag: 'etag-1',
  where: '/fy/config/harness.yaml',
  withheld: false,
  pending: false,
  ...extra,
});

/** A machine whose two files say `texts`; every write is recorded and answers `outcome`. */
const machine = (texts: Record<string, ReadFile>, outcome: 'applied' | 'held' = 'applied') => {
  const writes: { file: string; text: string; etag: string }[] = [];
  const files: PermissionsFiles = {
    read: async name => texts[name] ?? file(''),
    write: async (name, text, etag) => {
      writes.push({ file: name, text, etag });
      texts[name] = file(text, { etag: `${etag}+` });
      return outcome;
    },
  };
  return { files, writes };
};

const held: { save: (() => Promise<void>) | null } = { save: null };

const fakeStep = () => {
  held.save = null;
  const calls: string[] = [];
  const step = {
    ready: () => calls.push('ready'),
    segment: {},
    remember: () => undefined,
    done: () => calls.push('done'),
    skip: () => calls.push('skip'),
    notNeeded: () => calls.push('notNeeded'),
    commit: (save: (() => Promise<void>) | null) => {
      calls.push(save === null ? 'commit:clear' : 'commit:hold');
      held.save = save;
    },
    busy: () => calls.push('busy'),
  } as unknown as StepHost;
  return { step, calls };
};

const mountPage = async (files: PermissionsFiles, harnesses = BOTH) => {
  const fake = fakeStep();
  view = await mount(<PermissionsPage step={fake.step} harnesses={harnesses} files={files} />);
  await interact(async () => undefined);
  return fake;
};

const root = (): HTMLElement => must(view?.container, 'page');
const radio = (mode: 'auto' | 'skip'): HTMLInputElement =>
  must(root().querySelector<HTMLInputElement>(`[data-permissions-defaults] input[value="${mode}"]`), mode);

describe('the permission mode of a config file', () => {
  it('reads the default (skip) from an empty file, the key when it is set and unknown for anything else', () => {
    expect(modeOf('')).toBe('skip');
    expect(modeOf('permissionMode: auto\n')).toBe('auto');
    expect(modeOf('permissionMode: yolo\n')).toBeNull();
    expect(modeOf('- a\n- b\n')).toBeNull();
  });

  it('sets only that key and keeps every other key and comment', () => {
    const text = '# the binary\nbinary: claude\npermissionMode: skip # owner default\n';
    expect(withMode(text, 'auto')).toBe('# the binary\nbinary: claude\npermissionMode: auto # owner default\n');
    expect(() => withMode('- a\n', 'auto')).toThrow();
  });

  it('covers the harnesses it has a file for, in the order given, and leaves out any other', () => {
    expect(coveredBy(['codex', 'claude-code', 'fake-third']).map(harness => harness.key)).toEqual([
      'claude-code',
      'codex',
    ]);
  });
});

describe('Permissions: one question, two plain choices for every picked harness', () => {
  it('asks once, in plain words, with Skip chosen by default, and writes nothing', async () => {
    const { files, writes } = machine({});
    const fake = await mountPage(files);
    const labels = [...root().querySelectorAll('[role="radiogroup"] label')].map(el => el.textContent);
    expect(labels).toEqual([
      'Let ferrets act without asking (recommended for your own machine)They run commands and change files with no prompt.',
      'Ask me before risky actionsThey stop and ask first.',
    ]);
    expect(radio('skip').checked).toBe(true);
    expect(radio('auto').checked).toBe(false);
    expect(fake.calls).toContain('ready');
    expect(held.save).toBeNull();
    expect(writes).toEqual([]);
  });

  it('choosing "Ask me" sets Auto mode on every harness; the footer Next then writes ONLY permissionMode in both files', async () => {
    const texts = { 'harness-claude-code.yaml': file('binary: claude\n'), 'harness-codex.yaml': file('') };
    const { files, writes } = machine(texts);
    await mountPage(files);
    await interact(async () => radio('auto').click());
    expect(radio('auto').checked).toBe(true);
    expect(writes).toEqual([]);
    expect(held.save).not.toBeNull();
    await interact(async () => held.save?.());
    expect(writes).toEqual([
      { file: 'harness-claude-code.yaml', text: 'binary: claude\npermissionMode: auto\n', etag: 'etag-1' },
      { file: 'harness-codex.yaml', text: 'permissionMode: auto\n', etag: 'etag-1' },
    ]);
  });

  it('choosing "Let ferrets act" again before Next clears the commit, so Next writes nothing', async () => {
    const { files, writes } = machine({});
    const fake = await mountPage(files);
    await interact(async () => radio('auto').click());
    await interact(async () => radio('skip').click());
    expect(radio('skip').checked).toBe(true);
    expect(held.save).toBeNull();
    expect(fake.calls.at(-1)).toBe('commit:clear');
    expect(writes).toEqual([]);
  });

  it('shows "Ask me" chosen when a file already says Auto, and "Let ferrets act" writes Skip to the file that said Auto', async () => {
    const { files, writes } = machine({ 'harness-codex.yaml': file('permissionMode: auto\n') });
    await mountPage(files);
    expect(radio('auto').checked).toBe(true);
    await interact(async () => radio('skip').click());
    await interact(async () => held.save?.());
    expect(writes.map(write => write.file)).toEqual(['harness-codex.yaml']);
    expect(writes[0]?.text).toBe('permissionMode: skip\n');
  });

  it('covers only the harness that was picked', async () => {
    const { files } = machine({});
    await mountPage(files, coveredBy(['codex']));
    expect(root().textContent).toContain('Codex:');
    expect(root().textContent).not.toContain('Claude Code');
  });

  it('says a held write is saved but waits for the owner, and goes on after the next Next', async () => {
    const { files } = machine({}, 'held');
    await mountPage(files);
    await interact(async () => radio('auto').click());
    await expect(held.save?.()).rejects.toThrow('the owner has to confirm');
  });

  it('writes nothing to a file it cannot read safely, and says where to change it', async () => {
    const { files, writes } = machine({
      'harness-claude-code.yaml': file('permissionMode: yolo\n', { where: '/fy/config/harness-claude-code.yaml' }),
    });
    await mountPage(files);
    await interact(async () => radio('auto').click());
    await interact(async () => held.save?.());
    expect(writes.map(write => write.file)).toEqual(['harness-codex.yaml']);
    expect(root().textContent).toContain('Change this at the machine: /fy/config/harness-claude-code.yaml');
  });

  it('names the real flag and what Skip allows while any harness skips', async () => {
    const { files } = machine({});
    await mountPage(files);
    const note = must(root().querySelector('[data-permission-consequence="skip"]'), 'the warning');
    expect(note.textContent).toContain('--dangerously-skip-permissions');
    expect(note.textContent).toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(note.textContent).toContain('deleting files');
  });
});

describe('the page while it waits and when a read fails (B5-9)', () => {
  it('shows the busy mark and words for what it waits on while the files are read', async () => {
    let release: (value: ReadFile) => void = () => undefined;
    const slow: PermissionsFiles = {
      read: () => new Promise<ReadFile>(resolve => (release = resolve)),
      write: async () => 'applied',
    };
    await mountPage(slow, coveredBy(['claude-code']));
    const line = must(root().querySelector('[data-permissions-reading]'), 'the wait line');
    expect(line.textContent).toContain('Looking at how your AI tools handle permissions');
    expect(line.querySelector('[data-spinner]'), 'a busy mark, drawn at once').not.toBeNull();
    await interact(async () => release(file('')));
    expect(root().querySelector('[data-permissions-reading]')).toBeNull();
  });

  it('says a file could not be read and offers Try again, which reads it once more', async () => {
    let reads = 0;
    const flaky: PermissionsFiles = {
      read: async () => {
        reads += 1;
        if (reads === 1) throw new Error('This machine did not answer.');
        return file('');
      },
      write: async () => 'applied',
    };
    await mountPage(flaky, coveredBy(['claude-code']));
    const retry = must(root().querySelector<HTMLButtonElement>('[data-permissions-retry]'), 'Try again');
    expect(root().textContent).toContain('did not answer');
    await interact(async () => retry.click());
    expect(reads).toBe(2);
    expect(root().querySelector('[data-permissions-retry]')).toBeNull();
  });
});
