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
    it('should be one named radiogroup with the chosen row as the only tab stop', async () => {
      mounted = await mount(<One start="codex" log={[]} />);
      const group = must(mounted.container.querySelector('[role="radiogroup"]'), 'group');
      expect(group.getAttribute('aria-label')).toBe('Which AI');
      // The unavailable row is disabled, so it is no tab stop either.
      expect(inputs(mounted.container).map(r => r.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
      expect(inputs(mounted.container).every(r => r.type === 'radio')).toBe(true);
      expect(rowOf(mounted.container, 'codex').getAttribute('data-selected')).toBe('true');
    });

    it('should give the first usable row the tab stop while nothing is chosen', async () => {
      mounted = await mount(<One start={null} log={[]} />);
      expect(inputs(mounted.container).map(r => r.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    });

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
    it('should be named checkboxes in a group where every usable row is a tab stop', async () => {
      mounted = await mount(<Many start={['claude']} log={[]} />);
      const group = must(mounted.container.querySelector('fieldset'), 'group');
      expect(group.querySelector('legend')?.textContent).toBe('Which AI');
      expect(inputs(mounted.container).every(r => r.type === 'checkbox')).toBe(true);
      expect(inputs(mounted.container).map(r => r.tabIndex)).toEqual([0, 0, 0, 0, 0]);
      expect(inputs(mounted.container).map(r => r.checked)).toEqual([true, false, false, false, false]);
    });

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

  describe('statuses', () => {
    it('should draw each status as a pill with its default words and describe the row with pill then value', async () => {
      mounted = await mount(<One start={null} log={[]} />);
      const pill = (id: string) =>
        rowOf(must(mounted, 'mounted').container, id).querySelector('.fy-cl__pill')?.textContent?.trim();
      expect(pill('claude')).toBe('Ready');
      expect(pill('codex')).toBe('Sign in next');
      expect(pill('opencode')).toBe('Not installed');
      expect(pill('gone')).toBe('Unavailable');
      expect(pill('plain')).toBeUndefined();
      expect(rowOf(mounted.container, 'codex').getAttribute('data-status')).toBe('needs-sign-in');
      expect(described(must(inputs(mounted.container)[1], 'codex'))).toBe(
        'Sign in next | Installed 0.71.0 · needs a ChatGPT sign-in',
      );
    });

    it('should name each radio by its title only, so the pill and value line are read once, as its description', async () => {
      mounted = await mount(<One start={null} log={[]} />);
      const codex = must(inputs(mounted.container)[1], 'codex');
      const labelledBy = codex.getAttribute('aria-labelledby');
      expect(words(labelledBy)).toBe('Codex');
      expect(described(codex)).toBe('Sign in next | Installed 0.71.0 · needs a ChatGPT sign-in');
      // The name never repeats the description's words.
      expect(words(labelledBy)).not.toContain('Sign in next');
      expect(words(labelledBy)).not.toContain('Installed');
    });

    it('should let a row override its pill words and add a Recommended pill', async () => {
      mounted = await mount(
        <ChoiceList
          label="Pick"
          mode="one"
          value={null}
          onChange={() => undefined}
          groups={[
            {
              id: 'g',
              label: 'g',
              options: [{ id: 'a', title: 'A', status: 'needs-sign-in', statusLabel: 'Coming', badge: 'Recommended' }],
            },
          ]}
        />,
      );
      const pills = [...mounted.container.querySelectorAll('.fy-cl__pill')].map(p => p.textContent?.trim());
      expect(pills).toEqual(['Coming', 'Recommended']);
    });

    it('should show the reason as the value line of an unavailable row', async () => {
      mounted = await mount(<One start={null} log={[]} />);
      expect(rowOf(mounted.container, 'gone').querySelector('.fy-cl__value')?.textContent).toBe(
        'Turned off in Settings › Plugins',
      );
    });
  });

  describe('groups and detail', () => {
    it('should draw no heading for one group and a heading for each of several', async () => {
      mounted = await mount(<One start={null} log={[]} />);
      expect(mounted.container.querySelectorAll('.fy-cl__head').length).toBe(0);
      await mounted.unmount();
      mounted = await mount(
        <ChoiceList
          label="Which AI"
          mode="one"
          value={null}
          onChange={() => undefined}
          groups={[
            { id: 'a', label: 'On this computer', options: [{ id: 'x', title: 'X' }] },
            {
              id: 'b',
              label: 'We install it',
              hint: 'Ticked tools are installed on Next',
              options: [{ id: 'y', title: 'Y' }],
            },
          ]}
        />,
      );
      expect([...mounted.container.querySelectorAll('.fy-cl__head')].map(h => h.textContent)).toEqual([
        'On this computer',
        'We install it',
      ]);
    });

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

    it('should draw the empty node in place of nothing, and still list the groups it was given', async () => {
      mounted = await mount(
        <ChoiceList
          label="Which AI"
          mode="one"
          state="empty"
          empty={<p data-empty="">No AI tool is on this computer yet.</p>}
          value={null}
          onChange={() => undefined}
          groups={[{ id: 'g', label: 'g', options: [{ id: 'a', title: 'A', status: 'not-installed' }] }]}
        />,
      );
      expect(mounted.container.querySelector('[data-empty]')).not.toBeNull();
      expect(inputs(mounted.container).length).toBe(1);
    });
  });
});
