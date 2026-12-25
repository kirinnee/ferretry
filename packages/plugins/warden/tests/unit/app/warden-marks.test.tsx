/**
 * The one-press page: the switches "May move by itself" (one per login, by name), the one Save that sends the settings and the
 * marks together, the line for a save that did not finish, and the button "Fill in the recommended values".
 */
import { describe, expect, it } from 'bun:test';
import { type ComponentProps, useState } from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import { render, run, runAsync } from '@ferretry/app/testing';
import {
  type WardenConfigDeps,
  WardenConfigCard,
  WardenConfigSurface,
} from '../../../app/features/warden/warden-config-card.tsx';
import { daemonConnection } from '../../../app/lib/machine.ts';
import { fakeWardenClient } from '../../support/app/clients.ts';
import {
  jevNeedsKeyLine,
  markNames,
  marksHint,
  marksChange,
  recommendedRows,
  saveLoosens,
  savePlan,
  unfinishedLine,
} from '../../../app/features/warden/warden-marks-model.ts';
import { type LoginMark, loginMarksFrom } from '../../../app/lib/login-marks.ts';
import type { WardenConfig, WardenConfigPatch, WardenConfigView } from '../../../app/wire.ts';
import type { WardenAutoMoveLogins } from '../../../contract/one-press.ts';
import { wardenLoosens } from '../../../contract/wire.ts';
import { wardenConfig } from '../../support/app/warden.ts';

const LOGINS: readonly LoginMark[] = [
  { id: 'alpha', label: 'Work', on: false },
  { id: 'beta', label: 'Home', on: true },
];
const view = (config: WardenConfig = wardenConfig(), extra: Partial<WardenConfigView> = {}): WardenConfigView => ({
  config,
  accounts: config.accounts,
  warnings: [],
  ...extra,
});
const text = (renderer: ReactTestRenderer): string => JSON.stringify(renderer.toJSON());
const button = (renderer: ReactTestRenderer, label: string) => {
  const found = renderer.root.findAll(node => node.type === 'button' && node.children.join('') === label)[0];
  if (found === undefined) throw new Error(`no ${label} button`);
  return found;
};
const toggle = (renderer: ReactTestRenderer, name: string, checked: boolean): void =>
  run(() =>
    renderer.root.findByProps({ 'aria-label': `${name} may move ferrets by itself` }).props.onChange({
      target: { checked },
    }),
  );

describe('which marks a Save changes', () => {
  it('names the logins switched on and the logins switched off, and nothing when nothing moved', () => {
    expect(marksChange(LOGINS, new Set(['beta']))).toBeUndefined();
    expect(marksChange(LOGINS, new Set(['alpha', 'beta']))).toEqual({ allow: ['alpha'], stop: [] });
    expect(marksChange(LOGINS, new Set())).toEqual({ allow: [], stop: ['beta'] });
    expect(marksChange(LOGINS, new Set(['alpha']))).toEqual({ allow: ['alpha'], stop: ['beta'] });
    expect(markNames(LOGINS, ['alpha', 'ghost'])).toBe('“Work” (alpha), “ghost”');
  });

  it('reads the login list by shape: id, label else email else id, and whether the mark is on', () => {
    expect(
      loginMarksFrom({
        logins: [
          { id: 'a', label: 'Work', allowAutoMove: true },
          { id: 'b', email: 'me@example.test' },
          { id: 'c' },
          { label: 'no id' },
          null,
        ],
      }),
    ).toEqual([
      { id: 'a', label: 'Work', on: true },
      { id: 'b', label: 'me@example.test', on: false },
      { id: 'c', label: 'c', on: false },
    ]);
    expect(loginMarksFrom('nonsense')).toEqual([]);
  });
});

describe('the line for a save that did not finish', () => {
  it('says which files are in effect and which are not, and only when the daemon says unfinished', () => {
    const report = {
      startedAt: 'now',
      unfinished: true,
      files: [
        { file: 'warden.yaml', kind: 'settings' as const, status: 'done' as const },
        { file: 'logins/alpha.yaml', kind: 'mark' as const, id: 'alpha', allowed: true, status: 'failed' as const },
      ],
    };
    expect(unfinishedLine(report)).toBe(
      'The last save did not finish. In effect: the Warden settings. Not saved: alpha’s mark.',
    );
    expect(unfinishedLine({ ...report, unfinished: false })).toBeUndefined();
    expect(unfinishedLine(undefined)).toBeUndefined();
  });
});

describe('the list at the button: one line per changed leaf, so the count is true', () => {
  const base = wardenConfig({ layers: { jev: false, llm: true } });
  const withLayers = (layers: { jev: boolean; llm: boolean }): WardenConfig => ({ ...base, layers });

  it('Jev switched on and the AI investigation switched off: both are there', () => {
    const lines = savePlan(base, withLayers({ jev: true, llm: false }), LOGINS, undefined);
    expect(lines).toHaveLength(2);
    expect(lines.some(line => line.startsWith('Jev (TypeSafe AI) gets the end'))).toBe(true);
    expect(lines).toContain('The AI investigation is switched off.');
  });

  it('Jev on and its amount changed: the sentence names the NEW amount, the old one stands only after "was"', () => {
    const jevOn = wardenConfig({ layers: { jev: true, llm: true } });
    const was = jevOn.caps.jevUsdPerDay;
    for (const next of [0.25, 3]) {
      const draft: WardenConfig = { ...jevOn, caps: { ...jevOn.caps, jevUsdPerDay: next } };
      const lines = savePlan(jevOn, draft, LOGINS, undefined).join(' | ');
      expect(lines).toContain(
        next < was ? `Jev stops at $0.25 a day (was $${was.toFixed(2)}).` : 'Jev may spend $3.00 a day',
      );
      expect(lines).not.toContain(`up to $${was.toFixed(2)} a day`);
    }
    const off: WardenConfig = { ...jevOn, layers: { jev: false, llm: true } };
    const turnedOnAt3: WardenConfig = { ...off, caps: { ...off.caps, jevUsdPerDay: 3 } };
    const onAt3: WardenConfig = { ...turnedOnAt3, layers: { jev: true, llm: true } };
    const sentence = savePlan(off, onAt3, LOGINS, undefined).find(line => line.startsWith('Jev (TypeSafe AI)')) ?? '';
    expect(sentence).toContain('may spend up to $3.00 a day');
    expect(sentence).not.toContain(`$${was.toFixed(2)}`);
  });

  it('Jev on AND its amount changed in one save, the same for the AI investigation: no line names the old amount as the new one', () => {
    const start = wardenConfig({ layers: { jev: false, llm: false } });
    const draft: WardenConfig = {
      ...start,
      layers: { jev: true, llm: true },
      caps: { ...start.caps, jevUsdPerDay: 10, investigationUsdPerDay: 7 },
    };
    const lines = savePlan(start, draft, LOGINS, undefined);
    const joined = lines.join(' | ');
    expect(joined).toContain('may spend up to $10.00 a day');
    expect(joined).toContain('no new one starts after $7.00 in a day');
    expect(joined).not.toContain(`up to $${start.caps.jevUsdPerDay.toFixed(2)} a day`);
    expect(joined).not.toContain(`after $${start.caps.investigationUsdPerDay.toFixed(2)} in a day`);
    // Every sentence the daemon will hold for the owner stands in the list.
    for (const sentence of wardenLoosens(start as never, draft as never)) expect(lines).toContain(sentence);
  });

  it('with the token price at 0 the Jev sentence says it has no daily limit, and the list still carries it', () => {
    const start = wardenConfig({ layers: { jev: false, llm: true } });
    const draft: WardenConfig = {
      ...start,
      layers: { jev: true, llm: true },
      guard: { ...start.guard, usdPerMillionInputTokens: 0 },
    };
    const lines = savePlan(start, draft, LOGINS, undefined);
    expect(lines.some(line => line.startsWith('Jev (TypeSafe AI)') && line.endsWith('has no daily limit'))).toBe(true);
    for (const sentence of wardenLoosens(start as never, draft as never)) expect(lines).toContain(sentence);
  });

  it('a removed investigation login reads as a sentence, not as raw JSON', () => {
    const base = wardenConfig();
    const two: WardenConfig = { ...base, accounts: [{ agent: 'work-login' }, { agent: 'home-login' }] };
    const one: WardenConfig = { ...two, accounts: [{ agent: 'home-login' }] };
    expect(savePlan(two, one, LOGINS, undefined)).toEqual(['Investigations no longer run on: work-login.']);
  });

  it('only tightening still gives a list: investigation off, Jev’s amount lowered', () => {
    const jevOn = wardenConfig({ layers: { jev: true, llm: true } });
    const lowered: WardenConfig = {
      ...jevOn,
      layers: { jev: true, llm: false },
      caps: { ...jevOn.caps, jevUsdPerDay: 0.25 },
    };
    const lines = savePlan(jevOn, lowered, LOGINS, undefined);
    expect(lines).toEqual([
      'The AI investigation is switched off.',
      `Jev stops at $0.25 a day (was $${jevOn.caps.jevUsdPerDay.toFixed(2)}).`,
    ]);
    expect(saveLoosens(jevOn, lowered, undefined)).toBe(false);
  });

  it('only an amount raised: its own sentence and nothing like "Other settings"', () => {
    const raised: WardenConfig = {
      ...base,
      caps: { ...base.caps, investigationUsdPerDay: base.caps.investigationUsdPerDay + 1 },
    };
    const lines = savePlan(base, raised, LOGINS, undefined);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('No new investigation starts after');
    expect(lines.join(' ')).not.toContain('Other settings');
    expect(saveLoosens(base, raised, undefined)).toBe(true);
  });

  it('a form that changes every field once gives as many lines as changes', () => {
    const flip = (value: unknown): unknown =>
      typeof value === 'boolean'
        ? !value
        : typeof value === 'number'
          ? value + 1
          : typeof value === 'string'
            ? `${value}x`
            : Array.isArray(value)
              ? value
              : value !== null && typeof value === 'object'
                ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, flip(inner)]))
                : value;
    const everything = flip(base) as WardenConfig;
    const leaves = (value: unknown, prefix = ''): string[] =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.entries(value).flatMap(([key, inner]) => leaves(inner, prefix === '' ? key : `${prefix}.${key}`))
        : [prefix];
    const changed = leaves(base).filter(path => {
      const at = (config: unknown) =>
        path.split('.').reduce((node, key) => (node as Record<string, unknown>)[key], config);
      return JSON.stringify(at(base)) !== JSON.stringify(at(everything));
    });
    const lines = savePlan(base, everything, LOGINS, undefined);
    expect(changed.length).toBeGreaterThan(20);
    expect(lines.length).toBe(changed.length);
    expect(lines.join(' ')).not.toContain('Other settings');
  });
});

describe('what the switches say about themselves', () => {
  it('says so when only one login is on, and when moving between logins is off altogether', () => {
    expect(marksHint(new Set(['beta']), LOGINS, true)).toBe(
      'Only one login is on, so nothing moves by itself yet. Switch on a second one.',
    );
    expect(marksHint(new Set(['alpha', 'beta']), LOGINS, true)).toBeUndefined();
    expect(marksHint(new Set(['alpha', 'beta']), LOGINS, false)).toBe(
      'These switches do nothing while “Move the ferret to another login” is off.',
    );
  });
});

describe('the closed list of recommended values', () => {
  it('turns the AI investigation on and the effort low; a row that already has the value is not a row', () => {
    const rows = recommendedRows(wardenConfig(), { state: 'missing' });
    expect(rows.map(row => [row.id, row.was, row.becomes])).toEqual([['layers.llm', 'off', 'on']]);
    const medium = recommendedRows(
      wardenConfig({ investigation: { effort: 'high' } as WardenConfig['investigation'] }),
      { state: 'missing' },
    );
    expect(medium.map(row => row.id)).toEqual(['layers.llm', 'investigation.effort']);
    expect(recommendedRows(wardenConfig({ layers: { jev: false, llm: true } }), { state: 'missing' })).toEqual([]);
  });

  it('offers Jev ONLY when its key is stored, else one line says it needs a key from the owner', () => {
    expect(recommendedRows(wardenConfig(), { state: 'set' }).map(row => row.id)).toEqual(['layers.llm', 'layers.jev']);
    for (const state of ['missing', 'not_named', 'unknown', 'off'] as const)
      expect(recommendedRows(wardenConfig(), { state }).some(row => row.id === 'layers.jev')).toBe(false);
    expect(jevNeedsKeyLine({ state: 'missing' })).toBe('Jev is not filled in: it needs a key from you.');
    expect(jevNeedsKeyLine({ state: 'not_named' })).toContain('a key is stored, but the Warden does not use it yet');
    expect(jevNeedsKeyLine({ state: 'unknown' })).toContain('its key could not be checked just now');
    // Nothing is missing when Voice is off, when the key is stored, or when Jev is already on.
    expect(jevNeedsKeyLine({ state: 'off' })).toBeUndefined();
    expect(jevNeedsKeyLine({ state: 'set' })).toBeUndefined();
    expect(jevNeedsKeyLine({ state: 'missing' }, true)).toBeUndefined();
  });

  it('never touches the daily amounts, who may act alone, the move targets or a login’s mark', () => {
    const start = wardenConfig();
    const filled = recommendedRows(start, { state: 'set' }).reduce((next, row) => row.apply(next), start);
    expect(filled.caps).toEqual(start.caps);
    expect(filled.mayActAlone).toEqual(start.mayActAlone);
    expect(filled.autoMove).toEqual(start.autoMove);
    expect(filled.guard).toEqual(start.guard);
    expect(filled.layers).toEqual({ jev: true, llm: true });
  });
});

describe('the card with switches and the button', () => {
  function Harness(props: {
    readonly saves: { patch: WardenConfigPatch; marks: WardenAutoMoveLogins | undefined }[];
    readonly view?: WardenConfigView;
    readonly jevState?: 'set' | 'missing' | 'not_named';
    readonly expose?: (set: (next: (config: WardenConfig) => WardenConfig) => void) => void;
    readonly noFillIn?: boolean;
  }) {
    const [base, setBase] = useState(props.view ?? view());
    const [draft, setDraft] = useState(base.config);
    props.expose?.(setDraft);
    const [markOn, setMarkOn] = useState<ReadonlySet<string>>(
      new Set(LOGINS.filter(login => login.on).map(login => login.id)),
    );
    const shared: ComponentProps<typeof WardenConfigCard> = {
      view: base,
      draft,
      onChange: setDraft,
      jevKey: { state: props.jevState ?? 'missing' },
      marks: LOGINS,
      markOn,
      onMarkChange: (id, next) =>
        setMarkOn(current => {
          const copy = new Set(current);
          if (next) copy.add(id);
          else copy.delete(id);
          return copy;
        }),
      onSave: (patch, marks) => {
        props.saves.push({ patch, marks });
        // The machine now has what was saved: the answer replaces the view.
        setBase(view(draft));
      },
    };
    return <WardenConfigCard {...shared} fillIn={props.noFillIn !== true} />;
  }

  it('offers no "Fill in the recommended values" by default: its list is the paid looks, which wait for the one stop', () => {
    const renderer = render(<Harness saves={[]} noFillIn />);
    expect(text(renderer)).not.toContain('Fill in the recommended values');
    expect(text(renderer)).not.toContain('Recommended values');
    // the login switches are still there
    expect(text(renderer)).toContain('Logins ferrets may move between by themselves');
    run(() => renderer.unmount());
  });

  it('draws one switch per login by name, as the machine has them, and a Save with nothing changed stays off', () => {
    const renderer = render(<Harness saves={[]} />);
    expect(text(renderer)).toContain('Logins ferrets may move between by themselves');
    expect(text(renderer)).toContain('Work');
    expect(text(renderer)).toContain('Home');
    expect(renderer.root.findByProps({ 'aria-label': 'Work may move ferrets by itself' }).props.checked).toBe(false);
    expect(renderer.root.findByProps({ 'aria-label': 'Home may move ferrets by itself' }).props.checked).toBe(true);
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    run(() => renderer.unmount());
  });

  it('a switch alone makes the page dirty and ONE Save sends the marks with the settings, naming the login and the one passkey', () => {
    const saves: { patch: WardenConfigPatch; marks: WardenAutoMoveLogins | undefined }[] = [];
    const renderer = render(<Harness saves={saves} />);

    toggle(renderer, 'Work', true);

    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(false);
    expect(text(renderer)).toContain('Save changes 1 thing:');
    expect(text(renderer)).toContain('Ferrets may move by themselves between logins: “Work” (alpha) switched on.');
    expect(text(renderer)).toContain('You confirm once with your passkey.');
    run(() => button(renderer, 'Save Warden settings').props.onClick());
    expect(saves).toEqual([{ patch: {}, marks: { allow: ['alpha'], stop: [] } }]);
    run(() => renderer.unmount());
  });

  it('a switch taken away says so and sends it as stop; switching it back leaves nothing to save', () => {
    const saves: { patch: WardenConfigPatch; marks: WardenAutoMoveLogins | undefined }[] = [];
    const renderer = render(<Harness saves={saves} />);

    toggle(renderer, 'Home', false);
    expect(text(renderer)).toContain('Ferrets no longer move by themselves for: “Home” (beta).');
    run(() => button(renderer, 'Save Warden settings').props.onClick());
    expect(saves).toEqual([{ patch: {}, marks: { allow: [], stop: ['beta'] } }]);

    toggle(renderer, 'Home', true);
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    run(() => renderer.unmount());
  });

  it('shows the daemon’s account of a save that did not finish, above the form', () => {
    const renderer = render(
      <Harness
        saves={[]}
        view={view(wardenConfig(), {
          onePress: {
            startedAt: 'now',
            unfinished: true,
            files: [
              { file: 'warden.yaml', kind: 'settings', status: 'done' },
              { file: 'logins/alpha.yaml', kind: 'mark', id: 'alpha', allowed: true, status: 'running' },
            ],
          },
        })}
      />,
    );
    expect(text(renderer)).toContain(
      'The last save did not finish. In effect: the Warden settings. May be in effect: Work’s mark.',
    );
    run(() => renderer.unmount());
  });

  it('"Fill in the recommended values" changes only the draft: Was and Now side by side, nothing saved until Save, Put back undoes it', () => {
    const saves: { patch: WardenConfigPatch; marks: WardenAutoMoveLogins | undefined }[] = [];
    const renderer = render(<Harness saves={saves} />);
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);

    run(() => button(renderer, 'Fill in the recommended values').props.onClick());

    expect(saves).toEqual([]);
    expect(text(renderer)).toContain('Filled in, not saved yet.');
    expect(text(renderer)).toContain('Off now, on after Save.');
    expect(text(renderer)).toContain('Jev is not filled in: it needs a key from you.');
    // The money sentence says the number, and that only no NEW one starts after it; the amount is not "below".
    expect(text(renderer)).toContain('no new one starts after $2.00 in a day');
    expect(text(renderer)).not.toContain('below');
    // It says that the AI acts by itself, with the values as they come.
    expect(text(renderer)).toContain(
      'nudge, resume or restart a ferret, or ask you to move it to another login, as set under',
    );
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(false);

    run(() => button(renderer, 'Save Warden settings').props.onClick());
    expect(saves).toEqual([{ patch: { layers: { llm: true } }, marks: undefined }]);

    // The save landed: the box that said "not saved yet" is gone, and so is its Put back.
    expect(text(renderer)).not.toContain('Filled in, not saved yet.');
    expect(text(renderer)).not.toContain('Put back');
    run(() => renderer.unmount());
  });

  it('Discard takes the "not saved yet" box away too', () => {
    const renderer = render(<Harness saves={[]} />);
    run(() => button(renderer, 'Fill in the recommended values').props.onClick());
    expect(text(renderer)).toContain('Filled in, not saved yet.');

    run(() => button(renderer, 'Discard changes').props.onClick());

    expect(text(renderer)).not.toContain('Filled in, not saved yet.');
    run(() => renderer.unmount());
  });

  it('"Put back" puts back only the rows the button filled in: what was typed since stays', () => {
    let setDraft: ((next: (config: WardenConfig) => WardenConfig) => void) | undefined;
    const high = view(wardenConfig({ investigation: { effort: 'high' } as WardenConfig['investigation'] }));
    const renderer = render(<Harness saves={[]} view={high} expose={set => (setDraft = set)} />);
    run(() => button(renderer, 'Fill in the recommended values').props.onClick());
    run(() => setDraft?.(config => ({ ...config, autoMove: { ...config.autoMove, maxMovesPerHour: 5 } })));

    run(() => button(renderer, 'Put back').props.onClick());

    const changed = JSON.stringify(renderer.toJSON());
    expect(changed).toContain('Fill in the recommended values');
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(false);
    run(() => renderer.unmount());
  });

  it('stands what Save changes at the button, one line per change, and says the passkey is asked once', () => {
    const high = view(wardenConfig({ investigation: { effort: 'high' } as WardenConfig['investigation'] }));
    const renderer = render(<Harness saves={[]} view={high} />);
    run(() => button(renderer, 'Fill in the recommended values').props.onClick());
    toggle(renderer, 'Work', true);

    const foot = JSON.stringify(
      renderer.root
        .findByProps({ 'data-warden-save-plan': '' })
        .children.map(child => (typeof child === 'string' ? child : '')),
    );
    const planText = text(renderer);
    expect(planText).toContain('Save changes 3 things:');
    expect(planText).toContain(
      'An AI on your own login may investigate ferrets that look stuck; no new one starts after $2.00 in a day',
    );
    expect(planText).toContain('The investigation thinks less: low instead of high.');
    expect(planText).toContain('Ferrets may move by themselves between logins: “Work” (alpha) switched on.');
    expect(planText).toContain('You confirm once with your passkey.');
    expect(foot).toBeDefined();
    run(() => renderer.unmount());
  });

  it('names what is missing for Jev: a stored key the Warden does not use yet says to press Use stored key', () => {
    const renderer = render(<Harness saves={[]} jevState="not_named" />);
    expect(text(renderer)).toContain('a key is stored, but the Warden does not use it yet');
    run(() => renderer.unmount());
  });

  it('the button does not move a switch: the marks stay the person’s', () => {
    const saves: { patch: WardenConfigPatch; marks: WardenAutoMoveLogins | undefined }[] = [];
    const renderer = render(<Harness saves={saves} jevState="set" />);

    run(() => button(renderer, 'Fill in the recommended values').props.onClick());
    run(() => button(renderer, 'Save Warden settings').props.onClick());

    expect(saves[0]?.marks).toBeUndefined();
    expect(renderer.root.findByProps({ 'aria-label': 'Work may move ferrets by itself' }).props.checked).toBe(false);
    run(() => renderer.unmount());
  });
});

describe('the surface: the switches are read from the machine, saved with the settings, and read again', () => {
  const settle = async (): Promise<void> => {
    await runAsync(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
  };
  const deps = (marks: WardenConfigDeps['marks']): WardenConfigDeps => ({
    speedups: async () => ({ vault: 'ok', providers: [] }),
    catalog: async () => ({ accounts: [] }),
    pending: async () => false,
    useConfigChange: () => undefined,
    ...(marks === undefined ? {} : { marks }),
  });

  it('reads the logins, saves the marks beside the settings in ONE call, then reads the machine again: a mark that was held stays off', async () => {
    let reads = 0;
    const calls: { patch: WardenConfigPatch; options: unknown }[] = [];
    const client = fakeWardenClient({
      config: async () => view(),
      updateConfig: async (patch, options) => {
        calls.push({ patch, options });
        return view(wardenConfig(), { held: ['“Work” may move ferrets by itself'], onePress: undefined });
      },
    });
    const renderer = render(
      <WardenConfigSurface
        connection={daemonConnection({ daemonId: 'a' })}
        createClient={async () => client}
        deps={deps(async () => {
          reads += 1;
          // The machine keeps the mark OFF after the save: the daemon held it for the owner.
          return LOGINS;
        })}
      />,
    );
    await settle();
    expect(reads).toBe(1);
    expect(text(renderer)).toContain('Logins ferrets may move between by themselves');

    toggle(renderer, 'Work', true);
    run(() => button(renderer, 'Save Warden settings').props.onClick());
    await settle();

    expect(calls).toEqual([{ patch: {}, options: { autoMoveLogins: { allow: ['alpha'], stop: [] } } }]);
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(renderer.root.findByProps({ 'aria-label': 'Work may move ferrets by itself' }).props.checked).toBe(false);
    expect(text(renderer)).toContain('Held for your approval: “Work” may move ferrets by itself');
    run(() => renderer.unmount());
  });

  it('a login list that cannot be read hides the switches and never blocks the settings', async () => {
    const client = fakeWardenClient({ config: async () => view() });
    const renderer = render(
      <WardenConfigSurface
        connection={daemonConnection({ daemonId: 'a' })}
        createClient={async () => client}
        deps={deps(async () => Promise.reject(new Error('no logins')))}
      />,
    );
    await settle();

    expect(text(renderer)).not.toContain('Logins ferrets may move between by themselves');
    expect(text(renderer)).toContain('Warden on');
    run(() => renderer.unmount());
  });
});
