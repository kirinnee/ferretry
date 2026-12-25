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
  marksChange,
  recommendedRows,
  unfinishedLine,
} from '../../../app/features/warden/warden-marks-model.ts';
import { type LoginMark, loginMarksFrom } from '../../../app/lib/login-marks.ts';
import type { WardenConfig, WardenConfigPatch, WardenConfigView } from '../../../app/wire.ts';
import type { WardenAutoMoveLogins } from '../../../contract/one-press.ts';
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
    expect(markNames(LOGINS, ['alpha', 'ghost'])).toBe('“Work”, “ghost”');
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
      'The last save did not finish. In effect: warden.yaml. Not saved: logins/alpha.yaml.',
    );
    expect(unfinishedLine({ ...report, unfinished: false })).toBeUndefined();
    expect(unfinishedLine(undefined)).toBeUndefined();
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
    for (const state of ['missing', 'not_named', 'unknown', 'off'] as const) {
      expect(recommendedRows(wardenConfig(), { state }).some(row => row.id === 'layers.jev')).toBe(false);
      expect(jevNeedsKeyLine({ state })).toBe('Jev stays off: it needs a key from you.');
    }
    expect(jevNeedsKeyLine({ state: 'set' })).toBeUndefined();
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
    readonly jevState?: 'set' | 'missing';
  }) {
    const base = props.view ?? view();
    const [draft, setDraft] = useState(base.config);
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
      onSave: (patch, marks) => props.saves.push({ patch, marks }),
    };
    return <WardenConfigCard {...shared} />;
  }

  it('draws one switch per login by name, as the machine has them, and a Save with nothing changed stays off', () => {
    const renderer = render(<Harness saves={[]} />);
    expect(text(renderer)).toContain('May move by itself');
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
    expect(text(renderer)).toContain(
      'Saving also lets “Work” move ferrets by itself. This asks for your passkey once.',
    );
    run(() => button(renderer, 'Save Warden settings').props.onClick());
    expect(saves).toEqual([{ patch: {}, marks: { allow: ['alpha'], stop: [] } }]);
    run(() => renderer.unmount());
  });

  it('a switch taken away says so and sends it as stop; switching it back leaves nothing to save', () => {
    const saves: { patch: WardenConfigPatch; marks: WardenAutoMoveLogins | undefined }[] = [];
    const renderer = render(<Harness saves={saves} />);

    toggle(renderer, 'Home', false);
    expect(text(renderer)).toContain('Saving also stops “Home” moving ferrets by itself.');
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
      'The last save did not finish. In effect: warden.yaml. May be in effect: logins/alpha.yaml.',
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
    expect(text(renderer)).toContain('Was: off. Now: on.');
    expect(text(renderer)).toContain('Jev stays off: it needs a key from you.');
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(false);

    run(() => button(renderer, 'Save Warden settings').props.onClick());
    expect(saves).toEqual([{ patch: { layers: { llm: true } }, marks: undefined }]);

    run(() => button(renderer, 'Put back').props.onClick());
    expect(button(renderer, 'Save Warden settings').props.disabled).toBe(true);
    expect(text(renderer)).toContain('Fill in the recommended values');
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
    expect(text(renderer)).toContain('May move by itself');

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

    expect(text(renderer)).not.toContain('May move by itself');
    expect(text(renderer)).toContain('Warden on');
    run(() => renderer.unmount());
  });
});
