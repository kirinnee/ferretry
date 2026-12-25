import { NETWORKS, offlineGate } from '../support/offline.ts';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';
import should from 'should';
import { CLAUDE_DIALOG_RULES, CODEX_DIALOG_RULES, DIALOG_NUDGES } from '../support/dialog-rules.ts';
import type { FerretHarness, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { DialogRule } from '../../contract/dialog-rules.ts';
import { ferretClearPane } from '../../daemon/dialog-clear.ts';
import { type FormKey, RecordedHarnessSchema } from '@ferretry/core-ferrets/contract';
import { DialogRuleSchema, DialogRulesFileSchema, isGrantLabel } from '../../contract/dialog-rules.ts';
import {
  type ClearFrame,
  cursorRow,
  type DialogClearPorts,
  type DialogNotice,
  frameShows,
  planKeys,
  ruleFor,
  WardenDialogClear,
  WardenDialogWatch,
  type WatchedDialog,
  type ClearableDialogWords,
  type ScreenState,
  UNREADABLE,
} from '../../daemon/lib/index.ts';

/**
 * O14: a screen a rule knows how to leave is left AT ONCE, with the keys that decline or dismiss it — never one that grants —
 * and journalled once, with no card and no pane text. Every case runs over a FAKE frame: nothing here is a real pane.
 */

const BUILT_IN = [...CLAUDE_DIALOG_RULES, ...CODEX_DIALOG_RULES];

/** One known screen: what Ferrets would have recorded, and how the harness draws it. */
interface Screen {
  readonly rule: string;
  readonly dialog: ClearableDialogWords;
  /** The lines above the rows (a header the frame carries). */
  readonly header: readonly string[];
  /** The glyph the harness draws on the cursor row. */
  readonly glyph: '❯' | '›';
  readonly footer: string;
  /** What to expect pressed when the cursor starts on `start`. */
  readonly start: number;
  readonly keys: readonly FormKey[];
}

const row = (number: number, label: string, grantsTrust = false) => ({ number, label, grantsTrust });
const words = (
  over: Partial<ClearableDialogWords> & Pick<ClearableDialogWords, 'kind' | 'title'>,
): ClearableDialogWords => ({
  id: 'aaaaaaaaaaaaaaaa',
  harness: 'claude',
  options: [],
  ...over,
});

const SCREENS: readonly Screen[] = [
  {
    rule: 'claude-dangerous-rm',
    dialog: words({
      kind: 'permission',
      title: 'Do you want to proceed?',
      body: 'Bash wants to run: rm -rf "$TARGET"',
      options: [row(1, 'Yes'), row(2, 'No')],
    }),
    header: [
      ' Bash command',
      '   rm -rf "$TARGET"',
      ' Dangerous rm operation detected: the target is a variable that may be empty. This requires explicit approval.',
      ' Do you want to proceed?',
    ],
    glyph: '❯',
    footer: ' Esc to cancel · Tab to amend',
    start: 1,
    keys: ['Escape'],
  },
  {
    rule: 'claude-mcp-servers',
    dialog: words({
      kind: 'mcp-servers',
      title: 'New MCP server found in this project: docs',
      options: [
        row(1, 'Use this MCP server', true),
        row(2, 'Use this and all future MCP servers in this project', true),
        row(3, 'Continue without using this MCP server'),
      ],
      escape: 'cancel',
    }),
    header: ['  New MCP server found in this project: docs', '  MCP servers may execute code.'],
    glyph: '❯',
    footer: '  Enter to confirm · Esc to cancel',
    start: 1,
    keys: ['Down', 'Down', 'Enter'],
  },
  {
    rule: 'claude-settings-error',
    dialog: words({
      kind: 'settings-error',
      title: 'Settings Error',
      options: [row(1, 'Fix with Claude'), row(2, 'Exit and fix manually'), row(3, 'Continue without these settings')],
      escape: 'cancel',
    }),
    header: ['  Settings Error', '  /home/dev/.claude/settings.json'],
    glyph: '❯',
    footer: '  Enter to confirm · Esc to cancel',
    start: 3,
    keys: ['Enter'],
  },
  {
    rule: 'claude-lsp-recommendation',
    dialog: words({
      kind: 'other',
      title: 'LSP plugin recommendation',
      options: [
        row(1, 'Yes, install', true),
        row(2, 'No, not now'),
        row(3, 'Never for this plugin'),
        row(4, 'Disable all LSP recommendations'),
      ],
      escape: 'cancel',
    }),
    header: ['  LSP plugin recommendation', '  Would you like to install this LSP plugin?'],
    glyph: '❯',
    footer: '  Enter to confirm · Esc to cancel',
    start: 4,
    keys: ['Up', 'Up', 'Enter'],
  },
  {
    rule: 'claude-chrome-notice',
    dialog: words({ kind: 'other', title: 'Claude in Chrome', escape: 'close' }),
    header: ['  Claude in Chrome', '  Claude can use Chrome through its extension.'],
    glyph: '❯',
    footer: '  Enter to continue · Esc to close',
    start: 1,
    keys: ['Escape'],
  },
  {
    rule: 'codex-hooks-review',
    dialog: words({
      harness: 'codex',
      kind: 'hooks-review',
      title: 'Hooks need review',
      options: [
        row(1, 'Review hooks'),
        row(2, 'Trust all and continue', true),
        row(3, "Continue without trusting (hooks won't run)"),
      ],
      escape: 'skip',
    }),
    header: ['  Hooks need review', '  1 hook is new or changed.'],
    glyph: '›',
    footer: '  enter confirm · esc skip',
    start: 1,
    keys: ['Down', 'Down', 'Enter'],
  },
  {
    rule: 'codex-hooks-list',
    dialog: words({ harness: 'codex', kind: 'hooks-list', title: 'Hooks', escape: 'close' }),
    header: ['  Hooks', '  Lifecycle hooks from config'],
    glyph: '›',
    footer: '  esc close',
    start: 1,
    keys: ['Escape'],
  },
  {
    rule: 'codex-update',
    dialog: words({
      harness: 'codex',
      kind: 'update',
      title: 'Update available · 0.156.1 → 0.999.0',
      options: [
        row(1, 'Update now (runs `npm install -g @openai/codex`)'),
        row(2, 'Skip'),
        row(3, 'Skip until next version'),
      ],
      escape: 'skip',
    }),
    header: ['  Update available · 0.156.1 → 0.999.0'],
    glyph: '›',
    footer: '  enter continue · esc skip',
    start: 1,
    keys: ['Down', 'Enter'],
  },
  {
    rule: 'codex-model-successor',
    dialog: words({
      harness: 'codex',
      kind: 'other',
      title: 'Meet GPT-6 Sol',
      options: [row(1, 'Try new model'), row(2, 'Use existing model')],
      escape: 'confirm',
    }),
    header: ['  Meet GPT-6 Sol', '  Our latest Sol is more efficient.'],
    glyph: '›',
    footer: '  enter/esc confirm · ^c quit',
    start: 1,
    keys: ['Down', 'Enter'],
  },
];

/** The frame a harness draws: the header, the rows (the cursor on one) and the footer. */
function frameOf(screen: Screen, cursor: number): string {
  const rows = screen.dialog.options.map((option, index) =>
    index + 1 === cursor
      ? `  ${screen.glyph} ${screen.glyph === '›' ? `${String(option.number)}. ` : ''}${option.label}`
      : `    ${screen.glyph === '›' ? `${String(option.number)}. ` : ''}${option.label}`,
  );
  return ['', ...screen.header, '', ...rows, '', screen.footer].join('\n');
}

/** A frame as the runner reads it, with the dialog reading the runner would attach (none for a screen no rule asks it of). */
const shown = (visible: string, dialog?: ClearFrame['dialog']): ClearFrame => ({ visible, blocking: 'dialog', dialog });

/** What the runner's reader says blocks a screen of this kind. */
const blockingOf = (screen: Screen): 'permission' | 'dialog' =>
  screen.dialog.kind === 'permission' ? 'permission' : 'dialog';

/** A ferret's pane that obeys its keys: arrows move the cursor, Enter and Esc leave the screen (unless it is stuck). */
function fakePane(screen: Screen, options: { readonly stuck?: boolean; readonly refuse?: boolean } = {}) {
  const state = { cursor: screen.start, gone: false, pressed: [] as FormKey[] };
  const ports = {
    words: async (): Promise<ClearableDialogWords | undefined> => screen.dialog,
    frame: async (): Promise<ClearFrame | undefined> =>
      state.gone
        ? { visible: '\n  ❯ \n', blocking: false }
        : {
            visible: frameOf(screen, state.cursor),
            blocking: blockingOf(screen),
            ...(screen.rule === 'claude-chrome-notice'
              ? { dialog: { title: 'Claude in Chrome', options: 0, footer: screen.footer.trim() } }
              : {}),
          },
    key: async (_session: string, key: FormKey): Promise<boolean> => {
      if (options.refuse === true) return false;
      state.pressed.push(key);
      if (key === 'Down') state.cursor = Math.min(screen.dialog.options.length, state.cursor + 1);
      if (key === 'Up') state.cursor = Math.max(1, state.cursor - 1);
      if ((key === 'Enter' || key === 'Escape') && options.stuck !== true) state.gone = true;
      return true;
    },
  };
  return { state, ports };
}

function stand(
  pane: Pick<DialogClearPorts, 'frame' | 'key' | 'words'>,
  rules = BUILT_IN,
  extra: Partial<DialogClearPorts> = {},
) {
  let memory: Record<string, readonly string[]> = {};
  const events: { type: string; data: Readonly<Record<string, string>> }[] = [];
  const acts: { sessionId: string; action: string; outcome: string; detail: string }[] = [];
  const nudges: { sessionId: string; text: string }[] = [];
  const clear = new WardenDialogClear({
    rules: async () => rules,
    // Provenance is the rule object: a copy a person wrote by hand is not the built-in one, whatever its id.
    builtIn: rule => BUILT_IN.includes(rule),
    nudgeOf: ruleId => DIALOG_NUDGES[ruleId],
    ...pane,
    nudge: (sessionId, text) => {
      nudges.push({ sessionId, text });
    },
    acted: (sessionId, action, outcome, detail) => {
      acts.push({ sessionId, action, outcome, detail });
    },
    sleep: async () => undefined,
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    record: (type, data) => {
      events.push({ type, data });
    },
    ...extra,
  });
  return { clear, events, nudges, acts, memory: () => memory };
}

const watched = (
  screen: Screen,
  harness: WatchedDialog['harness'] = screen.dialog.harness as WatchedDialog['harness'],
  mode: WatchedDialog['mode'] = 'auto',
): WatchedDialog => ({
  sessionId: 'f1',
  name: 'ada',
  ...(mode === undefined ? {} : { mode }),
  dialog: screen.dialog,
  ...(harness === undefined ? {} : { harness }),
});

describe('every known screen has a rule that leaves it', () => {
  for (const screen of SCREENS) {
    it(`should press ${screen.keys.join(' ')} once on the ${screen.rule} screen, journal it, and tell nobody`, async () => {
      // Arrange
      const { state, ports } = fakePane(screen);
      const { clear, events, acts } = stand(ports);

      // Act
      const first = await clear.clear([watched(screen)]);
      const second = await clear.clear([watched(screen)]);

      // Assert
      should(state.pressed).eql(screen.keys);
      should(first.toTell).eql([]);
      should(first.cleared).equal(1);
      should(second.toTell).eql([]);
      should(events).eql([
        {
          type: 'fleet.warden_dialog_autocleared',
          data: {
            sessionId: 'f1',
            harness: screen.dialog.harness as string,
            kind: screen.dialog.kind,
            rule: screen.rule,
          },
        },
      ]);
      should(acts).eql([
        {
          sessionId: 'f1',
          action: screen.dialog.kind === 'permission' ? 'refuse_command' : 'dismiss_dialog',
          outcome: 'done',
          detail:
            screen.dialog.kind === 'permission'
              ? `Declined a command prompt (rule ${screen.rule}).`
              : `Dismissed a ${screen.dialog.harness as string} ${screen.dialog.kind} screen (rule ${screen.rule}).`,
        },
      ]);
    });
  }

  it('should spell its harness the way Ferrets records a ferret’s dialog, or no rule would ever match one', () => {
    // Assert
    for (const rule of BUILT_IN) should(RecordedHarnessSchema.safeParse(rule.harness).success).equal(true);
    for (const screen of SCREENS) should(RecordedHarnessSchema.safeParse(screen.dialog.harness).success).equal(true);
  });

  it('should have a screen under test for every built-in rule', () => {
    // Assert
    should(SCREENS.map(screen => screen.rule).sort()).eql(BUILT_IN.map(rule => rule.id).sort());
  });
});

describe('a rule never grants', () => {
  it('should hold every built-in rule to the schema, and never name a row that reads as a grant', () => {
    for (const rule of BUILT_IN) {
      should(DialogRuleSchema.safeParse(rule).success).equal(true);
      if ('choose' in rule.action) should(isGrantLabel(rule.action.choose)).equal(false);
    }
  });

  it('should plan no row of any known screen that the harness marks as trusting or that reads as a grant', () => {
    for (const screen of SCREENS) {
      const rule = ruleFor(screen.dialog, BUILT_IN);
      should(rule?.id).equal(screen.rule);
      const plan = planKeys(rule as NonNullable<typeof rule>, screen.dialog, frameOf(screen, screen.start));
      should(typeof plan).equal('object');
      if (typeof plan === 'string' || plan.row === undefined) continue;
      const chosen = screen.dialog.options.find(option => option.number === plan.row);
      should(chosen?.grantsTrust).equal(false);
      should(isGrantLabel(chosen?.label ?? '', chosen?.grantsTrust)).equal(false);
    }
  });

  it('should refuse a rule that names a granting row, in a file and in the planner', () => {
    // Arrange
    const grants = [
      'Yes',
      'Trust all and continue',
      'Use this MCP server',
      "Yes, and don't ask again",
      'Always allow',
      'Approve',
    ];

    for (const choose of grants) {
      // Assert
      const file = { rules: [{ id: 'x', harness: 'codex', kind: 'other', title: 'x', action: { choose } }] };
      should(DialogRulesFileSchema.safeParse(file).success).equal(false);
      const screen = SCREENS[1] as Screen;
      const rule = { id: 'x', harness: 'claude', kind: 'mcp-servers', title: '.', action: { choose } } as const;
      const dialog = { ...screen.dialog, options: [row(1, choose), row(2, 'Continue without using this MCP server')] };
      should(planKeys(rule, dialog, frameOf({ ...screen, dialog }, 1))).equal('grants');
    }
  });

  it('should never plan a row the harness marked grantsTrust, whatever its words say', () => {
    // Arrange
    const screen = SCREENS[1] as Screen;
    const dialog = {
      ...screen.dialog,
      options: [row(1, 'Carry on', true), row(2, 'Continue without using this MCP server')],
    };
    const rule = {
      id: 'x',
      harness: 'claude',
      kind: 'mcp-servers',
      title: '.',
      action: { choose: 'Carry on' },
    } as const;

    // Act
    const plan = planKeys(rule, dialog, frameOf({ ...screen, dialog }, 2));

    // Assert
    should(plan).equal('grants');
  });

  it('should refuse a pattern that does not compile, and a rule with no title or fixed line', () => {
    // Assert
    should(
      DialogRuleSchema.safeParse({ id: 'x', harness: 'codex', kind: 'other', title: '(', action: { press: 'escape' } })
        .success,
    ).equal(false);
    should(
      DialogRuleSchema.safeParse({ id: 'x', harness: 'codex', kind: 'other', action: { press: 'escape' } }).success,
    ).equal(false);
  });
});

describe('planning the keys', () => {
  const screen = SCREENS[1] as Screen;
  const rule = BUILT_IN.find(each => each.id === screen.rule) as NonNullable<(typeof BUILT_IN)[number]>;

  it('should plan nothing when there is no Esc, no such row, or the cursor cannot be read', () => {
    // Assert
    const esc = { id: 'x', harness: 'codex', kind: 'other', title: '.', action: { press: 'escape' } } as const;
    should(planKeys(esc, { ...screen.dialog, kind: 'other', escape: undefined }, '')).equal('no-escape');
    should(planKeys({ ...rule, action: { choose: 'Nope' } }, screen.dialog, frameOf(screen, 1))).equal('no-row');
    should(planKeys(rule, screen.dialog, '\n  nothing here\n')).equal('cursor-unknown');
  });

  it('should read the cursor only when exactly one row carries it', () => {
    // Assert
    should(cursorRow(frameOf(screen, 2), screen.dialog)).equal(2);
    should(cursorRow(`${frameOf(screen, 1)}\n  ❯ Continue without using this MCP server`, screen.dialog)).equal(
      undefined,
    );
    should(cursorRow('', screen.dialog)).equal(undefined);
  });

  it('should match a rule only on its harness, kind and title, and read a permission prompt by its tool', () => {
    // Assert
    should(ruleFor({ ...screen.dialog, harness: 'codex' }, BUILT_IN)).equal(undefined);
    should(ruleFor({ ...screen.dialog, title: 'Something else' }, BUILT_IN)).equal(undefined);
    should(ruleFor({ ...screen.dialog, harness: undefined }, BUILT_IN)).equal(undefined);
    const rm = SCREENS[0] as Screen;
    should(ruleFor(rm.dialog, BUILT_IN)?.id).equal('claude-dangerous-rm');
    should(ruleFor({ ...rm.dialog, body: 'Read wants to read: x' }, BUILT_IN)).equal(undefined);
    should(ruleFor({ ...rm.dialog, body: undefined }, BUILT_IN)).equal(undefined);
  });

  it('should find a fixed phrase only on a printed line, not inside a command', () => {
    // Arrange
    const rm = SCREENS[0] as Screen;
    const dangerous = BUILT_IN.find(each => each.id === 'claude-dangerous-rm') as NonNullable<
      (typeof BUILT_IN)[number]
    >;
    const ordinary = ['  Bash command', '  echo "Dangerous rm operation detected"', '  Do you want to proceed?'].join(
      '\n',
    );

    // Assert
    should(frameShows(dangerous, rm.dialog, shown(frameOf(rm, 1)))).equal(true);
    should(frameShows(dangerous, rm.dialog, shown(ordinary))).equal(false);
    should(frameShows(rule, screen.dialog, shown(frameOf(screen, 1)))).equal(true);
    should(frameShows(rule, screen.dialog, shown('\n  something else\n'))).equal(false);
  });

  it('should treat a pattern that stopped compiling as matching nothing', () => {
    // Assert
    const broken = { ...rule, title: '(' } as unknown as typeof rule;
    should(ruleFor(screen.dialog, [broken])).equal(undefined);
  });
});

describe('what a ferret is told after its prompt was declined', () => {
  it('should nudge the ferret, once and in plain words, after the dangerous-rm Esc — and say nothing after a choice', async () => {
    // Arrange
    const rm = SCREENS[0] as Screen;
    const mcp = SCREENS[1] as Screen;
    const first = stand(fakePane(rm).ports);
    const second = stand(fakePane(mcp).ports);

    // Act
    await first.clear.clear([watched(rm)]);
    await first.clear.clear([watched(rm)]);
    await second.clear.clear([watched(mcp)]);

    // Assert
    should(first.nudges).have.length(1);
    should(first.nudges[0]?.sessionId).equal('f1');
    should(first.nudges[0]?.text).match(/explicit absolute rm paths/u);
    should(second.nudges).eql([]);
  });

  it('should not nudge a ferret whose Esc was never pressed', async () => {
    // Arrange
    const rm = SCREENS[0] as Screen;
    const { ports } = fakePane(rm, { refuse: true });
    const { clear, nudges } = stand(ports);

    // Act
    await clear.clear([watched(rm)]);

    // Assert
    should(nudges).eql([]);
  });
});

describe('when the keys cannot go', () => {
  const screen = SCREENS[1] as Screen;

  it('should press nothing for a recorded dialog the pane no longer shows', async () => {
    // Arrange
    const { state, ports } = fakePane(screen);
    state.gone = true;
    const { clear } = stand(ports);

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql([]);
    should(result).eql({ toTell: [], cleared: 0 });
  });

  it('should press nothing when the runner reads no dialog or prompt on the frame', async () => {
    // Arrange
    const { state, ports } = fakePane(screen);
    const { clear } = stand({ ...ports, frame: async () => ({ visible: frameOf(screen, 1), blocking: false }) });

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell).eql([]);
  });

  it('should press nothing when the record says a dialog but the live frame is a permission prompt with spoofed lines', async () => {
    // Arrange: a Bash permission prompt whose command text holds the recorded title and a row-3 look-alike line.
    const { state, ports } = fakePane(screen);
    const spoofed = [
      ' Bash command',
      '   echo "New MCP server found in this project: docs"',
      '   ❯ 3. Continue without using this MCP server',
      ' Do you want to proceed?',
      '',
      '   ❯ 1. Yes',
      '     2. No',
    ].join('\n');
    const { clear, events } = stand({ ...ports, frame: async () => ({ visible: spoofed, blocking: 'permission' }) });

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.cleared).equal(0);
    should(events.map(event => event.type)).eql([]);
  });

  it('should press nothing for a permission rule when the live frame is a dialog, not a permission prompt', async () => {
    // Arrange
    const rm = SCREENS[0] as Screen;
    const { state, ports } = fakePane(rm);
    const { clear } = stand({ ...ports, frame: async () => ({ visible: frameOf(rm, 1), blocking: 'dialog' }) });

    // Act
    const result = await clear.clear([watched(rm)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.cleared).equal(0);
  });

  it('should hand the dialog to the notice when a key is refused, and press no more', async () => {
    // Arrange
    const { state, ports } = fakePane(screen, { refuse: true });
    const { clear, events } = stand(ports);

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell.map(each => each.sessionId)).eql(['f1']);
    should(events.map(event => event.type)).eql([]);
  });

  it('should not press Enter when the cursor never reached the chosen row', async () => {
    // Arrange
    const { state, ports } = fakePane(screen);
    const { clear } = stand({ ...ports, frame: async () => ({ visible: frameOf(screen, 1), blocking: 'dialog' }) });

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).not.containEql('Enter');
    should(result.toTell).have.length(1);
  });

  it('should hand a screen back, with no keys, when the plan has no row to press', async () => {
    // Arrange
    const { state, ports } = fakePane(screen);
    const { clear, events } = stand({
      ...ports,
      frame: async () => ({ visible: '\n  New MCP server found in this project: docs\n', blocking: 'dialog' }),
    });

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell).have.length(1);
    should(events.map(event => event.type)).eql(['fleet.warden_dialog_clear_skipped']);
  });

  it('should tell the dialog to the owner ONCE when the keys went and the screen is still up', async () => {
    // Arrange
    const { state, ports } = fakePane(screen, { stuck: true });
    const { clear, events } = stand(ports);

    // Act
    const first = await clear.clear([watched(screen)]);
    const second = await clear.clear([watched(screen)]);
    const third = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql(['Down', 'Down', 'Enter']);
    should(first.toTell).eql([]);
    should(second.toTell).have.length(1);
    should(third.toTell).have.length(1);
    should(events.map(event => event.type)).eql([
      'fleet.warden_dialog_autocleared',
      'fleet.warden_dialog_clear_failed',
    ]);
  });

  it('should leave a dialog no rule names to the notice, untouched', async () => {
    // Arrange
    const { state, ports } = fakePane(screen);
    const { clear } = stand(ports, []);

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell).have.length(1);
  });

  it('should key the same screen again when it comes back after it left', async () => {
    // Arrange
    const { state, ports } = fakePane(screen);
    const { clear } = stand(ports);
    await clear.clear([watched(screen)]);
    await clear.clear([]);
    state.gone = false;
    state.cursor = screen.start;

    // Act
    const again = await clear.clear([watched(screen)]);

    // Assert
    should(again.cleared).equal(1);
    should(state.pressed).have.length(6);
  });
});

describe('the dialog watch with a clearer', () => {
  it('should raise no notice for a screen a rule cleared, and one notice when the keys failed', async () => {
    // Arrange
    const screen = SCREENS[1] as Screen;
    const { ports } = fakePane(screen, { stuck: true });
    const { clear } = stand(ports);
    const raised: DialogNotice[] = [];
    let memory: Record<string, readonly string[]> = {};
    const watch = new WardenDialogWatch({
      dialogs: async () => ({ dialogs: [watched(screen)], unreadable: [] }),
      memory: {
        read: async () => memory,
        write: async next => {
          memory = next;
        },
      },
      notices: {
        raise: async notice => {
          raised.push(notice);
          return 'created';
        },
        clear: async () => undefined,
      },
      clear,
      record: () => undefined,
    });

    // Act
    await watch.look(true);
    const quiet = raised.length;
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(quiet).equal(0);
    should(raised).have.length(1);
  });

  it('should not clear anything while the Warden is off, and survive a clearer that throws', async () => {
    // Arrange
    const screen = SCREENS[1] as Screen;
    const { state, ports } = fakePane(screen);
    const { clear } = stand(ports);
    const events: string[] = [];
    const build = (clearer: {
      clear(dialogs: readonly WatchedDialog[]): Promise<{ readonly toTell: readonly WatchedDialog[] }>;
    }) =>
      new WardenDialogWatch({
        dialogs: async () => ({ dialogs: [watched(screen)], unreadable: [] }),
        memory: { read: async () => ({}), write: async () => undefined },
        notices: { raise: async () => 'created', clear: async () => undefined },
        clear: clearer,
        record: type => {
          events.push(type);
        },
      });

    // Act
    await build(clear).look(false);
    const plan = await build({
      clear: async () => {
        throw new Error('no pane');
      },
    }).look(true);

    // Assert
    should(state.pressed).eql([]);
    should(events).containEql('fleet.warden_dialog_clear_unavailable');
    should(plan?.raise).have.length(1);
  });
});

/** A fleet session whose registered key has no family row: it carries no harness at all. */
const unregistered = (screen: Screen): WatchedDialog => ({ sessionId: 'f1', name: 'ada', dialog: screen.dialog });

describe('the ferret’s REGISTERED harness chooses the rule and the keys, never the screen', () => {
  const codex = SCREENS.find(each => each.rule === 'codex-hooks-list') as Screen;
  const claude = SCREENS.find(each => each.rule === 'claude-settings-error') as Screen;

  it('should press nothing on a third harness whose pane paints Codex’s screen (its key has no family row)', async () => {
    // Arrange: a fake third harness; the screen reads as Codex's, but the ferret is registered as no known family.
    const { state, ports } = fakePane(codex);
    const { clear, events } = stand(ports);

    // Act
    const result = await clear.clear([unregistered(codex)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.cleared).equal(0);
    should(result.toTell.map(each => each.sessionId)).eql(['f1']);
    should(events).eql([]);
  });

  it('should press nothing on a third harness registered under the family word `claude` (it has no family either)', async () => {
    // Arrange: such a fleet session carries no family (`recordedFamilyOfKey('claude')` is none), and its pane paints Claude's.
    const { state, ports } = fakePane(claude);
    const { clear } = stand(ports);

    // Act
    const result = await clear.clear([unregistered(claude)]);

    // Assert
    should(state.pressed).eql([]);
    should(result.cleared).equal(0);
    should(result.toTell).eql([unregistered(claude)]);
  });

  it('should press nothing when the screen words name another family than the registered one', async () => {
    // Arrange: registered as Claude, the pane prints Codex's list: the screen may confirm, never choose.
    const { state, ports } = fakePane(codex);
    const { clear } = stand(ports);

    // Act
    const result = await clear.clear([watched(codex, 'claude')]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell.length).equal(1);
  });

  it('should still press Claude’s and Codex’s keys when the registered family and the screen agree', async () => {
    for (const screen of [claude, codex]) {
      // Arrange
      const { state, ports } = fakePane(screen);
      const { clear } = stand(ports);

      // Act
      const result = await clear.clear([watched(screen)]);

      // Assert
      should(state.pressed).eql(screen.keys);
      should(result.cleared).equal(1);
    }
  });
});

describe('a key is sent only if the live notice is still on screen when it is written (Claude in Chrome)', () => {
  const chrome = SCREENS.find(screen => screen.rule === 'claude-chrome-notice') as Screen;
  const NOTICE = frameOf(chrome, 1);
  const NOTICE_READING = { title: 'Claude in Chrome', options: 0, footer: 'Enter to continue · Esc to close' };
  /** A working Claude composer: its footer says Esc interrupts the agent's work. */
  const COMPOSER = ['● Reading the files…', '', '─'.repeat(40), '❯ ', '─'.repeat(40), '  esc to interrupt'].join('\n');

  /** Ferrets' form seam over a pane that shows the notice for `noticeReads` captures, then a working composer. */
  function seam(noticeReads: number, later = COMPOSER, laterDialog: ClearFrame['dialog'] = undefined) {
    let reads = 0;
    const pressed: FormKey[] = [];
    const harness = {
      form: {
        capture: async () => {
          reads += 1;
          const shown = reads <= noticeReads;
          // The runner's own reading rides on the frame: the notice reads as the notice, the later frame as given.
          return shown
            ? { ok: true, value: { visible: NOTICE, blocking: 'dialog', dialog: NOTICE_READING } }
            : {
                ok: true,
                value: {
                  visible: later,
                  blocking: laterDialog === undefined ? undefined : 'dialog',
                  dialog: laterDialog,
                },
              };
        },
        key: async (key: FormKey) => {
          pressed.push(key);
          return { ok: true, value: undefined };
        },
      },
    } as unknown as FerretHarness;
    const pane = ferretClearPane({ harness: async () => harness } as unknown as Pick<FerretsApi, 'harness'>);
    return { pressed, ports: { frame: pane.frame, key: pane.key, words: async () => chrome.dialog } };
  }

  it('should press Escape when the notice is still there at the write (control)', async () => {
    // Arrange
    const { pressed, ports } = seam(99);
    const { clear } = stand(ports);

    // Act
    const result = await clear.clear([watched(chrome)]);

    // Assert
    should(pressed).eql(['Escape']);
    should(result.cleared).equal(1);
  });

  it('should press nothing, and hand the notice back, when a working composer replaced it before the key went', async () => {
    // Arrange: the look's frame read sees the notice; the write path's own re-read sees the composer
    const { pressed, ports } = seam(1);
    const { clear, events } = stand(ports);

    // Act
    const result = await clear.clear([watched(chrome)]);

    // Assert
    should(pressed).eql([]);
    should(result.cleared).equal(0);
    should(result.toTell).have.length(1);
    should(events.filter(event => event.type === 'fleet.warden_dialog_autocleared')).eql([]);
  });

  const FOOTER = '  Enter to continue · Esc to close';
  const OTHER_TITLE = ['', '  Something else entirely', '  A different notice.', '', FOOTER].join('\n');
  const WITH_ROWS = ['', '  Claude in Chrome', '  Turn it on?', '', '  ❯ Enable', '    Not now', '', FOOTER].join('\n');
  const NUMBERED_ROWS = [
    '',
    '  Claude in Chrome',
    '  Turn it on?',
    '',
    '  ❯ 1. Enable',
    '    2. Not now',
    '',
    FOOTER,
  ].join('\n');
  /** The notice's title only in prose above a different screen that carries the same footer. */
  const TITLE_IN_PROSE = ['  the Claude in Chrome', '', '  Another heading', '', FOOTER].join('\n');
  /** A short separator inside a selected row's details: a line scan loses the row, the reader keeps it. */
  const TRAP = [
    '─'.repeat(80),
    '  Other dialog',
    '',
    '  ❯ 1. Keep this dialog open',
    '       ---',
    '       Claude in Chrome',
    '       a detail line',
    '',
    FOOTER,
  ].join('\n');
  const FRESH: readonly (readonly [string, string, NonNullable<ClearFrame['dialog']>])[] = [
    [
      'another title and the exact footer',
      OTHER_TITLE,
      { title: 'Something else entirely', options: 0, footer: FOOTER.trim() },
    ],
    ['the title, the footer and rows', WITH_ROWS, { title: 'Claude in Chrome', options: 2, footer: FOOTER.trim() }],
    [
      'the title, the footer and numbered rows',
      NUMBERED_ROWS,
      { title: 'Claude in Chrome', options: 2, footer: FOOTER.trim() },
    ],
    [
      'the title only in prose above another screen with the footer',
      TITLE_IN_PROSE,
      { title: 'Another heading', options: 0, footer: FOOTER.trim() },
    ],
    [
      'a separator in a row’s details that hides the row from a line scan (the reader sees one row)',
      TRAP,
      { title: 'Other dialog', options: 1, footer: FOOTER.trim() },
    ],
  ];

  for (const [name, fresh, reading] of FRESH) {
    it(`should press nothing, and tell the owner, when the fresh frame at the write shows ${name}`, async () => {
      // Arrange: the look and the recorded words say the Chrome notice; the write path's own re-read says otherwise
      const { pressed, ports } = seam(1, fresh, reading);
      const { clear, events } = stand(ports);

      // Act
      const result = await clear.clear([watched(chrome)]);

      // Assert
      should(pressed).eql([]);
      should(result.cleared).equal(0);
      should(result.toTell).have.length(1);
      should(events.filter(event => event.type === 'fleet.warden_dialog_autocleared')).eql([]);
    });
  }

  it('should read the notice by its own title, footer and zero rows in the very frame it checks', () => {
    // Arrange
    const rule = BUILT_IN.find(each => each.id === 'claude-chrome-notice') as NonNullable<(typeof BUILT_IN)[number]>;

    // Assert
    for (const [, fresh, reading] of FRESH) should(frameShows(rule, chrome.dialog, shown(fresh, reading))).equal(false);
    should(frameShows(rule, chrome.dialog, shown(NOTICE, NOTICE_READING))).equal(true);
    // No reading of the frame, no notice: the Warden keeps no parse of its own.
    should(frameShows(rule, chrome.dialog, shown(NOTICE))).equal(false);
  });

  it('should not match a Claude in Chrome title that has rows, nor a frame without the notice’s own footer', () => {
    // Arrange
    const rule = BUILT_IN.find(each => each.id === 'claude-chrome-notice') as NonNullable<(typeof BUILT_IN)[number]>;
    const withRows = words({
      kind: 'other',
      title: 'Claude in Chrome',
      options: [row(1, 'Enable'), row(2, 'Not now')],
    });

    // Assert
    should(ruleFor(withRows, BUILT_IN)).be.undefined();
    should(
      frameShows(rule, chrome.dialog, shown(['  Claude in Chrome', '  ❯ ', '  esc to interrupt'].join('\n'))),
    ).equal(false);
    should(frameShows(rule, chrome.dialog, shown(NOTICE, NOTICE_READING))).equal(true);
  });
});

describe('a ferret the owner drives: only the owner’s list, only while idle', () => {
  const LISTED = [
    'claude-mcp-servers',
    'claude-settings-error',
    'claude-lsp-recommendation',
    'claude-chrome-notice',
    'codex-update',
    'codex-model-successor',
  ];
  const OFF_LIST = ['claude-dangerous-rm', 'codex-hooks-review', 'codex-hooks-list'];
  const screenOf = (rule: string): Screen => SCREENS.find(each => each.rule === rule) as Screen;
  const states = (...seen: ScreenState[]) => {
    const asked: string[] = [];
    let at = 0;
    return {
      asked,
      port: async (sessionId: string): Promise<ScreenState> => {
        asked.push(sessionId);
        return seen[Math.min(at++, seen.length - 1)] as ScreenState;
      },
    };
  };

  it('should know every built-in rule: listed or off the list, never neither', () => {
    // Assert
    should([...LISTED, ...OFF_LIST].sort()).eql(BUILT_IN.map(rule => rule.id).sort());
  });

  for (const rule of LISTED) {
    const screen = screenOf(rule);
    it(`should answer ${rule} in an interactive ferret that is idle, and tell nobody`, async () => {
      // Arrange
      const { state, ports } = fakePane(screen);
      const gate = states('idle');
      const { clear, events } = stand(ports, BUILT_IN, { screenState: gate.port });

      // Act
      const result = await clear.clear([watched(screen, undefined, 'interactive')]);

      // Assert
      should(state.pressed).eql(screen.keys);
      should(result).eql({ toTell: [], cleared: 1 });
      should(events.map(event => event.type)).eql(['fleet.warden_dialog_autocleared']);
      should(gate.asked.length).be.aboveOrEqual(screen.keys.length);
    });

    for (const held of ['held', 'typing'] as const)
      it(`should type nothing, ever, and say nothing on ${rule} while the screen is ${held}`, async () => {
        // Arrange
        const { state, ports } = fakePane(screen);
        const { clear, events, memory } = stand(ports, BUILT_IN, { screenState: states(held).port });

        // Act
        const result = await clear.clear([watched(screen, undefined, 'interactive')]);

        // Assert
        should(state.pressed).eql([]);
        should(result).eql({ toTell: [], cleared: 0 });
        should(events).eql([]);
        should(memory()).eql({});
      });

    it(`should type nothing on ${rule} when the screen cannot be read, and tell the owner`, async () => {
      // Arrange
      const { state, ports } = fakePane(screen);
      const { clear } = stand(ports, BUILT_IN, { screenState: states('unknown').port });
      const dialog = watched(screen, undefined, 'interactive');

      // Act
      const result = await clear.clear([dialog]);

      // Assert
      should(state.pressed).eql([]);
      should(result.toTell).eql([dialog]);
    });
  }

  it('should never press when no gate is wired, or when the gate throws', async () => {
    // Arrange
    const screen = screenOf('claude-settings-error');
    const bare = fakePane(screen);
    const broken = fakePane(screen);
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    const none = await stand(bare.ports).clear.clear([dialog]);
    const thrown = await stand(broken.ports, BUILT_IN, {
      screenState: async () => {
        throw new Error('no pane');
      },
    }).clear.clear([dialog]);

    // Assert
    should(bare.state.pressed).eql([]);
    should(broken.state.pressed).eql([]);
    should(none.toTell).eql([dialog]);
    should(thrown.toTell).eql([dialog]);
  });

  for (const rule of OFF_LIST)
    it(`should leave ${rule} on screen in an interactive ferret and tell the owner (it stays on the notice path)`, async () => {
      // Arrange
      const screen = screenOf(rule);
      const { state, ports } = fakePane(screen);
      const gate = states('idle');
      const { clear, events } = stand(ports, BUILT_IN, { screenState: gate.port });
      const dialog = watched(screen, undefined, 'interactive');

      // Act
      const result = await clear.clear([dialog]);

      // Assert
      should(state.pressed).eql([]);
      should(result).eql({ toTell: [dialog], cleared: 0 });
      should(events).eql([]);
      should(gate.asked).eql([]);
    });

  it('should never press a rule the owner taught on an interactive ferret, however plain it is', async () => {
    // Arrange
    const screen = screenOf('claude-settings-error');
    const taught = [{ ...BUILT_IN.find(rule => rule.id === screen.rule), id: 'taught-settings' } as DialogRule];
    const { state, ports } = fakePane(screen);
    const { clear } = stand(ports, taught, { screenState: states('idle').port });
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    const result = await clear.clear([dialog]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell).eql([dialog]);
  });

  it('should never press a hand-written rule that reuses a listed built-in id (provenance, not the id)', async () => {
    // Arrange: the same id, the same rows, written in warden-dialogs.yaml: a different rule.
    const screen = screenOf('claude-settings-error');
    const imposter = { ...(BUILT_IN.find(rule => rule.id === screen.rule) as DialogRule) };
    const { state, ports } = fakePane(screen);
    const gate = states('idle');
    const { clear } = stand(ports, [imposter], { screenState: gate.port });
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    const result = await clear.clear([dialog]);

    // Assert
    should(state.pressed).eql([]);
    should(result).eql({ toTell: [dialog], cleared: 0 });
    should(gate.asked).eql([]);
  });

  it('should never press in an interactive ferret when the provenance of a rule is not known', async () => {
    // Arrange
    const screen = screenOf('claude-settings-error');
    const { state, ports } = fakePane(screen);
    const { clear } = stand(ports, BUILT_IN, { screenState: states('idle').port, builtIn: undefined });
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    const result = await clear.clear([dialog]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell).eql([dialog]);
  });

  it('should keep a screen the owner was told of told while it is held or typing, so its notice is not closed and raised again', async () => {
    // Arrange
    const screen = screenOf('claude-settings-error');
    const { state, ports } = fakePane(screen);
    const { clear, memory } = stand(ports, BUILT_IN, { screenState: states('unknown', 'held', 'typing', 'held').port });
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    const looks = [await clear.clear([dialog])];
    const afterTold = memory();
    for (let look = 0; look < 3; look += 1) looks.push(await clear.clear([dialog]));

    // Assert
    should(looks.map(each => each.toTell)).eql([[dialog], [dialog], [dialog], [dialog]]);
    should(afterTold.f1?.[1]).equal('told');
    should(afterTold.f1?.[0]).match(/^aaaaaaaaaaaaaaaa#[0-9a-f]+$/u);
    should(memory()).eql(afterTold);
    should(state.pressed).eql([]);
  });

  it('should say nothing on a held screen the owner was never told of, and answer a told one once it is idle', async () => {
    // Arrange
    const screen = screenOf('claude-settings-error');
    const { state, ports } = fakePane(screen);
    const { clear, memory } = stand(ports, BUILT_IN, { screenState: states('held', 'unknown', 'idle').port });
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    const silent = await clear.clear([dialog]);
    const told = await clear.clear([dialog]);
    const answered = await clear.clear([dialog]);

    // Assert
    should(silent.toTell).eql([]);
    should(told.toTell).eql([dialog]);
    should(answered).eql({ toTell: [], cleared: 1 });
    should(state.pressed).eql(screen.keys);
    should(Object.keys(memory())).eql(['f1']);
    should(memory().f1).have.length(1);
  });

  it('should keep a told screen told when a person takes it between the look and the key', async () => {
    // Arrange: told on the first look; idle at the look, then typing when the first key is about to go.
    const screen = screenOf('claude-settings-error');
    const { state, ports } = fakePane(screen);
    const { clear } = stand(ports, BUILT_IN, { screenState: states('unknown', 'idle', 'typing').port });
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    await clear.clear([dialog]);
    const second = await clear.clear([dialog]);

    // Assert
    should(state.pressed).eql([]);
    should(second.toTell).eql([dialog]);
  });

  it('should stop at the next key when a person starts typing mid-answer, and press nothing more', async () => {
    // Arrange: three keys (Up, Up, Enter); the person types after the first.
    const screen = screenOf('claude-lsp-recommendation');
    const { state, ports } = fakePane(screen);
    const gate = states('idle', 'idle', 'typing');
    const { clear, memory } = stand(ports, BUILT_IN, { screenState: gate.port });

    // Act
    const result = await clear.clear([watched(screen, undefined, 'interactive')]);

    // Assert
    should(state.pressed).eql(['Up']);
    should(result).eql({ toTell: [], cleared: 0 });
    should(memory()).eql({});
  });

  it('should treat a ferret with no recorded mode as the owner’s, never as autonomous', async () => {
    // Arrange
    const screen = screenOf('claude-settings-error');
    const { state, ports } = fakePane(screen);
    const { clear } = stand(ports);

    // Act
    const { mode: _mode, ...unknown } = watched(screen);
    const result = await clear.clear([unknown]);

    // Assert
    should(state.pressed).eql([]);
    should(result.toTell).eql([unknown]);
  });

  it('should not ask the gate at all for an autonomous ferret, and press as before', async () => {
    // Arrange
    const screen = screenOf('codex-hooks-review');
    const { state, ports } = fakePane(screen);
    const gate = states('held');
    const { clear } = stand(ports, BUILT_IN, { screenState: gate.port });

    // Act
    const result = await clear.clear([watched(screen)]);

    // Assert
    should(state.pressed).eql(screen.keys);
    should(result).eql({ toTell: [], cleared: 1 });
    should(gate.asked).eql([]);
  });

  it('should hand a listed screen whose keys did not take to the notice on the next look, as an autonomous one', async () => {
    // Arrange
    const screen = screenOf('claude-settings-error');
    const { ports } = fakePane(screen, { stuck: true });
    const { clear } = stand(ports, BUILT_IN, { screenState: states('idle').port });
    const dialog = watched(screen, undefined, 'interactive');

    // Act
    const first = await clear.clear([dialog]);
    const second = await clear.clear([dialog]);

    // Assert
    should(first.toTell).eql([]);
    should(second.toTell).eql([dialog]);
  });
});

describe('dialog keys share the conditional live launch', () => {
  for (const mode of ['auto', 'interactive'] as const)
    for (const later of ['idle', 'held', 'typing', 'unknown'] as const)
      it(`rechecks ${mode} screen state inside the key queue (${later})`, async () => {
        const screen = SCREENS.find(value => value.rule === 'claude-chrome-notice')!;
        const fake = fakePane(screen);
        let inside = false;
        const launches: string[] = [];
        const { clear } = stand(
          {
            ...fake.ports,
            frame: async () => ({ ...(await fake.ports.frame())!, launch: 'launch-1' }),
            key: async (id, key, stillOn, only) => {
              should(only).not.equal(undefined);
              launches.push(only!.launch);
              inside = true;
              if (!(await only!.confirm())) return false;
              const live = await fake.ports.frame();
              return live !== undefined && stillOn(live) && (await fake.ports.key(id, key));
            },
          },
          BUILT_IN,
          { screenState: async () => (inside ? later : 'idle') },
        );
        const result = await clear.clear([watched(screen, 'claude', mode)]);
        should(launches).eql(['launch-1']);
        should(fake.state.pressed).eql(later === 'idle' ? ['Escape'] : []);
        should(result.cleared).equal(later === 'idle' ? 1 : 0);
      });
});

for (const network of NETWORKS)
  it('offline dialog clear: ' + network, async () => {
    const screen = SCREENS[0]!;
    const pane = fakePane(screen);
    const h = stand(pane.ports, BUILT_IN, { offlineNow: offlineGate(network) });
    await h.clear.clear([watched(screen)]);
    should(h.events.filter(e => e.type === 'fleet.warden_dialog_autocleared').length).equal(
      network === 'refused' ? 0 : 1,
    );
    if (network === 'refused') {
      should(h.memory()).eql({});
      should(h.nudges).eql([]);
    }
  });

it('skips a dialog key if connectivity fails during its frame read', async () => {
  const screen = SCREENS[0]!;
  const pane = fakePane(screen);
  let down = false;
  const h = stand(
    {
      ...pane.ports,
      frame: async () => {
        const f = await pane.ports.frame();
        down = true;
        return f;
      },
    },
    BUILT_IN,
    { offlineNow: async () => down },
  );
  await h.clear.clear([watched(screen)]);
  should(pane.state.pressed).eql([]);
  should(h.memory()).eql({});
});

it('a guarded prompt hint preserves immediate delivery and queue fallback', async () => {
  for (const allow of [false, true])
    for (const accepts of [false, true]) {
      const trace: string[] = [];
      const pane = ferretClearPane(
        {
          harness: async () => {
            trace.push('harness');
            return {
              deliver: async () => {
                trace.push('deliver');
                return { ok: accepts };
              },
              queue: async () => {
                trace.push('queue');
              },
            } as never;
          },
          prompt: async () => undefined,
        },
        async () => {
          trace.push('guard');
          return allow;
        },
      );
      pane.nudge('f1', 'try again');
      await new Promise(resolve => setImmediate(resolve));
      should(trace).eql(
        allow
          ? accepts
            ? ['harness', 'guard', 'deliver']
            : ['harness', 'guard', 'deliver', 'guard', 'queue']
          : ['harness', 'guard'],
      );
    }
});

it('keeps the receipt of a dialog key completed just before an outage', async () => {
  const screen = SCREENS[0]!;
  const pane = fakePane(screen, { stuck: true });
  let down = false;
  const h = stand(
    {
      ...pane.ports,
      key: async (id, key) => {
        const result = await pane.ports.key(id, key);
        down = true;
        return result;
      },
    },
    BUILT_IN,
    { offlineNow: async () => down },
  );
  await h.clear.clear([watched(screen)]);
  expect(pane.state.pressed).toEqual(['Escape']);
  const kept = Object.values(h.memory());
  expect(kept).toHaveLength(1);
  expect(kept[0]).toHaveLength(1);
  expect(kept[0]![0]!.startsWith(screen.dialog.id)).toBe(true);
  down = false;
  await h.clear.clear([watched(screen)]);
  expect(pane.state.pressed).toEqual(['Escape']);
});

it('an outage holds later dialogs without losing the first dialog receipt', async () => {
  const screen = SCREENS[0]!;
  const pane = fakePane(screen, { stuck: true });
  let down = false;
  const h = stand(
    {
      ...pane.ports,
      key: async (id, key) => {
        const sent = await pane.ports.key(id, key);
        down = true;
        return sent;
      },
    },
    BUILT_IN,
    { offlineNow: async () => down },
  );
  await h.clear.clear([watched(screen), { ...watched(screen), sessionId: 'later' }]);
  expect(pane.state.pressed).toEqual(['Escape']);
  const kept = Object.values(h.memory());
  expect(kept).toHaveLength(1);
  expect(kept[0]).toHaveLength(1);
  expect(kept[0]![0]!.startsWith(screen.dialog.id)).toBe(true);
});
it('connectivity is rechecked after the interactive hold read, before a dialog key', async () => {
  const screen = SCREENS.find(each => each.rule === 'claude-chrome-notice')!;
  const pane = fakePane(screen);
  let down = false;
  let holds = 0;
  const h = stand(pane.ports, BUILT_IN, {
    offlineNow: async () => down,
    screenState: async () => {
      if (++holds === 2) down = true;
      return 'idle';
    },
  });
  await h.clear.clear([watched(screen, 'claude', 'interactive')]);
  expect(pane.state.pressed).toEqual([]);
  expect(h.memory()).toEqual({});
});

it('a key the outage called off after its write-ahead is still pressed once the link is back', async () => {
  const screen = SCREENS.find(each => each.rule === 'claude-chrome-notice')!;
  const pane = fakePane(screen);
  let down = false;
  let holds = 0;
  const h = stand(pane.ports, BUILT_IN, {
    offlineNow: async () => down,
    screenState: async () => {
      if (++holds === 2) down = true;
      return 'idle';
    },
  });
  const look = async () => await h.clear.clear([watched(screen, 'claude', 'interactive')]);
  await look();
  expect(pane.state.pressed).toEqual([]);
  down = false;
  const back = await look();
  expect(pane.state.pressed.length).toBeGreaterThan(0);
  expect(back.cleared).toBe(1);
});

it('a failed clear is said once when the link drops before the look ends', async () => {
  const screen = SCREENS[0]!;
  const pane = fakePane(screen, { stuck: true });
  let down = false;
  let dropOnFrame = false;
  const h = stand(
    {
      ...pane.ports,
      frame: async () => {
        const seen = await pane.ports.frame();
        if (dropOnFrame) down = true;
        return seen;
      },
    },
    BUILT_IN,
    { offlineNow: async () => down },
  );
  await h.clear.clear([watched(screen)]);
  dropOnFrame = true;
  await h.clear.clear([watched(screen)]);
  dropOnFrame = false;
  down = false;
  await h.clear.clear([watched(screen)]);
  expect(h.events.filter(each => each.type === 'fleet.warden_dialog_clear_failed')).toHaveLength(1);
});

it('r1-3 probes outside the dialog conditional confirmation budget', async () => {
  const screen = SCREENS[0]!;
  const pane = fakePane(screen);
  let inKey = false;
  let probes = 0;
  const h = stand(
    {
      ...pane.ports,
      frame: async () => ({ ...(await pane.ports.frame())!, launch: 'L1' }),
      key: async (id, key, _still, only) => {
        inKey = true;
        try {
          if (!(await only!.confirm())) return false;
          return await pane.ports.key(id, key);
        } finally {
          inKey = false;
        }
      },
    },
    BUILT_IN,
    {
      offlineNow: async () => {
        if (inKey) probes++;
        return false;
      },
      screenState: async () => 'idle',
    },
  );
  await h.clear.clear([watched(screen)]);
  expect(probes).toBe(0);
  expect(pane.state.pressed).toEqual(['Escape']);
});
it('r1-7 keeps the automatic hint queued when online immediate delivery fails', async () => {
  const trace: string[] = [];
  const pane = ferretClearPane(
    {
      harness: async () =>
        ({
          deliver: async () => {
            trace.push('deliver');
            return { ok: false };
          },
          queue: async () => {
            trace.push('queue');
          },
        }) as never,
      prompt: async () => undefined,
    },
    async () => true,
  );
  pane.nudge('f1', 'try again');
  await new Promise(resolve => setImmediate(resolve));
  expect(trace).toEqual(['deliver', 'queue']);
});

it('the pane adapter binds captures and conditional keys to the current live launch', async () => {
  const pressed: string[] = [];
  let launch: string | undefined = 'L1';
  let change = false;
  let captureOk = true;
  let confirm = true;
  const seam = {
    capture: async () => {
      if (change) launch = 'L2';
      return captureOk ? { ok: true, value: { visible: 'dialog', blocking: 'dialog' } } : { ok: false };
    },
    keyOnly: async (key: string, only: { confirm(): Promise<boolean> }) => {
      if (!(await only.confirm()))
        return { ok: false, error: { refused: 'confirmation_declined', reason: 'declined' } };
      pressed.push(key);
      return { ok: true };
    },
  };
  const pane = ferretClearPane({
    harness: async () => ({ form: seam }) as never,
    handle: async () => launch as never,
    prompt: async () => undefined,
  });
  expect(await pane.frame('f1')).toEqual({ visible: 'dialog', blocking: 'dialog', launch: 'L1' });
  expect(await pane.key('f1', 'Escape', () => true, { launch: 'L1', confirm: async () => confirm })).toBe(true);
  confirm = false;
  expect(await pane.key('f1', 'Escape', () => true, { launch: 'L1', confirm: async () => confirm })).toBe(false);
  change = true;
  expect(await pane.frame('f1')).toBeUndefined();
  launch = undefined;
  expect(await pane.frame('f1')).toBeUndefined();
  launch = 'L1';
  change = false;
  captureOk = false;
  expect(await pane.frame('f1')).toBeUndefined();
  expect(pressed).toEqual(['Escape']);
});
it('the pane adapter refuses a required conditional key when the host has no keyOnly', async () => {
  const pane = ferretClearPane({ harness: async () => ({ form: {} }) as never, prompt: async () => undefined });
  expect(await pane.key('f1', 'Escape', () => true, { launch: 'L1', required: true, confirm: async () => true })).toBe(
    false,
  );
  expect(await pane.key('f1', 'Escape', () => true, { launch: 'L1', confirm: async () => false })).toBe(false);
});

describe('one receipt per dialog: a clear of one screen never discards another’s', () => {
  const screen = SCREENS.find(value => value.rule === 'codex-hooks-review')!;
  const second = (): WatchedDialog => ({ ...watched(screen), sessionId: 'f2', name: 'bea' });

  /** Two ferrets on the same review screen; their keys never take, so both screens stay up. */
  function twoStuck() {
    const a = fakePane(screen, { stuck: true });
    const b = fakePane(screen, { stuck: true });
    const panes = { f1: a, f2: b } as Record<string, ReturnType<typeof fakePane>>;
    return {
      a,
      b,
      ports: {
        words: async () => screen.dialog,
        frame: async (id: string) => await panes[id]!.ports.frame(),
        key: async (id: string, key: FormKey) => await panes[id]!.ports.key(id, key),
      } as unknown as Pick<DialogClearPorts, 'frame' | 'key' | 'words'>,
    };
  }

  it('should keep the receipt of a screen that stands, so one singleton clear never lets the next tick key it twice', async () => {
    const { a, b, ports } = twoStuck();
    const { clear } = stand(ports);
    const standing = [watched(screen), second()];
    await clear.clear([standing[0]!], standing);
    await clear.clear([standing[1]!], standing);
    const keysOfA = a.state.pressed.length;
    const keysOfB = b.state.pressed.length;
    // The next tick: both screens still stand. Neither is keyed again.
    await clear.clear([standing[0]!], standing);
    await clear.clear([standing[1]!], standing);
    should(a.state.pressed).have.length(keysOfA);
    should(b.state.pressed).have.length(keysOfB);
  });

  it('should keep the receipts on disk, so a restart does not key either screen again', async () => {
    const { a, b, ports } = twoStuck();
    const first = stand(ports);
    const standing = [watched(screen), second()];
    await first.clear.clear([standing[0]!], standing);
    await first.clear.clear([standing[1]!], standing);
    should(Object.keys(first.memory()).sort()).eql(['f1', 'f2']);
    const keys = [a.state.pressed.length, b.state.pressed.length];
    // A new clearer over the very same stored memory: a daemon that restarted.
    const restarted = stand(ports);
    await restarted.clear.clear([], []);
    const again = new WardenDialogClear({
      rules: async () => BUILT_IN,
      builtIn: rule => BUILT_IN.includes(rule),
      ...ports,
      nudge: () => undefined,
      acted: () => undefined,
      sleep: async () => undefined,
      memory: { read: async () => first.memory(), write: async () => undefined },
      record: () => undefined,
    });
    await again.clear([standing[0]!], standing);
    await again.clear([standing[1]!], standing);
    should([a.state.pressed.length, b.state.pressed.length]).eql(keys);
  });

  it('should forget a receipt once its screen is no longer standing', async () => {
    const { ports } = twoStuck();
    const { clear, memory } = stand(ports);
    const standing = [watched(screen), second()];
    await clear.clear([standing[0]!], standing);
    await clear.clear([standing[1]!], standing);
    await clear.clear([], [standing[1]!]);
    should(Object.keys(memory())).eql(['f2']);
  });
});

describe('a clear that is disarmed presses nothing more, inside the key guard', () => {
  const screen = SCREENS.find(value => value.rule === 'codex-hooks-review')!;

  it('should not press Enter when the feature disarms while the cursor redraws', async () => {
    const fake = fakePane(screen);
    let armed = true;
    const { clear } = stand(fake.ports, BUILT_IN, {
      armed: () => armed,
      // The pane redraws after the moves: the feature is switched off in that wait.
      sleep: async () => {
        armed = false;
      },
    });
    const result = await clear.clear([watched(screen)]);
    should(fake.state.pressed).eql(['Down', 'Down']);
    should(result.cleared).equal(0);
    should(result.toTell).eql([]);
  });

  it('should refuse inside the guarded key, right before it is typed, when the launch is bound', async () => {
    const fake = fakePane(screen);
    let armed = true;
    const { clear, memory } = stand(
      {
        ...fake.ports,
        frame: async () => ({ ...(await fake.ports.frame())!, launch: 'launch-1' }),
        key: async (id, key, stillOn, only) => {
          if (key === 'Enter') armed = false;
          if (only !== undefined && !(await only.confirm())) return false;
          const live = await fake.ports.frame();
          return live !== undefined && stillOn(live) && (await fake.ports.key(id, key));
        },
      },
      BUILT_IN,
      { armed: () => armed, screenState: async () => 'idle' },
    );
    const result = await clear.clear([watched(screen)]);
    should(fake.state.pressed).eql(['Down', 'Down']);
    should(result).eql({ toTell: [], cleared: 0 });
    // A refusal for disarming is not a failed attempt: nothing is remembered, nothing is told.
    should(memory()).eql({});
  });

  it('should press as before while armed', async () => {
    const fake = fakePane(screen);
    const { clear } = stand(fake.ports, BUILT_IN, { armed: () => true });
    await clear.clear([watched(screen)]);
    should(fake.state.pressed).eql(['Down', 'Down', 'Enter']);
  });
});

describe('a receipt ends only when a successful read shows its screen gone', () => {
  const screen = SCREENS.find(value => value.rule === 'codex-hooks-review')!;
  const second = (): WatchedDialog => ({ ...watched(screen), sessionId: 'f2', name: 'bea' });

  function twoStuck() {
    const a = fakePane(screen, { stuck: true });
    const b = fakePane(screen, { stuck: true });
    const panes = { f1: a, f2: b } as Record<string, ReturnType<typeof fakePane>>;
    return {
      a,
      b,
      ports: {
        words: async () => screen.dialog,
        frame: async (id: string) => await panes[id]!.ports.frame(),
        key: async (id: string, key: FormKey) => await panes[id]!.ports.key(id, key),
      } as unknown as Pick<DialogClearPorts, 'frame' | 'key' | 'words'>,
    };
  }

  it('should keep the receipt of a ferret whose screen could not be read, so its unchanged dialog is never keyed again', async () => {
    const { a, ports } = twoStuck();
    const { clear, memory } = stand(ports);
    const both = [watched(screen), second()];
    await clear.clear([both[0]!], both);
    await clear.clear([both[1]!], both);
    const keysOfA = a.state.pressed.length;
    // A: its prompt read failed this tick (it is absent from what stands, and named unreadable); B is read and cleared.
    await clear.clear([both[1]!], [both[1]!], ['f1']);
    should(Object.keys(memory()).sort()).eql(['f1', 'f2']);
    // A's screen is back, unchanged: it is not keyed again.
    await clear.clear([both[0]!], both);
    should(a.state.pressed).have.length(keysOfA);
  });

  it('should forget every receipt of a ferret read, successfully, with no screen at all', async () => {
    const { ports } = twoStuck();
    const { clear, memory } = stand(ports);
    const both = [watched(screen), second()];
    await clear.clear([both[0]!], both);
    await clear.clear([both[1]!], both);
    await clear.clear([], []);
    should(memory()).eql({});
  });

  it('should key a new episode of the same dialog id again once the empty read ended the old receipt', async () => {
    const pane = fakePane(screen, { stuck: true });
    const { clear } = stand(pane.ports);
    await clear.clear([watched(screen)]);
    const first = pane.state.pressed.length;
    await clear.clear([watched(screen)]);
    should(pane.state.pressed).have.length(first);
    await clear.clear([], []);
    await clear.clear([watched(screen)]);
    should(pane.state.pressed.length).be.greaterThan(first);
  });

  it('should take a screen with the same id but other words for a NEW episode, and keep only a digest of the words', async () => {
    let words = screen.dialog;
    const pane = fakePane(screen, { stuck: true });
    const { clear, memory } = stand({ ...pane.ports, words: async () => words });
    await clear.clear([watched(screen)]);
    const first = pane.state.pressed.length;
    const receipt = memory().f1?.[0] ?? '';
    should(receipt).match(/^aaaaaaaaaaaaaaaa#[0-9a-f]+$/u);
    words = { ...screen.dialog, body: 'another body under the same id' };
    await clear.clear([watched(screen)]);
    should(pane.state.pressed.length).be.greaterThan(first);
    should(memory().f1?.[0]).not.equal(receipt);
  });

  it('should press no key when the disarm lands during the screen-state read of a ferret the owner drives', async () => {
    const listed = SCREENS.find(value => value.rule === 'claude-settings-error')!;
    const pane = fakePane(listed);
    let armed = true;
    let release: () => void = () => undefined;
    let reads = 0;
    const { clear } = stand(pane.ports, BUILT_IN, {
      armed: () => armed,
      // The first read decides the look; the second is the one right before the first key, and it is held.
      screenState: async () => {
        reads += 1;
        if (reads !== 2) return 'idle';
        return await new Promise<ScreenState>(resolve => {
          release = () => resolve('idle');
        });
      },
    });
    const pending = clear.clear([watched(listed, undefined, 'interactive')]);
    await new Promise(resolve => setTimeout(resolve, 0));
    armed = false;
    release();
    await pending;
    should(pane.state.pressed).eql([]);
  });

  it('should type a key in ONE place only, behind the armed check', () => {
    const source = readFileSync(new URL('../../daemon/lib/dialog-clear.ts', import.meta.url), 'utf8');
    should(source.match(/this\.ports\.key\(/gu)).have.length(1);
  });
});

describe('a key is never sent twice: unknown reads, write-ahead receipts, older receipts, the last look', () => {
  const screen = SCREENS.find(value => value.rule === 'codex-hooks-review')!;
  const second = (): WatchedDialog => ({ ...watched(screen), sessionId: 'f2', name: 'bea' });

  /** Two ferrets on the same review screen; their keys never take, so both screens stay up. */
  function twoStuck() {
    const a = fakePane(screen, { stuck: true });
    const b = fakePane(screen, { stuck: true });
    const panes = { f1: a, f2: b } as Record<string, ReturnType<typeof fakePane>>;
    return {
      a,
      b,
      ports: {
        words: async () => screen.dialog,
        frame: async (id: string) => await panes[id]!.ports.frame(),
        key: async (id: string, key: FormKey) => await panes[id]!.ports.key(id, key),
      } as unknown as Pick<DialogClearPorts, 'frame' | 'key' | 'words'>,
    };
  }

  it('should keep every receipt of a ferret whose words could not be read, and key nothing, then not key it again once it reads', async () => {
    const pane = fakePane(screen, { stuck: true });
    let unreadable = false;
    const { clear, memory } = stand({ ...pane.ports, words: async () => (unreadable ? UNREADABLE : screen.dialog) });
    await clear.clear([watched(screen)]);
    const keys = pane.state.pressed.length;
    const receipt = memory().f1;
    should(receipt).not.equal(undefined);
    // The second read failed: it is the notice's for now, no key, and the receipt is untouched.
    unreadable = true;
    const lost = await clear.clear([watched(screen)]);
    should(lost.toTell).eql([watched(screen)]);
    should(memory().f1).eql(receipt);
    should(pane.state.pressed).have.length(keys);
    // The next good read of the same, unchanged screen: still no second key.
    unreadable = false;
    await clear.clear([watched(screen)]);
    should(pane.state.pressed).have.length(keys);
  });

  it('should keep the receipt of a ferret whose words could not be read while another ferret is cleared', async () => {
    const { a, ports } = twoStuck();
    let unreadable = false;
    const { clear, memory } = stand({
      ...ports,
      words: async (id: string) => (unreadable && id === 'f1' ? UNREADABLE : screen.dialog),
    });
    const both = [watched(screen), second()];
    await clear.clear([both[0]!], both);
    await clear.clear([both[1]!], both);
    const keys = a.state.pressed.length;
    unreadable = true;
    await clear.clear([both[0]!, both[1]!], both);
    should(Object.keys(memory()).sort()).eql(['f1', 'f2']);
    unreadable = false;
    await clear.clear([both[0]!], both);
    should(a.state.pressed).have.length(keys);
  });

  it('should write the receipt BEFORE the first key, so a daemon that dies between a key and the end of the look finds it', async () => {
    const pane = fakePane(screen);
    let onDisk: Record<string, readonly string[]> = {};
    const seenAtKey: Record<string, readonly string[]>[] = [];
    const base = stand(
      {
        ...pane.ports,
        key: async (id, key) => {
          seenAtKey.push(onDisk);
          // The daemon exits right after the Enter: nothing after it runs.
          if (key === 'Enter') {
            await pane.ports.key(id, key);
            throw new Error('the daemon exited');
          }
          return await pane.ports.key(id, key);
        },
      },
      BUILT_IN,
      {
        memory: {
          read: async () => onDisk,
          write: async next => {
            onDisk = next;
          },
        },
      },
    );
    await base.clear.clear([watched(screen)]).catch(() => undefined);
    should(seenAtKey.length).be.greaterThan(0);
    for (const seen of seenAtKey) should(Object.keys(seen)).eql(['f1']);
    // A restart over what was on disk presses nothing again, though the screen (stuck for the test) still stands.
    const stuck = fakePane(screen, { stuck: true });
    const restarted = stand(stuck.ports, BUILT_IN, {
      memory: { read: async () => onDisk, write: async () => undefined },
    });
    await restarted.clear.clear([watched(screen)]);
    should(stuck.state.pressed).eql([]);
  });

  it('should send nothing when the receipt cannot be written, and say so', async () => {
    const pane = fakePane(screen);
    const { clear, events } = stand(pane.ports, BUILT_IN, {
      memory: {
        read: async () => ({}),
        write: async () => {
          throw new Error('the state file is read-only');
        },
      },
    });
    const result = await clear.clear([watched(screen)]).catch(() => undefined);
    should(pane.state.pressed).eql([]);
    should(result?.cleared ?? 0).equal(0);
    should(events.map(event => event.type)).containEql('fleet.warden_dialog_clear_receipt_unwritten');
  });

  it('should take back the receipt of a press that was called off before any key, so the screen is tried again', async () => {
    const pane = fakePane(screen);
    let handed = true;
    const { clear, memory } = stand(
      { ...pane.ports, key: async (id, key) => (handed ? false : await pane.ports.key(id, key)) },
      BUILT_IN,
      { armed: () => !handed },
    );
    await clear.clear([watched(screen)]);
    should(memory()).eql({});
    handed = false;
    await clear.clear([watched(screen)]);
    should(pane.state.pressed).eql(['Down', 'Down', 'Enter']);
  });

  it('should take a receipt that holds only the bare dialog id as the screen already keyed, and write it as the episode', async () => {
    const pane = fakePane(screen, { stuck: true });
    let disk: Record<string, readonly string[]> = { f1: [screen.dialog.id] };
    const { clear } = stand(pane.ports, BUILT_IN, {
      memory: {
        read: async () => disk,
        write: async next => {
          disk = next;
        },
      },
    });
    const result = await clear.clear([watched(screen)]);
    should(pane.state.pressed).eql([]);
    should(result.cleared).equal(0);
    should(disk.f1?.[0]).match(/^aaaaaaaaaaaaaaaa#[0-9a-f]+$/u);
  });

  it('should hand the guarded key a synchronous last look and press nothing when the disarm lands after the pane was bound', async () => {
    const fake = fakePane(screen);
    let armed = true;
    const { clear, memory } = stand(
      {
        ...fake.ports,
        frame: async () => ({ ...(await fake.ports.frame())!, launch: 'launch-1' }),
        // A runner as the real one: the final bounded confirm, THEN the pane metadata read (the disarm lands there), then the last look.
        key: async (id, key, stillOn, only) => {
          should(only?.last).be.a.Function();
          if (only !== undefined && !(await only.confirm())) return false;
          const live = await fake.ports.frame();
          if (live === undefined || !stillOn(live)) return false;
          if (key === 'Enter') armed = false;
          if (only?.last?.() === false) return false;
          return await fake.ports.key(id, key);
        },
      },
      BUILT_IN,
      { armed: () => armed, screenState: async () => 'idle' },
    );
    const result = await clear.clear([watched(screen)]);
    should(fake.state.pressed).eql(['Down', 'Down']);
    should(result).eql({ toTell: [], cleared: 0 });
    should(memory()).eql({});
  });

  it('should check armed again on the very frame an older host types the key for, right after that frame is read', async () => {
    const fake = fakePane(screen);
    let armed = true;
    const { clear } = stand(
      {
        ...fake.ports,
        // No launch is bound: the port reads the pane at the write; the disarm lands during that read.
        key: async (id, key, stillOn) => {
          const live = await fake.ports.frame();
          if (key === 'Enter') armed = false;
          return live !== undefined && stillOn(live) && (await fake.ports.key(id, key));
        },
      },
      BUILT_IN,
      { armed: () => armed },
    );
    await clear.clear([watched(screen)]);
    should(fake.state.pressed).eql(['Down', 'Down']);
  });

  it('should write a receipt in ONE place before the keys and the rest of the memory after them', () => {
    const source = readFileSync(new URL('../../daemon/lib/dialog-clear.ts', import.meta.url), 'utf8');
    // One write-ahead (before the first key) and one final write; nothing else touches the memory.
    should(source.match(/this\.ports\.memory\.write\(/gu)).have.length(2);
    should(source.match(/await commit\(\)/gu)).have.length(1);
  });
});

describe('a screen the shared clearer keyed before the upgrade is never keyed again by another feature’s clearer', () => {
  const screen = SCREENS.find(value => value.rule === 'codex-hooks-review')!;

  /** The first clearer's receipt for the screen (what `080-prompts` left under `warden:dialog-clear`). */
  async function oldReceipt(): Promise<Record<string, readonly string[]>> {
    const first = stand(fakePane(screen).ports);
    await first.clear.clear([watched(screen)]);
    return first.memory();
  }

  it('should press nothing for a screen the older clearer keyed (episode receipt), and keep its own record of it', async () => {
    const before = await oldReceipt();
    should(before.f1).not.equal(undefined);
    const pane = fakePane(screen, { stuck: true });
    const { clear, memory } = stand(pane.ports, BUILT_IN, { inherited: { read: async () => before } });
    await clear.clear([watched(screen)]);
    should(pane.state.pressed).eql([]);
    should(memory().f1?.[0]).equal(before.f1?.[0]);
  });

  it('should press nothing for a screen the older clearer keyed under the BARE dialog id', async () => {
    const pane = fakePane(screen, { stuck: true });
    const { clear } = stand(pane.ports, BUILT_IN, { inherited: { read: async () => ({ f1: [screen.dialog.id] }) } });
    await clear.clear([watched(screen)]);
    should(pane.state.pressed).eql([]);
  });

  it('should press nothing, and tell the owner, when the older receipts cannot be read (unsure: never a second key)', async () => {
    const pane = fakePane(screen, { stuck: true });
    const { clear } = stand(pane.ports, BUILT_IN, {
      inherited: {
        read: async () => {
          throw new Error('the older memory is unreadable');
        },
      },
    });
    const result = await clear.clear([watched(screen)]);
    should(pane.state.pressed).eql([]);
    should(result.toTell).eql([watched(screen)]);
  });

  it('should still key a screen the older clearer holds no receipt for (another ferret’s, or another screen’s)', async () => {
    const pane = fakePane(screen);
    const { clear } = stand(pane.ports, BUILT_IN, {
      inherited: { read: async () => ({ f2: [screen.dialog.id], f1: ['someothersreen#1'] }) },
    });
    await clear.clear([watched(screen)]);
    should(pane.state.pressed).eql(['Down', 'Down', 'Enter']);
  });
});

describe('the dialog watch hands the clearer the ferrets whose screen it could not read', () => {
  const screen = SCREENS.find(value => value.rule === 'codex-update')!;

  it('should keep a receipt through a look on which that ferret’s prompt read failed, and not key the same screen again after', async () => {
    const pane = fakePane(screen, { stuck: true });
    const { clear, memory } = stand(pane.ports);
    let unreadable: readonly string[] = [];
    let shown: readonly WatchedDialog[] = [watched(screen)];
    let remembered: Record<string, readonly string[]> = {};
    const watch = new WardenDialogWatch({
      dialogs: async () => ({ dialogs: shown, unreadable }),
      memory: {
        read: async () => remembered,
        write: async next => {
          remembered = next;
        },
      },
      notices: { raise: async () => 'created', clear: async () => undefined },
      clear,
      record: () => undefined,
    });
    await watch.look(true);
    const keys = pane.state.pressed.length;
    const receipt = memory().f1;
    should(receipt).not.equal(undefined);
    // The next look could not read f1's prompt at all (`{ unreadable: true }`): it stands in neither list.
    shown = [];
    unreadable = ['f1'];
    await watch.look(true);
    should(memory().f1).eql(receipt);
    // The good read after it shows the very same, unchanged screen: no second key.
    shown = [watched(screen)];
    unreadable = [];
    await watch.look(true);
    should(pane.state.pressed).have.length(keys);
  });
});

describe('Activity: one row per dismissal, none when nothing was sent', () => {
  const screen = SCREENS[1] as Screen;
  const noRow = async (
    pane: Pick<DialogClearPorts, 'frame' | 'key' | 'words'>,
    extra: Partial<DialogClearPorts> = {},
    rules = BUILT_IN,
  ) => {
    const { clear, acts } = stand(pane, rules, extra);
    await clear.clear([watched(screen)]);
    await clear.clear([watched(screen)]);
    return acts;
  };

  it('should leave no row when a key is refused', async () => {
    should(await noRow(fakePane(screen, { refuse: true }).ports)).eql([]);
  });

  it('should leave no row when the pane no longer shows the screen', async () => {
    const fake = fakePane(screen);
    fake.state.gone = true;
    should(await noRow(fake.ports)).eql([]);
  });

  it('should leave no row when the cursor never reached the chosen row', async () => {
    const { ports } = fakePane(screen);
    should(await noRow({ ...ports, frame: async () => ({ visible: frameOf(screen, 1), blocking: 'dialog' }) })).eql([]);
  });

  it('should leave no row when no rule names the screen or the plan has no row', async () => {
    const { ports } = fakePane(screen);
    should(await noRow(ports, {}, [])).eql([]);
    should(
      await noRow({
        ...ports,
        frame: async () => ({ visible: '\n  New MCP server found: docs\n', blocking: 'dialog' }),
      }),
    ).eql([]);
  });

  it('should leave no row when a person takes the screen before the key (a driven ferret)', async () => {
    const { ports, state } = fakePane(screen);
    const { clear, acts } = stand(ports, BUILT_IN, { screenState: async () => 'typing' });
    await clear.clear([watched(screen, undefined, 'interactive')]);
    should(state.pressed).eql([]);
    should(acts).eql([]);
  });

  it('should write ONE row for a dismissal whose screen stays up, however many looks follow', async () => {
    const { ports } = fakePane(screen, { stuck: true });
    const { clear, acts } = stand(ports);
    await clear.clear([watched(screen)]);
    await clear.clear([watched(screen)]);
    await clear.clear([watched(screen)]);
    should(acts.map(act => act.action)).eql(['dismiss_dialog']);
  });
});
