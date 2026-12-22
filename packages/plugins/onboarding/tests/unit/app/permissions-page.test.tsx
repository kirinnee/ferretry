/**
 * THE "PERMISSIONS" PAGE ("How much may ferrets do alone?"): one question, two choices, NOTHING chosen at first, and a person
 * answers: the footer's Next is off until a choice is made, except when no file can be read or written (the page says which
 * file and where to change it) or the save was held for the owner (the pick stays and Next goes on). A pick writes nothing until
 * the footer's Next runs the commit, which sets ONLY `permissionMode` in each file that changed.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { HELD_SAVE_WORDS, type StepHost } from '@ferretry/kernel/contract';
import { HeldSave } from '../../../app/features/setup-flow/held-save.ts';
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
/** What the page told the footer about its Next (the last `act`): `null` is the ordinary Next, an act is a Next that waits. */
const footer: { act: { label: string; disabled?: boolean } | null } = { act: null };

const fakeStep = () => {
  held.save = null;
  footer.act = null;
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
    act: (spec: { label: string; disabled?: boolean } | null) => {
      footer.act = spec;
    },
    say: () => undefined,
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

/** Next is off (the page holds it with a disabled act) while no choice is made and a file could be written. */
const nextIsOff = (): boolean => footer.act !== null && footer.act.disabled === true;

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

describe('Permissions: one question, two choices for every picked harness, and a person answers', () => {
  it('asks once in the final words with NOTHING chosen, holds Next, and writes nothing', async () => {
    const { files, writes } = machine({});
    const fake = await mountPage(files);
    const labels = [...root().querySelectorAll('[role="radiogroup"] label')].map(el => el.textContent);
    expect(labels).toEqual([
      "Keep ferrets within limitsClaude Code blocks what looks risky and sometimes asks you. Codex changes files only in the project folder, and can ask you for more. With an API key, Claude's checks use some extra tokens.",
      'Let ferrets act without askingThey run every command without asking, even deleting files. Only on a machine you would let them wipe.',
    ]);
    // A file that says nothing means Skip by default (owner !A525), but that is not an answer: nothing is ticked.
    expect(radio('skip').checked).toBe(false);
    expect(radio('auto').checked).toBe(false);
    expect(nextIsOff()).toBe(true);
    expect(fake.calls).toContain('ready');
    expect(held.save).toBeNull();
    expect(writes).toEqual([]);
  });

  it('a choice turns Next on; the footer Next then writes ONLY permissionMode in both files', async () => {
    const texts = { 'harness-claude-code.yaml': file('binary: claude\n'), 'harness-codex.yaml': file('') };
    const { files, writes } = machine(texts);
    await mountPage(files);
    await interact(async () => radio('auto').click());
    expect(radio('auto').checked).toBe(true);
    expect(nextIsOff()).toBe(false);
    expect(writes).toEqual([]);
    expect(held.save).not.toBeNull();
    await interact(async () => held.save?.());
    expect(writes).toEqual([
      { file: 'harness-claude-code.yaml', text: 'binary: claude\npermissionMode: auto\n', etag: 'etag-1' },
      { file: 'harness-codex.yaml', text: 'permissionMode: auto\n', etag: 'etag-1' },
    ]);
  });

  it('choosing "Let ferrets act" when the files already mean Skip writes nothing, and Next is on', async () => {
    const { files, writes } = machine({});
    await mountPage(files);
    await interact(async () => radio('skip').click());
    expect(radio('skip').checked).toBe(true);
    expect(nextIsOff()).toBe(false);
    expect(held.save).toBeNull();
    expect(writes).toEqual([]);
  });

  it('a file that already says Auto is not a chosen answer: nothing is ticked, and "Let ferrets act" writes Skip to it', async () => {
    const { files, writes } = machine({ 'harness-codex.yaml': file('permissionMode: auto\n') });
    await mountPage(files);
    expect(radio('auto').checked).toBe(false);
    expect(nextIsOff()).toBe(true);
    await interact(async () => radio('skip').click());
    await interact(async () => held.save?.());
    expect(writes.map(write => write.file)).toEqual(['harness-codex.yaml']);
    expect(writes[0]?.text).toBe('permissionMode: skip\n');
  });

  it('covers only the harness that was picked, in its words', async () => {
    const { files } = machine({});
    await mountPage(files, coveredBy(['codex']));
    expect(root().textContent).toContain('Codex changes files only in the project folder');
    expect(root().textContent).not.toContain('Claude Code');
    expect(root().textContent).not.toContain('API key');
  });

  it('names the real flag and what Skip allows once Skip is chosen', async () => {
    const { files } = machine({});
    await mountPage(files);
    expect(root().querySelector('[data-permission-consequence="skip"]')).toBeNull();
    await interact(async () => radio('skip').click());
    const note = must(root().querySelector('[data-permission-consequence="skip"]'), 'the warning');
    expect(note.textContent).toContain('--dangerously-skip-permissions');
    expect(note.textContent).toContain('--dangerously-bypass-approvals-and-sandbox');
  });

  it('(b) no file can be read or written: Next is on, and the page says which file and where to change it', async () => {
    const { files, writes } = machine({
      'harness-claude-code.yaml': file('permissionMode: yolo\n', { where: '/fy/config/harness-claude-code.yaml' }),
      'harness-codex.yaml': file('permissionMode: yolo\n', { where: '/fy/config/harness-codex.yaml' }),
    });
    await mountPage(files);
    expect(nextIsOff()).toBe(false);
    expect(root().textContent).toContain('Change this at the machine: /fy/config/harness-claude-code.yaml');
    expect(root().textContent).toContain('Change this at the machine: /fy/config/harness-codex.yaml');
    expect(held.save).toBeNull();
    expect(writes).toEqual([]);
  });

  it('one file unreadable: the other is still asked, Next waits for the choice, and only the readable one is written', async () => {
    const { files, writes } = machine({
      'harness-claude-code.yaml': file('permissionMode: yolo\n', { where: '/fy/config/harness-claude-code.yaml' }),
    });
    await mountPage(files);
    expect(nextIsOff()).toBe(true);
    await interact(async () => radio('auto').click());
    await interact(async () => held.save?.());
    expect(writes.map(write => write.file)).toEqual(['harness-codex.yaml']);
    expect(root().textContent).toContain('Change this at the machine: /fy/config/harness-claude-code.yaml');
  });

  it('(c) a held save says the shared words, keeps the pick ticked, keeps Next on, and the next Next goes on without writing again', async () => {
    const { files, writes } = machine({}, 'held');
    await mountPage(files);
    await interact(async () => radio('auto').click());
    await expect(held.save?.()).rejects.toThrow(HELD_SAVE_WORDS);
    await interact(async () => undefined);
    expect(writes.length).toBe(2);
    expect(radio('auto').checked).toBe(true);
    expect(nextIsOff()).toBe(false);
    // The files now wait for the owner: that is the held save, not a file the page cannot read.
    expect(root().querySelector('[data-permissions-unknown]')).toBeNull();
    // Nothing is written again: the next Next goes on.
    await interact(async () => held.save?.());
    expect(writes.length).toBe(2);
  });

  it('a save that fails keeps the pick and its error, and Next saves again', async () => {
    let fail = true;
    const base = machine({});
    const files: PermissionsFiles = {
      read: base.files.read,
      write: async (...args) => {
        if (fail) throw new Error('This machine did not answer.');
        return await base.files.write(...args);
      },
    };
    await mountPage(files);
    await interact(async () => radio('auto').click());
    await expect(held.save?.()).rejects.toThrow('did not answer. Nothing was changed. Try Next again.');
    expect(radio('auto').checked).toBe(true);
    expect(nextIsOff()).toBe(false);
    fail = false;
    await interact(async () => held.save?.());
    expect(base.writes.length).toBe(2);
  });

  it('a save that stopped after one of two files names which was changed and which was not', async () => {
    const base = machine({});
    const files: PermissionsFiles = {
      read: base.files.read,
      write: async (...args) => {
        if (args[0] === 'harness-codex.yaml') throw new Error('This machine did not answer.');
        return await base.files.write(...args);
      },
    };
    await mountPage(files);
    await interact(async () => radio('auto').click());
    await expect(held.save?.()).rejects.toThrow(
      'This machine did not answer. Claude Code was changed, Codex was not. Try Next again.',
    );
  });

  it('a held save is told as HeldSave (a note, not an error)', async () => {
    const { files } = machine({}, 'held');
    await mountPage(files);
    await interact(async () => radio('auto').click());
    await expect(held.save?.()).rejects.toBeInstanceOf(HeldSave);
  });

  it('passes itself over (notNeeded) when none of the picked tools has a permission mode', async () => {
    const { files } = machine({});
    const fake = await mountPage(files, []);
    expect(fake.calls).toContain('notNeeded');
    expect(fake.calls).not.toContain('ready');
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
    // Nothing can be read, so nothing can be chosen: Next is on (nobody is stuck), and Try again is still there.
    expect(nextIsOff()).toBe(false);
    await interact(async () => retry.click());
    expect(reads).toBe(2);
    expect(root().querySelector('[data-permissions-retry]')).toBeNull();
    // The read worked this time: the question is asked, and Next waits for the answer.
    expect(nextIsOff()).toBe(true);
  });
});
