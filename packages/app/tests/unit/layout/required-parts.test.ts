import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import type { Manifest } from '@ferretry/kernel/manifest';
import { planFrame, viewsOf, type PanelRef } from '../../../src/layout/engine.ts';
import { chooseLayout, layoutCandidates, LayoutSchema, resolveLayout } from '../../../src/layout/layout.ts';
import {
  GUARDED_SLOTS,
  isRequiredPanel,
  leftOutSays,
  MAY_BE_HIDDEN,
  REQUIRED_PARTS,
  REQUIRED_WHOLE_SLOTS,
} from '../../../src/layout/required-parts.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';

/**
 * NO LAYOUT FILE CAN HIDE WHAT MUST BE SEEN (`layout/required-parts.ts`): a permission prompt, a question, a line in "Needs you",
 * a "something is wrong" line, the way to Settings. The views here are the workspace's REAL manifests, so a plugin that gains a
 * panel in one of these slots fails the first test until its author chooses: required, or named as one a file may hide.
 */

const workspace = resolve(import.meta.dir, '../../../../..');

async function realSurfaces(): Promise<readonly SurfaceEntry[]> {
  const found: SurfaceEntry[] = [];
  for (const root of ['packages/core', 'packages/plugins']) {
    for await (const file of new Bun.Glob('*/manifest.ts').scan({ cwd: resolve(workspace, root) })) {
      // scope-deps: manifests
      const manifest = (await import(resolve(workspace, root, file))).default as Manifest;
      found.push({ id: manifest.id, title: manifest.id, core: false, contract: 'h', consumes: [], manifest });
    }
  }
  return found;
}

const surfaces = await realSurfaces();
const views = viewsOf(surfaces);
const declared = (slot: string): readonly PanelRef[] => views.panels.get(slot) ?? [];
const drawn = (layout: ReturnType<typeof LayoutSchema.parse>, slot: string, viewport: 'wide' | 'phone' = 'wide') =>
  planFrame(resolveLayout(layout, viewport), views)
    .panels(slot)
    .map(panel => `${panel.plugin}.${panel.id}`);
const mine = (panels: Record<string, string[]>, nav: Record<string, unknown> = {}) =>
  LayoutSchema.parse({ id: 'mine', nav: { side: 'left', style: 'rail', items: ['settings'], ...nav }, panels });

describe('the list of required parts does not go stale', () => {
  test('every panel in a guarded slot is required, or named as one a file may hide, or the slot is required whole', () => {
    const undecided: string[] = [];
    for (const slot of GUARDED_SLOTS) {
      for (const panel of declared(slot)) {
        const hideable = MAY_BE_HIDDEN.some(
          part => part.slot === slot && part.plugin === panel.plugin && part.id === panel.id,
        );
        if (!hideable && !isRequiredPanel(slot, panel.plugin, panel.id))
          undecided.push(`${slot}: ${panel.plugin}.${panel.id}`);
      }
    }
    // Add the panel to REQUIRED_PARTS (someone is waited on, or something is wrong) or to MAY_BE_HIDDEN (it is only a convenience).
    expect(undecided).toEqual([]);
  });

  test('every part the list names is still declared by its plugin', () => {
    const gone = [...REQUIRED_PARTS, ...MAY_BE_HIDDEN].filter(
      part => !declared(part.slot).some(panel => panel.plugin === part.plugin && panel.id === part.id),
    );
    expect(gone).toEqual([]);
  });

  test('the known panels are really in the slots they are required in', () => {
    const slot = (name: string) => declared(name).map(panel => `${panel.plugin}.${panel.id}`);
    expect(slot('conversation.above-composer')).toEqual(
      expect.arrayContaining(['claude-code.permission-request', 'claude-code.harness-dialog', 'asks.ferret-asks']),
    );
    expect(slot('home.needs')).toEqual(expect.arrayContaining(['asks.home-needs', 'agenda.home-needs']));
    expect(Object.keys(REQUIRED_WHOLE_SLOTS)).toContain('home.needs');
  });
});

describe('the two files that used to hide what must be seen', () => {
  const noCards = mine({ 'conversation.above-composer': [] });
  const noNeeds = mine({ 'home.needs': [] });

  test('an empty list above the composer still draws the permission prompt, the sign-in, the questions and the agenda line, not the optional ones', () => {
    const above = drawn(noCards, 'conversation.above-composer');
    expect(above).toEqual(
      expect.arrayContaining([
        'claude-code.permission-request',
        'claude-code.harness-dialog',
        'logins.ferret-sign-in',
        'asks.ferret-asks',
        'agenda.ferret-agenda-line',
      ]),
    );
    expect(above).not.toContain('pulls.ferret-pr');
    expect(above).not.toContain('voice.auto-read');
    // Where the slot would have drawn them: by declared order.
    expect(above.indexOf('claude-code.permission-request')).toBeLessThan(above.indexOf('claude-code.harness-dialog'));
  });

  test('an empty home.needs still draws every line, each plugin’s own home-needs among them (the match is plugin and id)', () => {
    const needs = drawn(noNeeds, 'home.needs');
    expect(needs).toEqual(expect.arrayContaining(['asks.home-needs', 'agenda.home-needs', 'logins.signed-out']));
    expect(needs.sort()).toEqual(
      declared('home.needs')
        .map(panel => `${panel.plugin}.${panel.id}`)
        .sort(),
    );
  });

  test('the check names each part, says one plain sentence, and the file still loads', () => {
    const left = planFrame(resolveLayout(noCards, 'wide'), views).leftOut;
    expect(left).toContain('a notice above the message box (claude-code.permission-request)');
    // The sentence names the first two REAL parts, without the plugin ids, whatever they are.
    expect(leftOutSays(['a line in "Needs you" (asks.home-needs)', 'the way to Settings', 'x'])).toBe(
      'This layout leaves out 3 parts that must be seen, such as a line in "Needs you" and the way to Settings. They are shown anyway.',
    );
    expect(leftOutSays(['the update line', 'the connection line'])).toBe(
      'This layout leaves out 2 parts that must be seen, such as the update line and the connection line. They are shown anyway.',
    );
    expect(leftOutSays(['the way to Settings'])).toBe(
      'This layout leaves out 1 part that must be seen. It is shown anyway.',
    );
    expect(leftOutSays(left)).not.toContain('(');
    for (const file of [noCards, noNeeds]) {
      expect(chooseLayout(layoutCandidates(file, {}), views.installed)).toEqual({ kind: 'applied', layout: file });
    }
  });

  test('the sentence names each kind once: a whole slot of one name is not said twice', () => {
    const left = planFrame(resolveLayout(noNeeds, 'wide'), views).leftOut;
    expect(left.length).toBeGreaterThan(1);
    const says = leftOutSays(left);
    expect(says).toContain('such as a line in "Needs you". They are shown anyway.');
    expect(says).not.toContain('"Needs you" and a line in');
  });

  test('a layout that lists every required part says nothing', () => {
    const whole = mine({
      'conversation.above-composer': [
        'permission-request',
        'harness-dialog',
        'ferret-sign-in',
        'ferret-asks',
        'ferret-agenda-line',
        'gh-leaves',
      ],
      'home.needs': [...new Set(declared('home.needs').map(panel => panel.id))],
    });
    expect(planFrame(resolveLayout(whole, 'wide'), views).leftOut).toEqual([]);
  });
});

describe('reordering stays allowed', () => {
  test('a file that lists the chat head in its own order keeps that order; the required one it left out joins by declared order', () => {
    const order = drawn(mine({ 'ferret.toolbar': ['status', 'name'] }), 'ferret.toolbar');
    expect(order.indexOf('ferrets.status')).toBeLessThan(order.indexOf('ferrets.name'));
    expect(order).toEqual(expect.arrayContaining(['warden.ferret-why', 'usage.budget-stop']));
    // `turn` is only a word, so a file may leave it out.
    expect(order).not.toContain('conversation.turn');
  });
});

describe('the match is by plugin AND id', () => {
  test('a plugin that also calls a panel "name" is not made required by the ferrets one', () => {
    const extra: SurfaceEntry = {
      id: 'zed',
      title: 'zed',
      core: false,
      contract: 'h',
      consumes: [],
      manifest: {
        id: 'zed',
        ui: { panels: [{ id: 'name', slot: 'ferret.toolbar', order: 5 }] },
      } as unknown as Manifest,
    };
    const withZed = viewsOf([...surfaces, extra]);
    const plan = planFrame(resolveLayout(mine({ 'ferret.toolbar': ['status'] }), 'wide'), withZed);
    const ids = plan.panels('ferret.toolbar').map(panel => `${panel.plugin}.${panel.id}`);
    expect(ids).toContain('ferrets.name');
    expect(ids).not.toContain('zed.name');
  });
});

describe('the way to Settings', () => {
  test('a file that lists no Settings, on a phone too, still has it', () => {
    const file = LayoutSchema.parse({
      id: 'mine',
      nav: { side: 'left', style: 'rail', items: ['ferrets'] },
      phone: { nav: { items: ['ferrets'] } },
    });
    for (const viewport of ['wide', 'phone'] as const) {
      const entries = planFrame(resolveLayout(file, viewport), views).nav.entries;
      expect(entries.filter(entry => entry.kind === 'shell' && entry.item === 'settings')).toHaveLength(1);
    }
  });
});

/** A small seeded generator, so a failing run can be repeated: `FY_LAYOUT_SEED=<number> bun test …`. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** The most names one list of a layout file takes (`LayoutSchema`); the side pane has that many panels to name. */
const LIST_MAX = 24;

describe('200 random files', () => {
  // A time is fine as a seed: it is only printed and never compared.
  const seed = Number(process.env.FY_LAYOUT_SEED ?? Date.now() % 4294967296);
  process.stderr.write(`required-parts: seed ${seed} (repeat with FY_LAYOUT_SEED=${seed})\n`);

  test('every required part stands exactly once and Settings stays, wide and phone, and every file still loads', () => {
    const random = seeded(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const slots = [...views.panels.keys()].filter(slot => slot.includes('.'));
    const screens = [...views.screens.keys()];
    const shuffle = <T>(items: readonly T[]): T[] => [...items].sort(() => random() - 0.5);
    const failures: string[] = [];
    for (let index = 0; index < 200; index += 1) {
      const panels: Record<string, string[]> = {};
      for (let count = Math.floor(random() * 7); count > 0; count -= 1) {
        const slot = pick(slots);
        const ids = [...new Set(declared(slot).map(panel => panel.id))];
        // A random part of the declared ids, in a random order, sometimes none, sometimes one twice where the list has room for it.
        const some = shuffle(ids).slice(0, Math.floor(random() * (ids.length + 1)));
        const again = random() < 0.1 && some.length < LIST_MAX ? some.slice(0, 1) : [];
        panels[slot] = [...some, ...again];
      }
      const items = shuffle([...screens, 'settings', 'daemons']).slice(0, Math.floor(random() * 6));
      const nav = random() < 0.5 ? { items } : { items, hidden: shuffle(screens).slice(0, 3) };
      const parsed = LayoutSchema.safeParse({
        id: `random-${index}`,
        nav: { side: pick(['left', 'bottom']), style: 'rail', ...nav },
        panels,
        ...(random() < 0.3 ? { phone: { nav: { items: shuffle(screens).slice(0, 2) } } } : {}),
      });
      if (!parsed.success) {
        failures.push(`#${index} does not parse: ${parsed.error.issues[0]?.message ?? '?'}`);
        continue;
      }
      if (chooseLayout(layoutCandidates(parsed.data, {}), views.installed).kind !== 'applied')
        failures.push(`#${index} is refused`);
      for (const viewport of ['wide', 'phone'] as const) {
        const plan = planFrame(resolveLayout(parsed.data, viewport), views);
        for (const slot of views.panels.keys()) {
          for (const panel of declared(slot)) {
            if (!isRequiredPanel(slot, panel.plugin, panel.id)) continue;
            const times = plan
              .panels(slot)
              .filter(drawnPanel => drawnPanel.plugin === panel.plugin && drawnPanel.id === panel.id).length;
            if (times !== 1)
              failures.push(`#${index} ${viewport}: ${slot} ${panel.plugin}.${panel.id} drawn ${times} times`);
          }
        }
        const settings = plan.nav.entries.filter(entry => entry.kind === 'shell' && entry.item === 'settings').length;
        if (settings !== 1) failures.push(`#${index} ${viewport}: Settings in the nav ${settings} times`);
      }
    }
    expect(failures.map(line => `${line} (seed ${seed})`)).toEqual([]);
  });
});
