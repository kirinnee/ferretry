import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { PickerCombobox, type PickerComboboxProps } from '../../../src/ui/picker-combobox.tsx';
import type { PickerOption, PickerSource } from '../../../src/ui/picker-model.ts';
import { interact, type Mounted, mount, must, pressKey } from '../../support/dom.ts';

/** A consumer's own row shape: the primitive never learns what `badge` means. */
interface TestOption extends PickerOption {
  readonly badge?: string;
}

const accounts: readonly TestOption[] = [
  { value: 'claude-auto-loge', label: 'claude-auto-loge', search: 'claude-auto-loge claude', detail: '5h 12%' },
  {
    value: 'codex-auto-acorn',
    label: 'codex-auto-acorn',
    search: 'codex-auto-acorn codex',
    detail: 'account default',
    badge: 'quota',
  },
  {
    value: 'glm-mass',
    label: 'glm-mass',
    search: 'glm-mass glm',
    disabled: true,
    disabledReason: 'no wrapper on PATH',
  },
];

const ready: PickerSource<TestOption> = { kind: 'ready', options: accounts };

interface Harness {
  readonly mounted: Mounted;
  /** Every value the control pushed out, in order. */
  readonly values: string[];
  /** Every row that was CHOSEN rather than typed. */
  readonly selected: TestOption[];
}

let live: Mounted | undefined;

afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

type Overrides = Partial<Omit<PickerComboboxProps<TestOption>, 'value' | 'onValueChange'>> & {
  readonly initialValue?: string;
};

/**
 * Mounts the control with a real value owner, because "the typed value is the
 * source of truth" is only testable against something that actually holds it.
 */
const picker = async (overrides: Overrides = {}): Promise<Harness> => {
  const { initialValue = '', ...props } = overrides;
  const values: string[] = [];
  const selected: TestOption[] = [];

  function Host() {
    const [value, setValue] = useState(initialValue);
    return (
      <PickerCombobox<TestOption>
        label="Account"
        onSelect={option => selected.push(option)}
        onValueChange={next => {
          values.push(next);
          setValue(next);
        }}
        source={ready}
        value={value}
        {...props}
      />
    );
  }

  const mounted = await mount(<Host />);
  live = mounted;
  return { mounted, values, selected };
};

const input = (): HTMLInputElement => {
  const element = document.querySelector('input[role="combobox"]');
  if (!(element instanceof HTMLInputElement)) throw new Error('the picker input is not mounted');
  return element;
};

const focus = async (): Promise<void> => {
  await interact(() => input().focus());
};

/** Focuses the control, which is what reveals the list. */
const open = async (overrides: Overrides = {}): Promise<Harness> => {
  const harness = await picker(overrides);
  await focus();
  return harness;
};

const type = async (value: string): Promise<void> => {
  const field = input();
  await interact(() => {
    // React listens for `input`, and the value has to be set before it fires.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const rowIds = (): string[] =>
  [...document.querySelectorAll('[role="option"]')].map(node => node.getAttribute('id') ?? '');

/** The id at one position, or a failure naming the gap rather than an undefined. */
const rowId = (index: number): string => {
  const ids = rowIds();
  const id = ids[index];
  if (id === undefined) throw new Error(`no row at index ${index} of ${ids.length}`);
  return id;
};

const listbox = (): Element | null => document.querySelector('[role="listbox"]');

/** The popover itself — the element `aria-expanded` is announcing. */
const panel = (): Element | null => document.querySelector('[data-picker-state]');

const panelState = (): string | null =>
  document.querySelector('[data-picker-state]')?.getAttribute('data-picker-state') ?? null;

const statusText = (): string => document.querySelector('[role="status"]')?.textContent ?? '';

const activeId = (): string | null => input().getAttribute('aria-activedescendant');

/** Presses a row the way a real pointer does: pointer-up after a matching down. */
const pressRow = async (index: number): Promise<void> => {
  const row = must(document.getElementById(rowId(index)), `row ${index}`);
  await interact(() => {
    for (const kind of ['pointerdown', 'pointerup']) {
      const event = new Event(kind, { bubbles: true, cancelable: true });
      Object.assign(event, { pointerId: 4 });
      row.dispatchEvent(event);
    }
  });
};

describe('the offered list', () => {
  it('points the combobox at the first pickable row', async () => {
    await open();

    expect(activeId()).toBe(rowId(0));
    // The panel is the controlled popup in every state, so the reference does not
    // change target as the list comes and goes. The list itself lives inside it,
    // which is what keeps that reference meaningful.
    const controlled = must(panel(), 'the panel');
    expect(input().getAttribute('aria-controls')).toBe(controlled.getAttribute('id'));
    expect(controlled.contains(must(listbox(), 'the listbox'))).toBe(true);
  });

  it('closes again when the field loses focus', async () => {
    await open();

    await interact(() => input().blur());

    expect(input().getAttribute('aria-expanded')).toBe('false');
    expect(listbox()).toBeNull();
  });

  it('filters as the reader types, and keeps every row reachable by keyboard', async () => {
    await open();

    await type('codex');

    expect(rowIds().length).toBe(1);
    expect(document.querySelector('[role="option"]')?.textContent).toContain('codex-auto-acorn');
  });
});

describe('keyboard navigation', () => {
  it('moves down, skipping the unavailable row, and wraps', async () => {
    await open();

    await interact(() => pressKey(input(), 'ArrowDown'));
    expect(activeId()).toBe(rowId(1));

    // Row three is unavailable, so the next press returns to the top.
    await interact(() => pressKey(input(), 'ArrowDown'));
    expect(activeId()).toBe(rowId(0));
  });

  it('reveals a dismissed list again on ArrowDown, without a second keystroke', async () => {
    await open();

    await interact(() => pressKey(input(), 'Escape'));
    expect(listbox()).toBeNull();

    await interact(() => pressKey(input(), 'ArrowDown'));
    expect(listbox()).not.toBeNull();
    expect(activeId()).toBe(rowId(0));
  });

  it('leaves the caret in the field when Escape dismisses the list', async () => {
    await open();

    await interact(() => pressKey(input(), 'Escape'));

    expect(document.activeElement).toBe(input());
    expect(input().getAttribute('aria-expanded')).toBe('false');
  });

  it('commits the active row on Enter, and reports which row it was', async () => {
    const harness = await open();

    await interact(() => pressKey(input(), 'Enter'));

    expect(harness.values).toEqual(['claude-auto-loge']);
    expect(harness.selected.map(option => option.value)).toEqual(['claude-auto-loge']);
    expect(input().value).toBe('claude-auto-loge');
    // A completed answer gets out of the way, without ejecting the caret.
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it('refuses Enter on an unavailable row, so nothing replaces what was typed', async () => {
    const harness = await open({ initialValue: 'glm' });

    await interact(() => pressKey(input(), 'Enter'));

    expect(harness.values).toEqual([]);
    expect(input().value).toBe('glm');
  });
});

describe('the pointer', () => {
  it('commits a row on pointer-up', async () => {
    const harness = await open();

    await pressRow(1);

    expect(harness.values).toEqual(['codex-auto-acorn']);
    expect(harness.selected.map(option => option.value)).toEqual(['codex-auto-acorn']);
  });

  it('does nothing at all for an unavailable row, not even closing the list', async () => {
    const harness = await open();

    await pressRow(2);

    expect(harness.values).toEqual([]);
    expect(listbox()).not.toBeNull();
  });

  it('does not commit a row whose press was cancelled out from under it', async () => {
    const harness = await open();
    const row = must(document.getElementById(rowId(0)), 'the first row');

    await interact(() => {
      for (const kind of ['pointerdown', 'pointercancel', 'pointerup']) {
        const event = new Event(kind, { bubbles: true, cancelable: true });
        Object.assign(event, { pointerId: 4 });
        row.dispatchEvent(event);
      }
    });

    expect(harness.values).toEqual([]);
  });

  it('keeps the caret in the field by refusing the default pointer-down', async () => {
    await open();
    const row = must(document.getElementById(rowId(0)), 'the first row');
    const down = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(down, { pointerId: 4 });

    await interact(() => row.dispatchEvent(down));

    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input());
  });

  it('makes a hovered row the active one, so the pointer and the keyboard agree', async () => {
    await open();
    const row = must(document.getElementById(rowId(1)), 'the second row');

    await interact(() => row.dispatchEvent(new Event('pointermove', { bubbles: true })));

    expect(activeId()).toBe(rowId(1));
  });

  it('commits without a selection listener, because the value is the output', async () => {
    const harness = await open({ onSelect: undefined });

    await pressRow(0);

    expect(harness.values).toEqual(['claude-auto-loge']);
    expect(harness.selected).toEqual([]);
  });
});

describe('the four states that are not a list', () => {
  it('reports a failed read in the daemon words, as an alert rather than an empty list', async () => {
    await open({ source: { kind: 'failed', reason: 'the daemon refused this browser the fleet read' } });

    expect(panelState()).toBe('failed');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'the daemon refused this browser the fleet read',
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('still accepts a typed value');
    expect(statusText()).toBe('The available choices could not be read. Type a value instead.');
  });

  it('still accepts a typed value after a failed read', async () => {
    const harness = await open({ source: { kind: 'failed', reason: 'HTTP 500' } });

    await type('claude-typed-by-hand');

    expect(harness.values).toEqual(['claude-typed-by-hand']);
    expect(input().value).toBe('claude-typed-by-hand');
  });

  it('distinguishes a host that published nothing from a read that failed', async () => {
    await open({ source: { kind: 'ready', options: [] } });

    expect(panelState()).toBe('empty');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(statusText()).toBe('Nothing is published to choose from. Type a value instead.');
  });

  it('never lets an overridden empty sentence swallow the staleness warning', async () => {
    await open({
      source: { kind: 'ready', options: [], staleReason: 'the last refresh failed' },
      emptyStatus: 'This daemon publishes no Codex accounts.',
    });

    expect(statusText()).toBe('This daemon publishes no Codex accounts. These choices may be out of date.');
  });
});

describe('rows that are usable but stale', () => {
  const stale: PickerSource<TestOption> = {
    kind: 'ready',
    options: accounts,
    staleReason: 'the last refresh failed, so this roster may be out of date',
  };

  it('shows the warning ABOVE the rows rather than instead of them', async () => {
    await open({ source: stale });

    expect(panelState()).toBe('options');
    expect(rowIds().length).toBe(3);
    expect(must(document.querySelector('[data-picker-stale="true"]'), 'the stale strip').textContent).toContain(
      'the last refresh failed',
    );
  });

  it('leaves the rows pickable, because last-good rows are still worth using', async () => {
    const harness = await open({ source: stale });

    await pressRow(0);

    expect(harness.values).toEqual(['claude-auto-loge']);
  });

  it('keeps warning while a query narrows the stale roster to nothing', async () => {
    await open({ source: stale });

    await type('zzz');

    expect(panelState()).toBe('no-match');
    expect(document.querySelector('[data-picker-stale="true"]')).not.toBeNull();
  });
});

describe('row rendering', () => {
  it('hands rendering to the consumer, so quota and provenance stay out of the primitive', async () => {
    await open({
      renderOption: (option, state) => (
        <span data-row-active={state.active ? 'true' : 'false'}>
          {option.label}
          {option.badge === undefined ? '' : ` · ${option.badge}`}
        </span>
      ),
    });
    const options = [...document.querySelectorAll('[role="option"]')];

    expect(options[1]?.textContent).toBe('codex-auto-acorn · quota');
    expect(options[0]?.querySelector('[data-row-active="true"]')).not.toBeNull();
    expect(options[1]?.querySelector('[data-row-active="false"]')).not.toBeNull();
  });

  it('tells a row whether the box already holds its value, separately from the cursor', async () => {
    // The cursor is on row one; the committed value is row two's.
    await open({
      initialValue: 'codex-auto-acorn',
      renderOption: (option, state) => <span data-row-current={state.selected ? 'true' : 'false'}>{option.label}</span>,
    });
    const row = must(document.querySelector('[role="option"]'), 'the only matching row');

    expect(row.querySelector('[data-row-current="true"]')).not.toBeNull();
    // `aria-selected` stays the cursor, which is what ARIA reserves it for.
    expect(row.getAttribute('aria-selected')).toBe('true');
    expect(row.getAttribute('data-current')).toBe('true');
  });

  it('marks no row current when the typed value is nobody exactly', async () => {
    await open({ initialValue: 'codex' });

    expect(document.querySelector('[role="option"]')?.hasAttribute('data-current')).toBe(false);
  });
});
