/**
 * THE "PERMISSIONS" PAGE ("How much may ferrets do alone?") through the real page over fake files that behave like the daemon: a held
 * write leaves the file waiting, a refused write answers no, a lost answer still lands. The page never believes an old read: Next writes
 * every tool not already in effect with the pick, reads ALL files again, and its words and its way on come only from that read.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { HELD_SAVE_WORDS, type StepHost } from '@ferretry/kernel/contract';
import { coveredBy } from '../../../app/features/permissions/permissions-model.ts';
import {
  FileRefused,
  type PermissionsFiles,
  PermissionsPage,
  type ReadFile,
} from '../../../app/features/permissions/permissions-page.tsx';
import { GoOnLater, HeldSave, RetryOrLater } from '../../../app/features/setup-flow/held-save.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const BOTH = coveredBy(['claude-code', 'codex']);
const CLAUDE = 'harness-claude-code.yaml';
const CODEX = 'harness-codex.yaml';

const file = (text: string, extra: Partial<ReadFile> = {}): ReadFile => ({
  text,
  etag: 'etag-1',
  where: '/fy/config/harness.yaml',
  withheld: false,
  pending: false,
  invalid: false,
  ...extra,
});

/** How a write to one file behaves: `held` (waits for the owner), `refused` (an answer that says no), `error` (the daemon failed), `lost` (it lands, the answer is lost). */
type Behaviour = 'held' | 'refused' | 'error' | 'lost';

/** A machine whose files are `texts`; every write is recorded, and each file may behave as asked. */
const machine = (texts: Record<string, ReadFile>, behave: Record<string, Behaviour> = {}) => {
  const writes: { file: string; text: string; etag: string }[] = [];
  const reads = { failing: new Set<string>() };
  const files: PermissionsFiles = {
    read: async name => {
      if (reads.failing.has(name)) throw new Error('This machine did not answer.');
      return texts[name] ?? file('');
    },
    write: async (name, text, etag) => {
      writes.push({ file: name, text, etag });
      const how = behave[name];
      if (how === 'refused') throw new FileRefused(`this device may not change ${name}`);
      if (how === 'error') throw new Error('The daemon answered 500.');
      texts[name] =
        how === 'held'
          ? file(texts[name]?.text ?? '', { pending: true, etag: `${etag}+` })
          : file(text, { etag: `${etag}+` });
      if (how === 'lost') throw new Error('The answer was lost.');
      return how === 'held' ? { held: `${etag}+` } : 'applied';
    },
  };
  return { files, writes, reads, texts, behave };
};

/** The same machine, with something happening to a file right after one of this press's writes. */
const after = (files: PermissionsFiles, then: (name: string, text: string) => void): PermissionsFiles => ({
  ...files,
  write: async (name, text, etag) => {
    const outcome = await files.write(name, text, etag);
    then(name, text);
    return outcome;
  },
});

const held: { save: (() => Promise<void>) | null } = { save: null };
const footer: { act: { label: string; disabled?: boolean } | null } = { act: null };
const remembered: Record<string, unknown> = {};

const fakeStep = (segment: Record<string, unknown> = {}) => {
  held.save = null;
  footer.act = null;
  for (const key of Object.keys(remembered)) delete remembered[key];
  const calls: string[] = [];
  const step = {
    ready: () => calls.push('ready'),
    segment,
    remember: (patch: Record<string, unknown>) => Object.assign(remembered, patch),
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

const mountPage = async (files: PermissionsFiles, harnesses = BOTH, segment: Record<string, unknown> = {}) => {
  const fake = fakeStep(segment);
  view = await mount(<PermissionsPage step={fake.step} harnesses={harnesses} files={files} />);
  await interact(async () => undefined);
  return fake;
};

const root = (): HTMLElement => must(view?.container, 'page');
const radio = (mode: 'auto' | 'skip'): HTMLInputElement =>
  must(root().querySelector<HTMLInputElement>(`[data-permissions-defaults] input[value="${mode}"]`), mode);
const nextIsOff = (): boolean => footer.act !== null && footer.act.disabled === true;
/** Presses Next: runs the registered save and answers how it ended. */
const pressNext = async (): Promise<'went' | Error> => {
  let outcome: 'went' | Error = 'went';
  await interact(async () => {
    try {
      await held.save?.();
    } catch (cause) {
      outcome = cause as Error;
    }
  });
  return outcome;
};
const choose = async (mode: 'auto' | 'skip'): Promise<void> => {
  await interact(async () => radio(mode).click());
};

describe('the question: nothing chosen, Next waits for the answer', () => {
  it('asks once in the checked words with NOTHING chosen, holds Next, and writes nothing', async () => {
    const { files, writes } = machine({});
    const fake = await mountPage(files);
    const labels = [...root().querySelectorAll('[role="radiogroup"] label')].map(el => el.textContent);
    expect(labels).toEqual([
      "Keep ferrets within limitsClaude Code blocks what looks risky and sometimes asks you. Codex changes files in the project folder and can ask you for more. With an API key, a cloud account or an Enterprise plan, Claude's checks can use extra tokens.",
      'Let ferrets act without askingThey run every command without asking, even deleting files. Only on a machine you would let them wipe.',
    ]);
    expect(radio('skip').checked).toBe(false);
    expect(radio('auto').checked).toBe(false);
    expect(nextIsOff()).toBe(true);
    expect(fake.calls).toContain('ready');
    expect(writes).toEqual([]);
  });

  it('says in effect, per tool, what each file says now (never the choice)', async () => {
    const { files } = machine({ [CLAUDE]: file('permissionMode: auto\n') });
    await mountPage(files);
    expect(root().querySelector('[data-permissions-tool="claude-code"]')?.textContent).toBe(
      'Claude Code stays within limits.',
    );
    expect(root().querySelector('[data-permissions-tool="codex"]')?.textContent).toBe('Codex acts without asking.');
  });

  it('a file that already says Auto is not a chosen answer: nothing ticked, and "Let ferrets act" writes Skip to it', async () => {
    const { files, writes } = machine({ [CODEX]: file('permissionMode: auto\n') });
    await mountPage(files);
    expect(radio('auto').checked).toBe(false);
    expect(nextIsOff()).toBe(true);
    await choose('skip');
    expect(await pressNext()).toBe('went');
    expect(writes.map(write => write.file)).toEqual([CODEX]);
    expect(writes[0]?.text).toBe('permissionMode: skip\n');
  });

  it('covers only the harness that was picked, in its words', async () => {
    const { files } = machine({});
    await mountPage(files, coveredBy(['codex']));
    expect(root().textContent).toContain('Codex changes files in the project folder and can ask you for more.');
    expect(root().textContent).not.toContain('Claude Code');
    expect(root().textContent).not.toContain('API key');
  });

  it('names the real flag and what Skip allows once Skip is chosen', async () => {
    const { files } = machine({});
    await mountPage(files);
    expect(root().querySelector('[data-permission-consequence="skip"]')).toBeNull();
    await choose('skip');
    const note = must(root().querySelector('[data-permission-consequence="skip"]'), 'the warning');
    expect(note.textContent).toContain('--dangerously-skip-permissions');
    expect(note.textContent).toContain('--dangerously-bypass-approvals-and-sandbox');
  });

  it('passes itself over (notNeeded) when none of the picked tools has a permission mode', async () => {
    const { files } = machine({});
    const fake = await mountPage(files, []);
    expect(fake.calls).toContain('notNeeded');
    expect(fake.calls).not.toContain('ready');
  });
});

describe('Next: write what is not in effect, read everything again, say only what the read shows', () => {
  it('a choice turns Next on; Next writes ONLY permissionMode in both files, then remembers the answer', async () => {
    const { files, writes } = machine({ [CLAUDE]: file('binary: claude\n'), [CODEX]: file('') });
    await mountPage(files);
    await choose('auto');
    expect(nextIsOff()).toBe(false);
    expect(writes).toEqual([]);
    expect(await pressNext()).toBe('went');
    expect(writes).toEqual([
      { file: CLAUDE, text: 'binary: claude\npermissionMode: auto\n', etag: 'etag-1' },
      { file: CODEX, text: 'permissionMode: auto\n', etag: 'etag-1' },
    ]);
    expect(remembered.permissionAnswer).toBe('auto');
  });

  it('"Let ferrets act" when the files already mean Skip writes nothing and goes on', async () => {
    const { files, writes } = machine({});
    await mountPage(files);
    await choose('skip');
    expect(await pressNext()).toBe('went');
    expect(writes).toEqual([]);
    expect(remembered.permissionAnswer).toBe('skip');
  });

  it('a held save says what waits, per tool, with the shared words; the next Next with the same pick goes on later and writes nothing again', async () => {
    const { files, writes } = machine({}, { [CLAUDE]: 'held', [CODEX]: 'held' });
    await mountPage(files);
    await choose('auto');
    const first = await pressNext();
    expect(first).toBeInstanceOf(HeldSave);
    expect((first as Error).message).toBe(
      `The change for Claude Code and Codex waits for your OK. Until then both keep acting without asking. ${HELD_SAVE_WORDS} Next goes on; until then nothing changes for your ferrets.`,
    );
    expect(writes.length).toBe(2);
    expect(radio('auto').checked).toBe(true);
    expect(nextIsOff()).toBe(false);
    expect(await pressNext()).toBeInstanceOf(GoOnLater);
    expect(writes.length).toBe(2);
    expect(remembered.permissionAnswer).toBeUndefined();
  });

  it.each([
    ['skip', 'auto'],
    ['auto', 'skip'],
  ] as const)(
    'does not name an old setting when this press APPLIED the change and an outside change then waits (%s over %s)',
    async (pick, was) => {
      const { files: plain, texts } = machine({
        [CLAUDE]: file(`permissionMode: ${was}\n`),
        [CODEX]: file(`permissionMode: ${was}\n`),
      });
      // Claude's write is applied; before the read that follows, an outside edit of the same file waits for the owner.
      const files = after(plain, (name, text) => {
        if (name === CLAUDE) texts[CLAUDE] = file(text, { pending: true, etag: 'etag-outside' });
      });
      await mountPage(files);
      await choose(pick);
      const first = await pressNext();
      expect(first).toBeInstanceOf(HeldSave);
      expect((first as Error).message).toContain(
        'The change for Claude Code waits for your OK. Until then the old setting applies.',
      );
      expect((first as Error).message).not.toContain('Claude Code stays within limits');
      expect((first as Error).message).not.toContain('Claude Code keeps acting without asking');
    },
  );

  it('does not name the old setting when this press held the change, it was confirmed elsewhere and another edit then waits', async () => {
    const { files: plain, texts } = machine({ [CLAUDE]: file('permissionMode: auto\n') }, { [CLAUDE]: 'held' });
    const files = after(plain, name => {
      if (name === CLAUDE) texts[CLAUDE] = file('permissionMode: auto\n', { pending: true, etag: 'etag-another' });
    });
    await mountPage(files);
    await choose('skip');
    const first = await pressNext();
    expect((first as Error).message).toContain(
      'The change for Claude Code waits for your OK. Until then the old setting applies.',
    );
  });

  it('does not name the old setting when the answer of the held write carries no etag', async () => {
    const { files: plain } = machine({ [CLAUDE]: file('permissionMode: auto\n') }, { [CLAUDE]: 'held' });
    const files: PermissionsFiles = {
      ...plain,
      write: async (name, text, etag) => ((await plain.write(name, text, etag)) === 'applied' ? 'applied' : 'held'),
    };
    await mountPage(files);
    await choose('skip');
    const first = await pressNext();
    expect((first as Error).message).toContain(
      'The change for Claude Code waits for your OK. Until then the old setting applies.',
    );
  });

  it('a CHANGED pick after a held save is a new save, not a dropped one: Claude held, then limits again writes both', async () => {
    // Claude is limited, Codex silent (Skip): choosing Skip loosens Claude, which waits.
    const { files, writes, texts, behave } = machine(
      { [CLAUDE]: file('permissionMode: auto\n') },
      { [CLAUDE]: 'held' },
    );
    await mountPage(files);
    await choose('skip');
    const first = await pressNext();
    expect(first).toBeInstanceOf(HeldSave);
    expect((first as Error).message).toContain('The change for Claude Code waits for your OK.');
    expect((first as Error).message).toContain('Codex is set.');
    // The person changes their mind: limits. Claude's waiting change is replaced, Codex is written. Both end in effect.
    texts[CLAUDE] = file('permissionMode: auto\n', { pending: true });
    delete behave[CLAUDE];
    await choose('auto');
    const before = writes.length;
    expect(await pressNext()).toBe('went');
    expect(writes.length).toBe(before + 2);
    expect(remembered.permissionAnswer).toBe('auto');
  });

  it('a save that fails on one of two files says which, from the read, and stays; the next Next finishes it', async () => {
    const { files, writes, behave } = machine({}, { [CODEX]: 'error' });
    await mountPage(files);
    await choose('auto');
    const first = await pressNext();
    expect(first).not.toBeInstanceOf(HeldSave);
    expect((first as Error).message).toBe(
      'Claude Code is set. Codex was not changed: The machine had a problem on its side. Try Next again.',
    );
    expect(radio('auto').checked).toBe(true);
    // The daemon is well again: Claude is already in effect and is not written again, Codex is.
    delete behave[CODEX];
    const claudeWrites = writes.filter(write => write.file === CLAUDE).length;
    expect(await pressNext()).toBe('went');
    expect(writes.filter(write => write.file === CLAUDE).length).toBe(claudeWrites);
  });

  it('a lost answer is read, not guessed: the file IS set, so the page says set and goes on', async () => {
    const { files } = machine({}, { [CODEX]: 'lost' });
    await mountPage(files, coveredBy(['codex']));
    await choose('auto');
    expect(await pressNext()).toBe('went');
    expect(remembered.permissionAnswer).toBe('auto');
  });

  it('a refusal (this device may not configure) is said once, never as an error; the next Next goes on later', async () => {
    const { files } = machine({}, { [CLAUDE]: 'refused', [CODEX]: 'refused' });
    await mountPage(files);
    await choose('auto');
    const first = await pressNext();
    expect(first).toBeInstanceOf(HeldSave);
    expect((first as Error).message).toBe(
      `Claude Code was not changed: this device may not change ${CLAUDE}. Codex was not changed: this device may not change ${CODEX}. Next goes on; until then nothing changes for your ferrets.`,
    );
    expect(await pressNext()).toBeInstanceOf(GoOnLater);
  });

  it('a file that does not check is never read as in effect: picking limits does not "apply", it is said and goes on later', async () => {
    const { files, writes } = machine({
      [CLAUDE]: file('permissionMode: auto\nbogus: 1\n', {
        invalid: true,
        where: '/fy/config/harness-claude-code.yaml',
      }),
    });
    await mountPage(files, coveredBy(['claude-code']));
    expect(root().querySelector('[data-permissions-tool="claude-code"]')?.textContent).toBe(
      'Could not read what applies for Claude Code.',
    );
    expect(root().textContent).toContain('Change this at the machine: /fy/config/harness-claude-code.yaml');
    // No tool can be written: Next is on and goes on, recorded later.
    expect(nextIsOff()).toBe(false);
    expect(await pressNext()).toBeInstanceOf(GoOnLater);
    expect(writes).toEqual([]);
    expect(remembered.permissionAnswer).toBeUndefined();
  });

  it('one tool unreadable: the other is still asked, only it is written, and the unreadable one is named', async () => {
    const { files, writes } = machine({
      [CLAUDE]: file('permissionMode: yolo\n', { where: '/fy/config/harness-claude-code.yaml' }),
    });
    await mountPage(files);
    expect(nextIsOff()).toBe(true);
    await choose('auto');
    const first = await pressNext();
    expect(first).toBeInstanceOf(HeldSave);
    expect((first as Error).message).toContain('Could not read what applies for Claude Code.');
    expect((first as Error).message).toContain('Codex is set.');
    expect(writes.map(write => write.file)).toEqual([CODEX]);
    expect(root().textContent).toContain('Change this at the machine: /fy/config/harness-claude-code.yaml');
  });
});

describe('time: the page speaks only from a read that is there', () => {
  it('RULE 1: while Try again reads the files, Next is OFF and the footer is not left as it was', async () => {
    const world = machine({});
    world.reads.failing.add(CLAUDE);
    await mountPage(world.files, BOTH);
    await choose('auto');
    expect(nextIsOff()).toBe(false);
    const retry = must(root().querySelector<HTMLButtonElement>('[data-permissions-retry]'), 'Try again');
    world.reads.failing.delete(CLAUDE);
    let release: (value: ReadFile) => void = () => undefined;
    const slow: PermissionsFiles = {
      ...world.files,
      read: () => new Promise<ReadFile>(resolve => (release = resolve)),
    };
    (world.files as { read: PermissionsFiles['read'] }).read = slow.read;
    await interact(async () => retry.click());
    expect(nextIsOff()).toBe(true);
    expect(await pressNext()).toBe('went'); // nothing registered while it reads: a press cannot save or record anything
    expect(remembered.permissionAnswer).toBeUndefined();
    await interact(async () => release(file('')));
  });

  it('RULE 2: while the save reads the files again nothing old is drawn: "Checking what applies…" stands where the lines were', async () => {
    const world = machine({ [CLAUDE]: file('permissionMode: auto\n'), [CODEX]: file('permissionMode: auto\n') });
    await mountPage(world.files, BOTH);
    expect(root().querySelector('[data-permissions-tool="claude-code"]')?.textContent).toBe(
      'Claude Code stays within limits.',
    );
    await choose('skip');
    // The read AFTER the write is held open: the old lines must not stay on screen as if they were current.
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const realRead = world.files.read;
    let reads = 0;
    (world.files as { read: PermissionsFiles['read'] }).read = async name => {
      reads += 1;
      if (reads > 2) await gate;
      return realRead(name);
    };
    const pending = Promise.resolve(held.save?.()).catch(() => undefined);
    await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(root().querySelector('[data-permissions-checking]')).not.toBeNull();
    // The choice is locked while Next saves: a pick made now would be shown ticked and never written (probe R).
    expect(radio('auto').disabled).toBe(true);
    expect(radio('skip').disabled).toBe(true);
    expect(root().querySelector('[data-permissions-tool]')).toBeNull();
    await interact(async () => {
      release();
      await pending;
    });
    expect(root().querySelector('[data-permissions-checking]')).toBeNull();
  });

  it('RULE 4: the same pick failing the same way twice offers "Decide later"; a different failure or a success starts again', async () => {
    const { files, behave } = machine({}, { [CODEX]: 'error' });
    await mountPage(files, coveredBy(['codex']));
    await choose('auto');
    const first = await pressNext();
    expect(first).toBeInstanceOf(Error);
    expect(first).not.toBeInstanceOf(RetryOrLater);
    const second = await pressNext();
    expect(second).toBeInstanceOf(RetryOrLater);
    // The daemon is well again: the next Next goes on, recorded done.
    delete behave[CODEX];
    expect(await pressNext()).toBe('went');
    expect(remembered.permissionAnswer).toBe('auto');
  });

  it('a cancelled passkey is retried, not gone on from: the next Next asks again', async () => {
    const texts: Record<string, ReadFile> = {};
    let refuse = true;
    const files: PermissionsFiles = {
      read: async name => texts[name] ?? file(''),
      write: async (name, text, etag) => {
        if (refuse) throw new FileRefused('you did not confirm with your passkey', true);
        texts[name] = file(text, { etag: `${etag}+` });
        return 'applied';
      },
    };
    await mountPage(files, coveredBy(['codex']));
    await choose('auto');
    expect(await pressNext()).toBeInstanceOf(Error);
    expect(await pressNext()).not.toBeInstanceOf(GoOnLater);
    refuse = false;
    expect(await pressNext()).toBe('went');
  });
});

describe('Back to an answered page, and a page that cannot be read', () => {
  it('shows the answer in effect as ticked only when this run recorded it and every tool is in effect with it', async () => {
    const files = machine({ [CLAUDE]: file('permissionMode: auto\n'), [CODEX]: file('permissionMode: auto\n') }).files;
    await mountPage(files, BOTH, { permissionAnswer: 'auto' });
    expect(radio('auto').checked).toBe(true);
    expect(nextIsOff()).toBe(false);
    expect(await pressNext()).toBe('went');
  });

  it('shows nothing ticked when the run recorded nothing, or when the files disagree with what was recorded', async () => {
    const same = machine({ [CLAUDE]: file('permissionMode: auto\n'), [CODEX]: file('permissionMode: auto\n') }).files;
    await mountPage(same, BOTH, {});
    expect(radio('auto').checked).toBe(false);
    await view?.unmount();
    const moved = machine({ [CLAUDE]: file('permissionMode: auto\n') }).files;
    await mountPage(moved, BOTH, { permissionAnswer: 'auto' });
    expect(radio('auto').checked).toBe(false);
  });
});

describe('the page while it waits and when a read fails', () => {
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

  it('a daemon that fails says so, names the tool, offers Try again, and Next works again once it answers', async () => {
    const world = machine({});
    world.reads.failing.add(CLAUDE);
    await mountPage(world.files, coveredBy(['claude-code']));
    const retry = must(root().querySelector<HTMLButtonElement>('[data-permissions-retry]'), 'Try again');
    expect(root().textContent).toContain('Claude Code: This machine did not answer.');
    // Nothing can be asked, and a failed daemon is not "nothing to read": Next stays off.
    expect(nextIsOff()).toBe(true);
    world.reads.failing.delete(CLAUDE);
    await interact(async () => retry.click());
    await interact(async () => undefined);
    expect(root().querySelector('[data-permissions-retry]')).toBeNull();
    await choose('auto');
    expect(await pressNext()).toBe('went');
  });
});
