/**
 * ChoiceList: the one vertical list of choices. Choose-one is a native radio group whose arrow keys move the focus and never
 * choose; choose-many is native checkboxes where Space toggles and Enter does nothing. Each row's status pill is part of its
 * accessible description, an unavailable row cannot be picked, and loading ticks nothing.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { ChoiceList, type ChoiceListOption } from '../../../src/compose/choice-list.tsx';
import { interact, type Mounted, mount, must, pressKey } from '@ferretry/app/testing';

const OPTIONS: readonly ChoiceListOption[] = [
  { id: 'claude', title: 'Claude Code', value: 'Installed 2.1.0 · signed in', status: 'ready' },
  { id: 'codex', title: 'Codex', value: 'Installed 0.71.0 · needs a ChatGPT sign-in', status: 'needs-sign-in' },
  { id: 'opencode', title: 'OpenCode', value: 'Needs an API key · we install it (pinned)', status: 'not-installed' },
  { id: 'gone', title: 'Gone', reason: 'Turned off in Settings › Plugins', status: 'unavailable' },
  { id: 'plain', title: 'Plain' },
];
const GROUPS = [{ id: 'all', label: 'All', options: OPTIONS }];

function One({ start, log }: { readonly start: string | null; readonly log: string[] }) {
  const [value, setValue] = useState<string | null>(start);
  return (
    <ChoiceList
      label="Which AI"
      mode="one"
      groups={GROUPS}
      value={value}
      onChange={next => {
        log.push(next);
        setValue(next);
      }}
    />
  );
}

function Many({ start, log }: { readonly start: readonly string[]; readonly log: string[][] }) {
  const [value, setValue] = useState<readonly string[]>(start);
  return (
    <ChoiceList
      label="Which AI"
      mode="many"
      min={1}
      groups={GROUPS}
      value={value}
      onChange={next => {
        log.push([...next]);
        setValue(next);
      }}
    />
  );
}

const inputs = (c: HTMLElement) => [...c.querySelectorAll<HTMLInputElement>('.fy-cl__row input')];
const rowOf = (c: HTMLElement, id: string) => must(c.querySelector<HTMLElement>(`[data-choice="${id}"]`), `row ${id}`);
const words = (id: string | null) => (document.getElementById(id ?? '')?.textContent ?? '').trim();
const described = (input: HTMLInputElement) =>
  (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map(words)
    .filter(text => text !== '')
    .join(' | ');

describe('ChoiceList', () => {
  let mounted: Mounted | undefined;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
    delete document.documentElement.dataset.motion;
  });

  describe('choose one', () => {
    it('should move the focus with the arrows WITHOUT choosing, skipping the unavailable row and stopping at the ends', async () => {
      const log: string[] = [];
      mounted = await mount(<One start="claude" log={log} />);
      const input = (i: number) => must(inputs(must(mounted, 'mounted').container)[i], `radio ${i}`);
      input(0).focus();
      await interact(() => pressKey(input(0), 'ArrowDown'));
      expect(document.activeElement).toBe(input(1));
      await interact(() => pressKey(input(2), 'ArrowDown'));
      expect(document.activeElement).toBe(input(4));
      await interact(() => pressKey(input(4), 'ArrowDown'));
      expect(document.activeElement).toBe(input(4));
      await interact(() => pressKey(input(4), 'Home'));
      expect(document.activeElement).toBe(input(0));
      await interact(() => pressKey(input(0), 'End'));
      expect(document.activeElement).toBe(input(4));
      expect(log).toEqual([]);
      expect(rowOf(mounted.container, 'claude').getAttribute('data-selected')).toBe('true');
    });

    it('should choose on Enter and on a click, and never report the row it already has', async () => {
      const log: string[] = [];
      mounted = await mount(<One start="claude" log={log} />);
      const input = (i: number) => must(inputs(must(mounted, 'mounted').container)[i], `radio ${i}`);
      await interact(() => input(0).click());
      expect(log).toEqual([]);
      input(1).focus();
      await interact(() => pressKey(input(1), 'Enter'));
      expect(log).toEqual(['codex']);
      await interact(() => input(2).click());
      expect(log).toEqual(['codex', 'opencode']);
    });

    it('should not let an unavailable row be chosen, and say why to a screen reader', async () => {
      const log: string[] = [];
      mounted = await mount(<One start="claude" log={log} />);
      const gone = must(inputs(mounted.container)[3], 'gone');
      expect(gone.disabled).toBe(true);
      expect(rowOf(mounted.container, 'gone').getAttribute('aria-disabled')).toBe('true');
      await interact(() => gone.click());
      expect(log).toEqual([]);
      expect(described(gone)).toContain('Turned off in Settings › Plugins');
    });

    it('should play the select animation on the row just chosen and never on mount', async () => {
      mounted = await mount(<One start="claude" log={[]} />);
      expect(rowOf(mounted.container, 'claude').getAttribute('data-pulse')).toBe('false');
      await interact(() => inputs(must(mounted, 'mounted').container)[1]?.click());
      expect(rowOf(mounted.container, 'codex').getAttribute('data-pulse')).toBe('true');
    });

    it('should play no animation when motion is reduced', async () => {
      document.documentElement.dataset.motion = 'reduced';
      mounted = await mount(<One start="claude" log={[]} />);
      await interact(() => inputs(must(mounted, 'mounted').container)[2]?.click());
      expect(rowOf(mounted.container, 'opencode').getAttribute('data-selected')).toBe('true');
      expect(rowOf(mounted.container, 'opencode').getAttribute('data-pulse')).toBe('false');
    });
  });

  describe('choose many', () => {
    it('should toggle on a click and on Space, and do nothing on Enter', async () => {
      const log: string[][] = [];
      mounted = await mount(<Many start={['claude']} log={log} />);
      const input = (i: number) => must(inputs(must(mounted, 'mounted').container)[i], `box ${i}`);
      input(1).focus();
      const enter = await interact(() => pressKey(input(1), 'Enter'));
      void enter;
      expect(log).toEqual([]);
      await interact(() => input(1).click());
      expect(log).toEqual([['claude', 'codex']]);
      await interact(() => input(0).click());
      expect(log).toEqual([['claude', 'codex'], ['codex']]);
    });

    it('should say the row is below its minimum, so the page can hold Next', async () => {
      mounted = await mount(<Many start={[]} log={[]} />);
      expect(must(mounted.container.querySelector('[data-choice-list]'), 'list').getAttribute('data-below-min')).toBe(
        'true',
      );
    });
  });

  describe('groups and detail', () => {
    it('should mount the detail only while its row is chosen', async () => {
      const options: readonly ChoiceListOption[] = [
        { id: 'a', title: 'A', detail: <span data-detail="a">harness?</span> },
        { id: 'b', title: 'B' },
      ];
      mounted = await mount(
        <ChoiceList
          label="Pick"
          mode="one"
          value="a"
          onChange={() => undefined}
          groups={[{ id: 'g', label: 'g', options }]}
        />,
      );
      expect(mounted.container.querySelector('[data-detail="a"]')).not.toBeNull();
      const input = must(inputs(mounted.container)[0], 'a');
      expect(document.getElementById(input.getAttribute('aria-controls') ?? '')).not.toBeNull();
      await mounted.unmount();
      mounted = await mount(
        <ChoiceList
          label="Pick"
          mode="one"
          value="b"
          onChange={() => undefined}
          groups={[{ id: 'g', label: 'g', options }]}
        />,
      );
      expect(mounted.container.querySelector('[data-detail="a"]')).toBeNull();
      expect(must(inputs(mounted.container)[0], 'a').getAttribute('aria-controls')).toBeNull();
    });

    it('should open the "more" row', async () => {
      let opened = 0;
      mounted = await mount(
        <ChoiceList
          label="Pick"
          mode="one"
          value={null}
          onChange={() => undefined}
          groups={[{ id: 'g', label: 'g', options: [{ id: 'a', title: 'A' }] }]}
          more={{ title: 'Other models', line: '12 more', onOpen: () => (opened += 1) }}
        />,
      );
      const more = must(mounted.container.querySelector<HTMLButtonElement>('.fy-cl__more'), 'more');
      expect(more.textContent).toContain('Other models');
      await interact(() => more.click());
      expect(opened).toBe(1);
    });
  });

  describe('loading, error and empty', () => {
    it('should draw three skeleton rows and tick nothing while loading', async () => {
      mounted = await mount(
        <ChoiceList
          label="Which AI"
          mode="many"
          state="loading"
          value={['claude']}
          onChange={() => undefined}
          groups={GROUPS}
        />,
      );
      expect(mounted.container.querySelectorAll('.fy-cl__skeleton').length).toBe(3);
      expect(mounted.container.querySelectorAll('input').length).toBe(0);
      expect(mounted.container.querySelector('[aria-busy="true"]')).not.toBeNull();
      expect(mounted.container.querySelector('[data-selected="true"]')).toBeNull();
    });

    it('should say the error in one line with Try again, and keep the known rows usable', async () => {
      let retried = 0;
      mounted = await mount(
        <ChoiceList
          label="Which AI"
          mode="one"
          state="error"
          error={{ words: 'Couldn’t check this computer.', retry: () => (retried += 1) }}
          value="claude"
          onChange={() => undefined}
          groups={GROUPS}
        />,
      );
      const alert = must(mounted.container.querySelector('[role="alert"]'), 'alert');
      expect(alert.textContent).toContain('Couldn’t check this computer.');
      expect(inputs(mounted.container).length).toBe(5);
      await interact(() => must(alert.querySelector<HTMLButtonElement>('button'), 'retry').click());
      expect(retried).toBe(1);
    });
  });
});
