/**
 * A model list longer than its window, as Codex draws it from 0.170.0: eight rows, a lone arrow where it goes on, the
 * cursor `›` on the row in force. The frames in `fixtures/codex/` are the real ones; the pane below draws the same shape
 * and answers the arrow, Enter and the digits as Codex 0.170.0 and 0.180.0 were measured to (the list comes round).
 */
import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import type { FormKey, PickerKey, RuntimeSwitchFrame, RuntimeSwitchPane } from '@ferretry/core-ferrets/contract';
import { codexRuntimeSwitch, VerifiedPickerTransport } from '../../daemon/lib/ferret-runtime-switch.ts';
import {
  CodexModelPickerDriver,
  type CodexCursorKeyExpectation,
  type CodexPickerDrivePort,
} from '../../daemon/lib/picker-drive.ts';
import { parseCodexPickerScreen, pickerStillMarks } from '../../daemon/lib/picker-screen.ts';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dir, '../fixtures/codex', `picker-${name}.txt`), 'utf8');

const MODELS = [
  'GPT-6.2-Sol',
  'GPT-6.2-Astra',
  'GPT-6.1 Terra',
  'GPT-6.1-Sol',
  'GPT-6-Astra',
  'GPT-6-Sol',
  'GPT-6-Luna',
  'GPT-5.6-Sol',
  'GPT-5.6-Terra',
  'GPT-5.6-Luna',
  'GPT-5.5',
];
const LEVELS = ['Low', 'Medium', 'High', 'Extra high'];
const WINDOW = 8;
const NO_WAIT = { sleep: async () => undefined };

/** Codex's list over a ferret's pane. `promptReady` is what a reader that does not know the arrow says: always yes. */
class ListPane implements RuntimeSwitchPane {
  readonly pressed: string[] = [];
  at = 3;
  open: 'no' | 'models' | 'levels' = 'no';
  model = 'GPT-6.1-Sol';
  level = 'Low';
  /** Something a person at the terminal does between two looks. */
  meddle: () => void = () => undefined;

  constructor(
    readonly models: readonly string[] = MODELS,
    /** Codex 0.180 draws no number past the ninth row; 0.170 does. */
    readonly numbersAll = false,
  ) {}

  #screen(): string {
    const above = ['› hello there', '', '• all done here', ''];
    if (this.open === 'no')
      return [...above, '› Ask Codex to do anything', '', `  ${this.model} ${this.level}`].join('\n');
    if (this.open === 'levels')
      return [
        ...above,
        `  Select Reasoning Level for ${this.models[this.at]}`,
        '',
        ...LEVELS.map((level, index) => `${index === 0 ? '›' : ' '} ${index + 1}. ${level}   words`),
        '',
        '  enter default · s session · esc back',
      ].join('\n');
    const top = Math.min(Math.max(0, this.at - WINDOW + 1), Math.max(0, this.models.length - WINDOW));
    const rows = this.models.slice(top, top + WINDOW).map((name, index) => {
      const number = top + index + 1;
      const digit = this.numbersAll || number <= 9 ? `${number}. ` : '    ';
      return `${number - 1 === this.at ? '›' : ' '} ${digit}${name}${name === this.model ? ' (current)' : ''}   words of it`;
    });
    return [
      ...above,
      '  Select Model and Effort',
      '',
      ...(top > 0 ? ['↑'] : []),
      ...rows,
      ...(top + WINDOW < this.models.length ? ['↓'] : []),
      '  enter select · esc back',
    ].join('\n');
  }

  async observe(): Promise<RuntimeSwitchFrame> {
    this.meddle();
    return { alive: true, dead: false, promptReady: true, visible: this.#screen() };
  }

  async command() {
    this.open = 'models';
    return 'handled-local' as const;
  }

  async key(key: FormKey): Promise<void> {
    this.pressed.push(key);
    if (key === 'Down') this.at = (this.at + 1) % this.models.length;
    if (key === 'Enter') this.open = 'levels';
    if (key === 'Escape') this.open = 'no';
  }

  async pickerKey(key: PickerKey): Promise<void> {
    this.pressed.push(key);
    if (this.open === 'models') {
      this.at = Number(key) - 1;
      this.open = 'levels';
      return;
    }
    this.model = this.models[this.at] as string;
    this.level = LEVELS[Number(key) - 1] as string;
    this.open = 'no';
  }

  async stop(): Promise<void> {}
}

const transportOver = (pane: ListPane): CodexPickerDrivePort => ({
  openPicker: async () => await pane.command(),
  readPane: async () => await pane.observe(),
  sendKey: async key => await pane.pickerKey(key as PickerKey),
});
const drive = async (pane: ListPane, name: string, effort = 'high') => {
  const model = name.toLowerCase();
  const { catalogs } = codexRuntimeSwitch({
    choices: { get: async () => [] },
    sleeper: NO_WAIT,
    binaryName: 'fy',
  })(pane);
  return await catalogs
    .pickerDriver?.(transportOver(pane), NO_WAIT)
    .drive({ model, rowName: name, effort })
    .then(() => 'changed')
    .catch((error: Error) => error.message);
};

describe('a Codex model list longer than its window', () => {
  for (const version of ['0.170.0', '0.180.0'])
    it(`reads the real list of Codex ${version}: its rows, the row under the cursor, and that it goes on`, () => {
      const screen = parseCodexPickerScreen(fixture(`${version}-long-list`));
      should(screen.kind).equal('all-models');
      should(screen.rows).have.length(8);
      should(screen.scrolls).equal(true);
      should(screen.marked?.name.replaceAll('-', ' ')).equal('GPT 6.1 Sol');
    });

  it('says nothing of a list that is drawn whole', () => {
    const screen = parseCodexPickerScreen(fixture('0.166.0-all-models'));
    should(screen.scrolls).equal(undefined);
    should(screen.marked).eql({ number: 1, name: 'GPT-6.1-Sol' });
  });

  it('changes the model although the pane reads as an idle prompt for as long as the list stands open', async () => {
    const pane = new ListPane();
    should(await drive(pane, 'GPT-6-Luna')).equal('changed');
    should([pane.model, pane.level, pane.open]).eql(['GPT-6-Luna', 'High', 'no']);
    should(pane.pressed).eql(['7', '3']);
  });

  for (const numbersAll of [true, false])
    it(`walks to a row below the window, drawn ${numbersAll ? 'with' : 'without'} a number, and presses Enter only on its exact name`, async () => {
      const pane = new ListPane(MODELS, numbersAll);
      should(await drive(pane, 'GPT-5.6-Luna')).equal('changed');
      should([pane.model, pane.level]).eql(['GPT-5.6-Luna', 'High']);
      should(pane.pressed).eql(['Down', 'Down', 'Down', 'Down', 'Down', 'Down', 'Enter', '3']);
    });

  it('reads the real list with the cursor on a row that has no number, and never a draft as one', () => {
    const frame = fixture('0.180.0-long-list-unnumbered');
    const screen = parseCodexPickerScreen(frame);
    should([screen.kind, screen.marked, screen.scrolls]).eql(['all-models', { name: 'GPT-5.6 Luna' }, true]);
    // The same row without the keys under it is a composer holding a draft that starts with spaces: no list is open.
    should(parseCodexPickerScreen(frame.replace('enter select · esc back', 'GPT-6.1 Sol default · ~/work')).kind).equal(
      'none',
    );
  });

  it('closes the list it gave up on, the cursor standing on a row without a number', async () => {
    const pane = new ListPane();
    pane.open = 'models';
    pane.at = 9;
    const { quirks } = codexRuntimeSwitch({ choices: { get: async () => [] }, sleeper: NO_WAIT, binaryName: 'fy' })(
      pane,
    );
    should((await quirks.recoverFromFailedDrive('ignored', new Error('x'))).kind).equal('recovered');
    should([pane.open, pane.pressed]).eql(['no', ['Escape']]);
  });

  it('knows a model whose catalog writes its name with hyphens and whose row has a space, in sight and below', async () => {
    const spaced = MODELS.map(name => name.replace(/-(?=[A-Z])/gu, ' '));
    for (const name of ['GPT-6-Luna', 'GPT-5.6-Luna']) {
      const pane = new ListPane(spaced);
      should(await drive(pane, name)).equal('changed');
      should(pane.model).equal(name.replace(/-(?=[A-Z])/gu, ' '));
    }
    // One digit apart is another model, and two rows of one name are none.
    const without = new ListPane(['GPT-6 Sol', 'GPT-6 Luna', 'GPT-5.5', 'GPT-6.1-Sol']);
    should(await drive(without, 'GPT-5.6-Luna')).match(/did not offer gpt-5\.6-luna/u);
    const twice = new ListPane(['GPT-5.6 Luna', 'gpt-5.6 luna', 'GPT-5.5', 'GPT-6.1-Sol']);
    should(await drive(twice, 'GPT-5.6-Luna')).match(/did not offer gpt-5\.6-luna/u);
    should([without.pressed, twice.pressed]).eql([[], []]);
  });

  it('walks round to a row above the window', async () => {
    const pane = new ListPane();
    pane.at = 10;
    should(await drive(pane, 'GPT-6.2-Sol')).equal('changed');
    should(pane.pressed).eql(['Down', 'Enter', '3']);
  });

  it('says in plain words that a model is not on the list, once it has come round, and chose nothing', async () => {
    const pane = new ListPane();
    should(await drive(pane, 'GPT-9-Luna')).equal(
      "Codex's model list has no GPT-9-Luna, so nothing was changed. Try again, or type /model in its terminal.",
    );
    should(pane.pressed.every(key => key === 'Down')).equal(true);
    should(pane.pressed).have.length(MODELS.length);
  });

  it('presses nothing on a row the cursor has left since it was read', async () => {
    const pane = new ListPane();
    let looks = 0;
    pane.meddle = () => {
      looks += 1;
      // The look right before the key: a person moved the cursor in the terminal.
      if (looks === 2) pane.at = 0;
    };
    should(await drive(pane, 'GPT-5.6-Luna')).match(/the Codex picker changed before the marked row could be chosen/u);
    should(pane.pressed).eql([]);
  });

  it('gives up when the cursor does not move, and chose nothing', async () => {
    const pane = new ListPane();
    pane.key = async key => void pane.pressed.push(key);
    should(await drive(pane, 'GPT-5.6-Luna')).equal(
      'Codex did not move down its model list to gpt-5.6-luna, so nothing was changed. Try again, or type /model in its terminal.',
    );
    should(pane.pressed).eql(['Down']);
  });

  it('ends a walk down a list that never comes round', async () => {
    const pane = new ListPane(Array.from({ length: 90 }, (_, index) => `M-${index + 1}`));
    should(await drive(pane, 'GPT-5.6-Luna')).match(/has no GPT-5\.6-Luna/u);
    should(pane.pressed).have.length(60);
  });

  it('refuses the cursor keys on a pane that lends none', async () => {
    const pane = new ListPane();
    const row = { number: 4, name: 'GPT-6.1-Sol' };
    const expected: CodexCursorKeyExpectation = { kind: 'all-models', title: 'Select Model and Effort', row };
    const transport = new VerifiedPickerTransport(transportOver(pane));
    should(await transport.sendCursorKey('Down', expected).catch(String)).match(/cannot move through a Codex list/u);
    const bare = new CodexModelPickerDriver(transportOver(pane), NO_WAIT, { settleMs: 0, maxObservations: 3 });
    const refused = await bare.drive({ model: 'gpt-5.6-luna', rowName: 'GPT-5.6-Luna', effort: 'high' }).catch(String);
    should(refused).match(/did not offer gpt-5\.6-luna on the model list/u);
    should(pane.pressed).eql([]);
  });

  it('knows the marked row by its list, its title, its number and its name', () => {
    const pane = fixture('0.170.0-long-list');
    const row = { number: 4, name: 'GPT-6.1-Sol' };
    const title = 'Select Model and Effort';
    should(pickerStillMarks(pane, { kind: 'all-models', title, row })).equal(true);
    should(pickerStillMarks(pane, { kind: 'reasoning', title, row })).equal(false);
    should(pickerStillMarks(pane, { kind: 'all-models', title: 'Another', row })).equal(false);
    should(pickerStillMarks(pane, { kind: 'all-models', title, row: { ...row, number: 5 } })).equal(false);
    should(pickerStillMarks(pane, { kind: 'all-models', title, row: { ...row, name: 'GPT-6-Sol' } })).equal(false);
    const two = 'Select Model and Effort\n› 1. a\n› 2. b\n';
    should(parseCodexPickerScreen(two).marked).equal(undefined);
  });
});
