import { describe, expect, it } from 'bun:test';
import { runnerDeliveryFailure } from '@ferretry/core-ferrets/contract';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { subject } from './runner-world.ts';

const keys = (world: ReturnType<typeof subject>) =>
  world.server.calls.filter(call => call[0] === 'send-keys').map(call => call.at(-1));
const identity: Redaction = {
  read: async fn =>
    await fn({ lines: (lines: readonly string[]) => lines, text: (text: string) => text } as unknown as RedactionScope),
};
const redacting = (secret: string): Redaction => ({
  read: async fn =>
    await fn({
      lines: (lines: readonly string[]) => lines.map(line => line.split(secret).join('*'.repeat(secret.length))),
      text: (text: string) => text.split(secret).join('*'.repeat(secret.length)),
    } as unknown as RedactionScope),
});
const failureOf = async (promise: Promise<unknown>) =>
  runnerDeliveryFailure(
    await promise.then(
      () => undefined,
      (error: unknown) => error,
    ),
  );

describe('structured questions: the runner’s form seam', () => {
  it('formCapture reads the visible screen and the scrollback inside ONE read act, writing nothing', async () => {
    const world = subject({ redaction: identity });
    world.server.transcript = 'Which database?';
    const seen = await world.runner.formCapture(world.handle);
    expect(seen).toMatchObject({ alive: true, dead: false, activeWork: false });
    expect(seen?.visible).toContain('Which database?');
    // The scrollback is asked for by its TAIL (`-S -2500`), never the whole history (`-S -`).
    const captures = world.server.calls.filter(call => call[0] === 'capture-pane');
    expect(captures.some(call => call[call.indexOf('-S') + 1] === '-2500')).toBe(true);
    expect(captures.some(call => call[call.indexOf('-S') + 1] === '-')).toBe(false);
    expect(world.acts.map(act => act.op)).toEqual(['read']);
    expect(keys(world)).toEqual([]);
  });

  it('formCapture reports a pane tmux kept after its process exited as dead, with nothing of its screen read or shown', async () => {
    const world = subject({ redaction: identity });
    world.server.transcript = 'the last words of a process that exited';
    world.server.dead = true;

    const seen = await world.runner.formCapture(world.handle);

    expect(seen).toEqual({ alive: true, dead: true, promptReady: false, activeWork: false, visible: '', history: '' });
    expect(world.acts.map(act => act.op)).toEqual(['read']);
    expect(world.server.calls.some(call => call[0] === 'capture-pane')).toBe(false);
    expect(keys(world)).toEqual([]);
  });

  it('formCapture keeps only the tail of an enormous scrollback, cut at a line boundary so no half line is masked or read', async () => {
    const world = subject({ redaction: identity });
    const lines = Array.from({ length: 30_000 }, (_, index) => `scrollback line ${String(index).padStart(5, '0')}`);
    world.server.transcript = lines.join('\n');
    expect(world.server.transcript.length).toBeGreaterThan(200_000);
    // A real pane shows a screenful; only its scrollback is long. The fake serves one frame for both reads, so the visible
    // read (no `-S`) is cut down to what a screen holds.
    const serve = world.server.execute.bind(world.server);
    world.server.execute = async (argv, stdin) =>
      argv[0] === 'capture-pane' && !argv.includes('-S')
        ? { code: 0, stdout: 'the visible screen\n', stderr: '' }
        : await serve(argv, stdin);

    const seen = await world.runner.formCapture(world.handle);

    // The tail of a 200,000-character cap, starting on a whole line and still ending with the newest one.
    expect(seen?.visible).toContain('the visible screen');
    expect(seen?.history.length).toBeLessThanOrEqual(200_000);
    expect(seen?.history.length).toBeGreaterThan(190_000);
    expect(seen?.history.startsWith('scrollback line ')).toBe(true);
    expect(seen?.history).toContain(lines.at(-1) as string);
    expect(seen?.history).not.toContain(lines[0] as string);
  });

  it('formCapture masks a value the Vault holds in both the screen and the scrollback', async () => {
    const world = subject({ redaction: redacting('hunter2') });
    world.server.transcript = 'the password is hunter2';
    const seen = await world.runner.formCapture(world.handle);
    expect(seen?.visible).not.toContain('hunter2');
    expect(seen?.history).not.toContain('hunter2');
  });

  it('formCapture reads a working pane as activeWork', async () => {
    const world = subject({ redaction: identity });
    world.server.working = true;
    expect((await world.runner.formCapture(world.handle))?.activeWork).toBe(true);
  });

  it('formCapture says in a closed code when its own readers take the frame for a permission prompt, and not for a question', async () => {
    const RULE = '─'.repeat(80);
    // The recorded Claude Code 2.1.281 Bash permission prompt, quoting a question's text in its command.
    const permission = readFileSync(
      join(import.meta.dir, '../../../../../claude-code/tests/fixtures/permission-prompts/claude-2.1.281-bash.txt'),
      'utf8',
    ).replaceAll('curl -s https://example.com | head', 'printf Deploy?');
    // A question that happens to begin the way a permission does is still a question form: its rows sit under no titled dialog.
    const question = [RULE, ' Do you want to deploy?', '', ' ❯ 1. Yes', '   2. No', RULE, '   3. Chat about this'].join(
      '\n',
    );
    const permissionWorld = subject({ redaction: identity });
    permissionWorld.server.modal = permission;
    permissionWorld.server.modalReplacesComposer = true;
    const questionWorld = subject({ redaction: identity });
    questionWorld.server.modal = question;
    questionWorld.server.modalReplacesComposer = true;

    expect((await permissionWorld.runner.formCapture(permissionWorld.handle))?.blocking).toBe('permission');
    expect((await questionWorld.runner.formCapture(questionWorld.handle))?.blocking).toBeUndefined();
    // The capture carries a code, never the prompt's words.
    expect(JSON.stringify(await permissionWorld.runner.formCapture(permissionWorld.handle))).not.toContain(
      'Permission prompt',
    );
  });

  it('formCapture carries the dialog reader’s own result (title, row count, footer) for the very frame it captured', async () => {
    const RULE = '─'.repeat(80);
    const FOOTER = '  Enter to continue · Esc to close';
    // A frame a line-scan could take for the Chrome notice: a short separator inside a selected row's details hides the row.
    const trap = [
      RULE,
      '  Other dialog',
      '',
      '  ❯ 1. Keep this dialog open',
      '       ---',
      '       Claude in Chrome',
      '       a detail line',
      '',
      FOOTER,
    ].join('\n');
    const chrome = readFileSync(
      join(import.meta.dir, '../../../fixtures/harness-dialogs/claude-2.1.327-chrome-notice.txt'),
      'utf8',
    );
    const trapWorld = subject({ redaction: identity });
    trapWorld.server.modal = trap;
    trapWorld.server.modalReplacesComposer = true;
    const chromeWorld = subject({ redaction: identity });
    chromeWorld.server.modal = chrome;
    chromeWorld.server.modalReplacesComposer = true;

    const seenTrap = await trapWorld.runner.formCapture(trapWorld.handle);
    const seenChrome = await chromeWorld.runner.formCapture(chromeWorld.handle);

    expect(seenTrap?.blocking).toBe('dialog');
    expect(seenTrap?.dialog).toEqual({ title: 'Other dialog', options: 1, footer: 'Enter to continue · Esc to close' });
    expect(seenChrome?.dialog).toEqual({
      title: 'Claude in Chrome',
      options: 0,
      footer: 'Enter to continue · Esc to close',
    });
    // No dialog on the frame: no reading.
    const idle = subject({ redaction: identity });
    expect((await idle.runner.formCapture(idle.handle))?.dialog).toBeUndefined();
  });

  it('formCapture is total: a pane that is gone, replaced, held or unreadable reads undefined; with no redaction bound it reads nothing', async () => {
    const gone = subject({ redaction: identity });
    gone.server.alive = false;
    expect(await gone.runner.formCapture(gone.handle)).toBeUndefined();
    const replaced = subject({ redaction: identity });
    replaced.replace({ session: 'fy-webterm-person' });
    expect(await replaced.runner.formCapture(replaced.handle)).toBeUndefined();
    const broken = subject({ redaction: identity });
    broken.throwOn('capture-pane');
    expect(await broken.runner.formCapture(broken.handle)).toBeUndefined();
    expect(await subject().runner.formCapture(subject().handle)).toBeUndefined();
  });

  it('formKey types ONE closed key, acted on the exact pane as a keys write', async () => {
    const world = subject();
    await world.runner.formKey(world.handle, 'Down');
    expect(keys(world)).toEqual(['Down']);
    expect(world.acts.map(act => act.op)).toEqual(['keys']);
  });

  it('formKey runs the caller’s last look after the pane is bound and sends nothing when it says no', async () => {
    const world = subject();
    let looks = 0;
    await expect(
      world.runner.formKey(world.handle, 'Enter', undefined, {
        last: () => {
          looks += 1;
          return false;
        },
      }),
    ).rejects.toThrow();
    expect(looks).toBe(1);
    expect(keys(world)).toEqual([]);
    await world.runner.formKey(world.handle, 'Enter', undefined, { last: () => true });
    expect(keys(world)).toEqual(['Enter']);
  });

  it('formKey runs the last look after the SECOND pane metadata read of the write too, so a disarm landing in it sends nothing', async () => {
    const world = subject();
    let armed = true;
    const start = world.factsReads();
    // The first read binds the pane; the write's own binding check reads the metadata a SECOND time: the disarm lands there.
    world.afterFacts(read => {
      if (read === start + 2) armed = false;
    });
    await expect(world.runner.formKey(world.handle, 'Enter', undefined, { last: () => armed })).rejects.toThrow();
    expect(world.factsReads()).toBeGreaterThanOrEqual(start + 2);
    expect(keys(world)).toEqual([]);
    expect(world.guards).toEqual([]);
  });

  it('formKey refuses a last look beside the unattended stop, whose own final refusal it cannot join', async () => {
    const world = subject();
    await expect(
      world.runner.formKey(world.handle, 'Escape', undefined, { refuseOverPrompt: true, last: () => true }),
    ).rejects.toThrow();
    expect(keys(world)).toEqual([]);
  });

  it('formKey refuses a key outside the closed set before anything is typed', async () => {
    const world = subject();
    await expect(world.runner.formKey(world.handle, 'C-c' as never)).rejects.toThrow();
    await expect(world.runner.formKey(world.handle, 'y' as never)).rejects.toThrow();
    expect(keys(world)).toEqual([]);
    expect(world.acts).toEqual([]);
  });

  it('formKey refuses a digit: the form seam is navigation only, so a permission prompt cannot be answered by one', async () => {
    const world = subject();
    await expect(world.runner.formKey(world.handle, '1' as never)).rejects.toThrow();
    expect(keys(world)).toEqual([]);
    expect(world.acts).toEqual([]);
  });

  it('pickerKey types ONE row digit, acted on the exact pane as a keys write', async () => {
    const world = subject();
    await world.runner.pickerKey(world.handle, '3');
    expect(keys(world)).toEqual(['3']);
    expect(world.acts.map(act => act.op)).toEqual(['keys']);
  });

  it('pickerKey refuses anything but a row digit before anything is typed', async () => {
    const world = subject();
    await expect(world.runner.pickerKey(world.handle, 'Enter' as never)).rejects.toThrow();
    await expect(world.runner.pickerKey(world.handle, '0' as never)).rejects.toThrow();
    await expect(world.runner.pickerKey(world.handle, 'y' as never)).rejects.toThrow();
    expect(keys(world)).toEqual([]);
    expect(world.acts).toEqual([]);
  });

  it('pickerKey under a Vault hold types NOTHING, and for a pane that is gone rejects not_ready/exited', async () => {
    const held = subject();
    held.hold();
    expect(await failureOf(held.runner.pickerKey(held.handle, '1'))).toEqual({ kind: 'held', code: 'input_pending' });
    expect(keys(held)).toEqual([]);
    const gone = subject();
    gone.server.alive = false;
    expect(await failureOf(gone.runner.pickerKey(gone.handle, '1'))).toMatchObject({
      kind: 'not_ready',
      why: 'exited',
    });
    expect(keys(gone)).toEqual([]);
  });

  it('formKey under a Vault hold types NOTHING and rejects held with the hold’s code', async () => {
    const world = subject();
    world.hold();
    expect(await failureOf(world.runner.formKey(world.handle, 'Enter'))).toEqual({
      kind: 'held',
      code: 'input_pending',
    });
    expect(keys(world)).toEqual([]);
  });

  it('formKey and formPaste reject not_ready/exited for a pane that is gone, with nothing typed', async () => {
    const world = subject();
    world.server.alive = false;
    expect(await failureOf(world.runner.formKey(world.handle, 'Enter'))).toMatchObject({
      kind: 'not_ready',
      why: 'exited',
    });
    expect(await failureOf(world.runner.formPaste(world.handle, 'text'))).toMatchObject({
      kind: 'not_ready',
      why: 'exited',
    });
    expect(keys(world)).toEqual([]);
  });

  it('formPaste pastes through the guard (load, paste), and under a hold types nothing', async () => {
    const world = subject();
    await world.runner.formPaste(world.handle, 'free text');
    expect(world.server.calls.some(call => call[0] === 'paste-buffer')).toBe(true);
    const held = subject();
    held.hold();
    expect(await failureOf(held.runner.formPaste(held.handle, 'free text'))).toEqual({
      kind: 'held',
      code: 'input_pending',
    });
    expect(held.server.calls.some(call => call[0] === 'paste-buffer')).toBe(false);
  });
});

describe('reply streaming: the runner’s pane draft capture', () => {
  const size = (world: ReturnType<typeof subject>, answer: string, code = 0) => {
    const serve = world.server.execute.bind(world.server);
    world.server.execute = async (argv, stdin) =>
      argv[0] === 'display-message' && argv.at(-1) === '#{pane_width}|#{pane_height}'
        ? { code, stdout: answer, stderr: '' }
        : await serve(argv, stdin);
  };
  const clock = (ms: number) => () => new Date(ms).toISOString() as never;

  it('replyPane reads the scrollback and the screen inside ONE read act and masks it, writing nothing', async () => {
    const world = subject({ redaction: redacting('hunter2'), now: clock(1_000) });
    world.server.transcript = '● the password is hunter2';
    size(world, '110|45\n');
    const seen = await world.runner.replyPane(world.handle);
    expect(seen).toMatchObject({ alive: true, dead: false, columns: 110 });
    expect(seen?.screen).toContain('the password is *******');
    expect(seen?.screen).not.toContain('hunter2');
    // The scrollback is asked for by its TAIL (400 lines), never the whole history.
    const captures = world.server.calls.filter(call => call[0] === 'capture-pane');
    expect(captures.map(call => call[call.indexOf('-S') + 1])).toEqual(['-400']);
    expect(world.acts.map(act => act.op)).toEqual(['read']);
    expect(keys(world)).toEqual([]);
  });

  it('replyPane reads a working pane as activeWork, and holds one capture for 150 ms however many readers ask', async () => {
    let now = 1_000;
    const world = subject({ redaction: identity, now: () => new Date(now).toISOString() as never });
    world.server.working = true;
    size(world, '100|40');
    const [first, second] = await Promise.all([
      world.runner.replyPane(world.handle),
      world.runner.replyPane(world.handle),
    ]);
    expect(first?.activeWork).toBe(true);
    expect(second).toBe(first);
    now = 1_100;
    await world.runner.replyPane(world.handle);
    expect(world.acts.length).toBe(1);
    now = 1_200;
    await world.runner.replyPane(world.handle);
    expect(world.acts.length).toBe(2);
  });

  it('replyPane reports a dead pane with nothing of its screen read', async () => {
    const world = subject({ redaction: identity, now: clock(1_000) });
    world.server.transcript = 'the last words of a process that exited';
    world.server.dead = true;
    expect(await world.runner.replyPane(world.handle)).toEqual({
      alive: true,
      dead: true,
      activeWork: false,
      columns: 0,
      screen: '',
    });
    expect(world.server.calls.some(call => call[0] === 'capture-pane')).toBe(false);
  });

  it('replyPane answers nothing for a pane that is gone, another ferret’s, a size tmux did not give, a failed capture or a throwing tmux', async () => {
    const gone = subject({ redaction: identity, now: clock(1_000) });
    gone.server.alive = false;
    expect(await gone.runner.replyPane(gone.handle)).toBeUndefined();
    const other = subject({ redaction: identity, now: clock(1_000) });
    expect(await other.runner.replyPane(other.handle, 'someone-else' as never)).toBeUndefined();
    const blind = subject({ redaction: identity, now: clock(1_000) });
    size(blind, 'x|y');
    expect(await blind.runner.replyPane(blind.handle)).toBeUndefined();
    const refused = subject({ redaction: identity, now: clock(1_000) });
    size(refused, '', 1);
    expect(await refused.runner.replyPane(refused.handle)).toBeUndefined();
    const failed = subject({ redaction: identity, now: clock(1_000) });
    size(failed, '100|40');
    const serve = failed.server.execute.bind(failed.server);
    failed.server.execute = async (argv, stdin) =>
      argv[0] === 'capture-pane' ? { code: 1, stdout: '', stderr: 'no' } : await serve(argv, stdin);
    expect(await failed.runner.replyPane(failed.handle)).toBeUndefined();
    const throwing = subject({ redaction: identity, now: clock(1_000) });
    throwing.throwOn('capture-pane');
    size(throwing, '100|40');
    expect(await throwing.runner.replyPane(throwing.handle)).toBeUndefined();
  });

  it('replyPane answers nothing under a Vault hold, a malformed handle or without a look configured', async () => {
    const held = subject({ redaction: identity, now: clock(1_000) });
    held.hold();
    size(held, '100|40');
    expect(await held.runner.replyPane(held.handle)).toBeUndefined();
    expect(await held.runner.replyPane('not-a-pane' as never)).toBeUndefined();
    const unlooked = subject({ now: clock(1_000) });
    expect(await unlooked.runner.replyPane(unlooked.handle)).toBeUndefined();
  });
});

describe('R5: a flagged form Escape uses the existing unattended stop guard', () => {
  it('presses one Escape at active work without a prompt', async () => {
    const world = subject();
    world.server.working = true;
    await world.runner.formKey(world.handle, 'Escape', undefined, { refuseOverPrompt: true });
    expect(keys(world)).toEqual(['Escape']);
  });
  it.each(['permission', 'question', 'startup', 'idle', 'other-key'] as const)(
    'refuses %s without pressing a key',
    async kind => {
      const world = subject();
      world.server.working = kind !== 'idle';
      if (kind === 'permission')
        world.server.modal = 'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit';
      if (kind === 'startup') world.server.startupWaitUntilMs = Number.MAX_SAFE_INTEGER;
      if (kind === 'question') {
        world.server.working = false;
        world.server.transcript = '✻ Lollygagging… (34s · ⚒ 2.1k tokens · esc to interrupt)';
        world.server.modal = readFileSync(
          join(import.meta.dir, '../../../fixtures/composer/claude-2.1.327-question-form-queued.txt'),
          'utf8',
        );
        world.server.modalReplacesComposer = true;
      }
      expect(
        await failureOf(
          world.runner.formKey(world.handle, kind === 'other-key' ? 'Enter' : 'Escape', undefined, {
            refuseOverPrompt: true,
          }),
        ),
      ).toMatchObject({ kind: 'not_ready' });
      expect(keys(world)).toEqual([]);
    },
  );
  it('refuses a dialog drawn after the last observation of the caller: the stop reads its own frame, and types nothing', async () => {
    const world = subject();
    world.server.working = true;
    world.server.transcript = 'line one\nline two\nline three\nthe last frame';
    const dialog = 'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit';
    // The caller's own observation judges a quiet, working pane ...
    expect(await world.runner.observe(world.handle)).toMatchObject({ alive: true, dead: false, activeWork: true });
    // ... then a dialog is drawn (the cursor row unchanged, so a cursor-move refusal cannot hide a prompt bug) ...
    world.server.transcript = 'the last frame';
    world.server.modal = dialog;
    // ... and the Escape asked for on that judgement is withheld by the runner's own frame read.
    expect(
      await failureOf(world.runner.formKey(world.handle, 'Escape', undefined, { refuseOverPrompt: true })),
    ).toMatchObject({ kind: 'not_ready' });
    expect(keys(world)).toEqual([]);
    expect(world.server.modal).toBe(dialog);
  });
});
