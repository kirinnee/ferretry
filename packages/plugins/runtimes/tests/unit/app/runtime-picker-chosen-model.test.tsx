/**
 * THE MODEL CHIP SHOWS THE CHOSEN MODEL AT ONCE (owner bug #4, 2026-12-20: "after changing a ferret's model, the model chip under
 * the message box doesn't change right away").
 *
 * The chip used to name the model only after the daemon had finished applying the switch (the command is awaited), and then
 * it named the one SENT for good — an observation that disagreed never replaced it. Now:
 *
 *  - the moment a model is chosen the chip names it, marked PENDING until the harness has reported a model;
 *  - once the harness reports one, the chip names the OBSERVED model; when it is not the one chosen, the tooltip says both;
 *  - a switch the daemon refused puts the old model back.
 *
 * RED FIRST: these were written and run against the chip as it was, and failed there (the chip kept `Sonnet 5` for the whole
 * time the command was in flight), before the fix.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import { createElement, type FunctionComponent } from 'react';
import { createRuntimePicker } from '../../../app/views/runtime-picker.tsx';
import type { RuntimesClient } from '../../../app/lib/client.ts';
import { runtimeCatalog, runtimeView } from './support/picker.ts';

const CATALOG = {
  harness: 'claude',
  source: 'wrapper-inventory',
  choices: [
    { value: 'claude-opus-5', label: 'Opus 5', reasoningEfforts: [], fast: true },
    { value: 'claude-sonnet-5', label: 'Sonnet 5', reasoningEfforts: [], fast: false },
    { value: 'claude-haiku-5', label: 'Haiku 5', reasoningEfforts: [], fast: false },
  ],
};

interface Daemon {
  readonly client: RuntimesClient;
  /** What the harness has reported running; moves the chip's observation on the next read. */
  observed: string | undefined;
  /** When the harness last named a model (the daemon's `observedModelEvidenceAt`); moves with every fresh report. */
  observedAt: string | undefined;
  /** Lets the held switch command finish, or fail. */
  readonly finish: (outcome: 'ok' | 'refused') => void;
}

/** A daemon whose switch command stays in flight until the test says so. */
const daemon = (running = 'claude-sonnet-5'): Daemon => {
  const roster = runtimeCatalog(runtimeView({ wrapper: 'claude-you' }));
  let release: (outcome: 'ok' | 'refused') => void = () => undefined;
  const held = new Promise<'ok' | 'refused'>(resolve => {
    release = resolve;
  });
  const state: Daemon = {
    observed: undefined,
    observedAt: undefined,
    finish: outcome => release(outcome),
    client: {
      call: async (route: string) => {
        if (route === 'GET /v1/runtimes') return roster;
        if (route === 'GET /v1/ferrets/:ferretId')
          return ferretSummary({
            id: 's-1',
            harness: 'claude-code',
            runtime: 'claude-you',
            model: running,
            state: 'idle',
            ...(state.observed === undefined ? {} : { observedModel: state.observed }),
            ...(state.observedAt === undefined ? {} : { observedModelEvidenceAt: state.observedAt }),
          });
        if (route === 'GET /v1/ferrets/:id/runtime-models') return CATALOG;
        if (route === 'POST /v1/ferrets/:id/runtime') {
          if ((await held) === 'refused') throw new Error('The harness refused the switch.');
          return {};
        }
        return {};
      },
    } as unknown as RuntimesClient,
  };
  return state;
};

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const chipOf = (root: HTMLElement): HTMLElement =>
  must(root.querySelector<HTMLElement>('[data-runtime-chip="model"]'), 'the model chip');

/** Draws the picker on a ferret running Sonnet and chooses Opus; the command is left in flight. */
const chooseOpus = async (state: Daemon): Promise<HTMLElement> => {
  const Picker = createRuntimePicker(state.client) as unknown as FunctionComponent<PanelProps>;
  mounted = await mount(createElement(Picker, { subject: 's-1' } as PanelProps));
  const root = mounted.container;
  await settleUntil(
    () => chipOf(root).textContent === 'Sonnet 5',
    () => `the chip named the model in force; drew: ${chipOf(root).textContent ?? ''}`,
    interact,
  );
  await interact(() => chipOf(root).click());
  await settle();
  const opus = must(
    [...document.querySelectorAll<HTMLButtonElement>('[data-runtime-list="model"] [role="menuitemradio"]')].find(item =>
      item.textContent?.includes('Opus 5'),
    ),
    'the Opus 5 choice',
  );
  await interact(() => opus.click());
  await settle();
  return root;
};

describe('the model chip after a model is chosen', () => {
  it('names the chosen model at once, marked pending, while the daemon is still applying it', async () => {
    const state = daemon();
    const root = await chooseOpus(state);

    expect(chipOf(root).textContent).toBe('Opus 5');
    expect(chipOf(root).getAttribute('data-runtime-pending')).toBe('');
    expect(chipOf(root).title).toContain('waiting for the harness to report it');
  });

  it('stays pending after the command is done until the harness reports a model', async () => {
    const state = daemon();
    const root = await chooseOpus(state);
    state.finish('ok');
    await settle();

    expect(chipOf(root).textContent).toBe('Opus 5');
    expect(chipOf(root).getAttribute('data-runtime-pending')).toBe('');
  });

  it('names the observed model, no longer pending, once the harness reports the one chosen', async () => {
    const state = daemon();
    const root = await chooseOpus(state);
    state.observed = 'claude-opus-5';
    state.observedAt = '2026-12-21T10:05:00.000Z';
    state.finish('ok');
    await settle();

    expect(chipOf(root).textContent).toBe('Opus 5');
    expect(chipOf(root).hasAttribute('data-runtime-pending')).toBe(false);
    expect(chipOf(root).title).not.toContain('asked for');
  });

  it('names the OBSERVED model, and says why, when the harness reports a different one after the switch', async () => {
    const state = daemon();
    const root = await chooseOpus(state);
    state.observed = 'claude-haiku-5';
    state.observedAt = '2026-12-21T10:05:00.000Z';
    state.finish('ok');
    await settle();

    expect(chipOf(root).textContent).toBe('Haiku 5');
    expect(chipOf(root).hasAttribute('data-runtime-pending')).toBe(false);
    expect(chipOf(root).title).toContain('asked for claude-opus-5 · served claude-haiku-5');
  });

  it('puts the old model back when the daemon refuses the switch', async () => {
    const state = daemon();
    const root = await chooseOpus(state);
    state.finish('refused');
    await settle();

    expect(chipOf(root).textContent).toBe('Sonnet 5');
    expect(chipOf(root).hasAttribute('data-runtime-pending')).toBe(false);
  });
});

describe('the model chip when the harness answers with the model that was already running', () => {
  /** Sonnet observed at 10:00; Opus chosen; the harness still reports Sonnet on a later turn. */
  const sonnetAgain = async (): Promise<{ readonly state: Daemon; readonly root: HTMLElement }> => {
    const state = daemon();
    state.observed = 'claude-sonnet-5';
    state.observedAt = '2026-12-21T10:00:00.000Z';
    const root = await chooseOpus(state);
    state.finish('ok');
    await settle();
    return { state, root };
  };

  it('stays pending while the only report is the one seen when Opus was chosen', async () => {
    const { root } = await sonnetAgain();
    expect(chipOf(root).textContent).toBe('Opus 5');
    expect(chipOf(root).getAttribute('data-runtime-pending')).toBe('');
  });

  it('settles on a fresh report of Sonnet: names Sonnet, no longer pending, and says Opus was asked for', async () => {
    const { state, root } = await sonnetAgain();
    state.observedAt = '2026-12-21T10:05:00.000Z';
    // The choice left the list open: closing and opening it again reads the ferret again.
    await interact(() => chipOf(root).click());
    await interact(() => chipOf(root).click());
    await settle();
    await settleUntil(
      () => !chipOf(root).hasAttribute('data-runtime-pending'),
      () => `the chip stayed pending: ${chipOf(root).textContent ?? ''}`,
      interact,
    );
    expect(chipOf(root).textContent).toBe('Sonnet 5');
    expect(chipOf(root).title).toContain('asked for claude-opus-5 · served claude-sonnet-5');
  });
});

describe('the model chip names a model as a person says it, also when no list names it', () => {
  it('shows Opus 5.5 for claude-opus-5-5, so the whole name fits on a phone', async () => {
    const state = daemon('claude-opus-5-5');
    const Picker = createRuntimePicker(state.client) as unknown as FunctionComponent<PanelProps>;
    mounted = await mount(createElement(Picker, { subject: 's-1' } as PanelProps));
    const root = mounted.container;
    await settleUntil(
      () => chipOf(root).textContent === 'Opus 5.5',
      () => `the chip said the words of the id; drew: ${chipOf(root).textContent ?? ''}`,
      interact,
    );
    expect(chipOf(root).title).toContain('claude-opus-5-5');
  });
});
