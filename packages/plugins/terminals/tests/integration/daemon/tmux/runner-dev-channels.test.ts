/**
 * `TmuxRunner.answerDevChannels` through the guarded binding: the Enter that answers Claude's development-channels confirm
 * is written only if tmux still finds that dialog on screen IN the write. A screen that changes between the frame that
 * recognised the dialog and the write (a same-row redraw: another dialog, or the selection moved) gets no key.
 */
import { describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { subject } from './runner-world.ts';

const FIXTURES = join(import.meta.dir, '../../../fixtures/startup-dialogs');
const dialog = async (name: string): Promise<string> => (await readFile(join(FIXTURES, name), 'utf8')).trimEnd();
const enters = (world: ReturnType<typeof subject>): number =>
  world.server.calls.filter(call => call[0] === 'send-keys' && call.at(-1) === 'Enter').length;

describe('answering the development-channels confirm at launch, through the guarded binding', () => {
  it('presses one Enter, and the write itself asks tmux to find the dialog on screen', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.317-dev-channels.txt');

    expect(await world.runner.answerDevChannels(world.handle)).toBe('answered');

    expect(enters(world)).toBe(1);
    expect(world.guards).toHaveLength(1);
    expect(world.guards[0]?.[4]).toContain('#{C:WARNING: Loading development channels}');
    expect(world.guards[0]?.[4]).toContain('#{C:❯ 1. I am using this for local development}');
  });

  it('answers the 2.1.353 confirm (hint in lowercase) through the same guard', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.353-dev-channels.txt');

    expect(await world.runner.answerDevChannels(world.handle)).toBe('answered');

    expect(enters(world)).toBe(1);
    expect(world.guards).toHaveLength(1);
  });

  it('sends no key when another dialog replaces it between the frame that recognised it and the write', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.317-dev-channels.txt');
    const folderTrust = await dialog('claude-2.1.281-folder-trust.txt');
    world.beforeGuard(() => {
      world.server.modal = folderTrust;
    });

    expect(await world.runner.answerDevChannels(world.handle)).toBe('absent');

    expect(enters(world)).toBe(0);
    expect(world.server.modal).toBe(folderTrust);
  });

  it('sends no key when the selection moves to Exit between the frame and the write', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    const confirm = await dialog('claude-2.1.317-dev-channels.txt');
    world.server.modal = confirm;
    world.beforeGuard(() => {
      world.server.modal = confirm.replace('❯ 1. I am', '  1. I am').replace('  2. Exit', '❯ 2. Exit');
    });

    expect(await world.runner.answerDevChannels(world.handle)).toBe('absent');

    expect(enters(world)).toBe(0);
  });
});

describe('answering the development-channels confirm when the pane cannot be answered', () => {
  it('should throw, not say "absent", when tmux fails the write of the answer while the dialog is still the same', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.317-dev-channels.txt');
    world.throwOn('if-shell');

    await expect(world.runner.answerDevChannels(world.handle)).rejects.toThrow(/tmux if-shell failed/u);

    expect(enters(world)).toBe(0);
  });
});

describe('answering the "Switch model?" confirm, through the same guarded binding', () => {
  it('presses one Enter for the requested model, and the write asks tmux to find the dialog and its first row', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.353-model-switch.txt');

    expect(await world.runner.answerModelSwitch(world.handle, 'claude-sonnet-5-5')).toBe('answered');

    expect(enters(world)).toBe(1);
    expect(world.guards).toHaveLength(1);
    expect(world.guards[0]?.[4]).toContain('#{C:Switch model}');
    expect(world.guards[0]?.[4]).toContain('#{C:❯ 1. Yes}');
    // The WHOLE row, read off the frame: the write itself finds the model's own line, not just a "1. Yes".
    expect(world.guards[0]?.[4]).toContain('#{C/r:^[[:space:]│|]*❯ 1\\. Yes#, switch to Sonnet 5\\.5[[:space:]│|]*$}');
  });

  it('answers the effort’s confirm the same way, and sends no key when another level replaces it before the write', async () => {
    const confirm = await dialog('claude-2.1.353-effort-switch.txt');
    const same = subject();
    same.server.modalReplacesComposer = true;
    same.server.modal = confirm;
    expect(await same.runner.answerModelSwitch(same.handle, 'low')).toBe('answered');
    expect(enters(same)).toBe(1);
    expect(same.guards[0]?.[4]).toContain('#{C:Change effort level}');

    const moved = subject();
    moved.server.modalReplacesComposer = true;
    moved.server.modal = confirm;
    moved.beforeGuard(() => {
      moved.server.modal = confirm.replace('Yes, switch to low', 'Yes, switch to max');
    });
    expect(await moved.runner.answerModelSwitch(moved.handle, 'low')).toBe('absent');
    expect(enters(moved)).toBe(0);
  });

  it('sends no key when ANOTHER model replaces the confirm between the frame that named the requested one and the write (finding 2)', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    const confirm = await dialog('claude-2.1.353-model-switch.txt');
    world.server.modal = confirm;
    world.beforeGuard(() => {
      world.server.modal = confirm.replace('Sonnet 5.5', 'Opus 5.5');
    });

    expect(await world.runner.answerModelSwitch(world.handle, 'claude-sonnet-5-5')).toBe('absent');

    expect(enters(world)).toBe(0);
    expect(world.server.modal).toContain('Opus 5.5');
  });

  it('sends no key when a model whose name merely EXTENDS the requested one replaces it in that window', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    const confirm = await dialog('claude-2.1.353-model-switch.txt');
    world.server.modal = confirm;
    world.beforeGuard(() => {
      world.server.modal = confirm.replace('Sonnet 5.5', 'Sonnet 5.5 Pro');
    });

    expect(await world.runner.answerModelSwitch(world.handle, 'claude-sonnet-5-5')).toBe('absent');

    expect(enters(world)).toBe(0);
  });

  it('sends no key when another dialog replaces it between the frame that recognised it and the write', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.353-model-switch.txt');
    const folderTrust = await dialog('claude-2.1.281-folder-trust.txt');
    world.beforeGuard(() => {
      world.server.modal = folderTrust;
    });

    expect(await world.runner.answerModelSwitch(world.handle, 'claude-sonnet-5-5')).toBe('absent');

    expect(enters(world)).toBe(0);
    expect(world.server.modal).toBe(folderTrust);
  });

  it('rejects, pressing nothing, when the pane cannot be read at all: it is no refusal of the write, so it is not "absent"', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.353-model-switch.txt');
    world.throwOn('capture-pane');

    await expect(world.runner.answerModelSwitch(world.handle, 'claude-sonnet-5-5')).rejects.toThrow(
      'capture-pane failed',
    );

    expect(enters(world)).toBe(0);
  });

  it('presses nothing for another model, and says the confirm is still waiting', async () => {
    const world = subject();
    world.server.modalReplacesComposer = true;
    world.server.modal = await dialog('claude-2.1.353-model-switch.txt');

    expect(await world.runner.answerModelSwitch(world.handle, 'claude-opus-5-5')).toBe('awaiting');

    expect(enters(world)).toBe(0);
  });
});
