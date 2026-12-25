/**
 * The Settings form kit: the Save bar says what state its form is in (and is drawn from the first paint), Save is off until something
 * changed and while the form cannot be saved, a failure replaces the state words, a field's error takes the place of its help, and a
 * group says WHEN it saves.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import {
  SettingField,
  SettingFieldset,
  SettingSaveBar,
  SettingStatus,
  UnsavedChangesGuard,
  UnsavedHint,
  useAskBeforeLeaving,
} from '../../../src/compose/setting-form.tsx';
import { SettingGroup, SettingRow } from '../../../src/compose/setting-row.tsx';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const bar = (container: HTMLElement): HTMLElement => must(container.querySelector('[data-setting-savebar]'), 'the bar');
const button = (container: HTMLElement, name: string): HTMLButtonElement =>
  must(
    [...container.querySelectorAll('button')].find(candidate => candidate.textContent === name),
    `the ${name} button`,
  );
const noop = () => undefined;

describe('SettingSaveBar', () => {
  it('is drawn clean from the first paint, with Save and Discard off', async () => {
    mounted = await mount(<SettingSaveBar dirty={false} onSave={noop} onDiscard={noop} />);
    expect(bar(mounted.container).getAttribute('data-state')).toBe('clean');
    expect(mounted.container.textContent).toContain('Nothing to save');
    expect(button(mounted.container, 'Save').disabled).toBe(true);
    expect(button(mounted.container, 'Discard changes').disabled).toBe(true);
  });

  it('says unsaved, turns Save on, and sends Save and Discard presses once each', async () => {
    let saves = 0;
    let discards = 0;
    mounted = await mount(
      <SettingSaveBar dirty onSave={() => (saves += 1)} onDiscard={() => (discards += 1)} saveLabel="Save budget" />,
    );
    expect(bar(mounted.container).getAttribute('data-state')).toBe('dirty');
    expect(mounted.container.textContent).toContain('Unsaved changes');
    await interact(() => button(mounted?.container as HTMLElement, 'Save budget').click());
    await interact(() => button(mounted?.container as HTMLElement, 'Discard changes').click());
    expect([saves, discards]).toEqual([1, 1]);
  });

  it('is sticky from the first edit until clean again: unsaved, saving, failed and saved all stay in the window', async () => {
    const states: readonly [
      string,
      boolean,
      { dirty: boolean; saving?: boolean; saved?: boolean; error?: string | null },
    ][] = [
      ['clean', false, { dirty: false }],
      ['dirty', true, { dirty: true }],
      ['saving', true, { dirty: true, saving: true }],
      ['failed', true, { dirty: true, error: 'Not saved' }],
      ['saved', true, { dirty: false, saved: true }],
    ];
    for (const [state, expected, props] of states) {
      mounted = await mount(<SettingSaveBar {...props} onSave={noop} onDiscard={noop} />);
      expect(bar(mounted.container).getAttribute('data-state')).toBe(state);
      expect(bar(mounted.container).className.includes('sticky'), state).toBe(expected);
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it('keeps Save off for a form that cannot be saved as typed, while Discard stays on', async () => {
    mounted = await mount(<SettingSaveBar dirty blocked onSave={noop} onDiscard={noop} />);
    expect(button(mounted.container, 'Save').disabled).toBe(true);
    expect(button(mounted.container, 'Discard changes').disabled).toBe(false);
  });

  it('says saving and cannot be pressed twice', async () => {
    mounted = await mount(<SettingSaveBar dirty saving onSave={noop} onDiscard={noop} />);
    expect(bar(mounted.container).getAttribute('data-state')).toBe('saving');
    expect(button(mounted.container, 'Saving…').disabled).toBe(true);
    expect(button(mounted.container, 'Discard changes').disabled).toBe(true);
  });

  it('puts the sentence that says why it did not save in place of the state words, as an alert', async () => {
    mounted = await mount(<SettingSaveBar dirty error="The machine refused it." onSave={noop} onDiscard={noop} />);
    expect(bar(mounted.container).getAttribute('data-state')).toBe('failed');
    expect(mounted.container.textContent).not.toContain('Unsaved changes');
    expect(must(mounted.container.querySelector('[role=alert]'), 'the alert').textContent).toBe(
      'The machine refused it.',
    );
  });
});

describe('SettingSaveBar: a refusal with nothing unsaved can still be cleared', () => {
  it('failed and not dirty: the Discard button is on, reads Dismiss, and its press hands the page the dismissal', async () => {
    let discards = 0;
    const Page = () => {
      const [error, setError] = useState<string | null>('The machine refused it.');
      return (
        <SettingSaveBar
          dirty={false}
          error={error}
          onSave={noop}
          onDiscard={() => {
            discards += 1;
            setError(null);
          }}
        />
      );
    };
    mounted = await mount(<Page />);
    expect(bar(mounted.container).getAttribute('data-state')).toBe('failed');
    expect(button(mounted.container, 'Dismiss').disabled).toBe(false);
    expect(button(mounted.container, 'Save').disabled, 'there is nothing to save').toBe(true);
    await interact(() => button(mounted?.container as HTMLElement, 'Dismiss').click());
    expect(discards).toBe(1);
    expect(bar(mounted.container).getAttribute('data-state')).toBe('clean');
    expect(button(mounted.container, 'Discard changes').disabled).toBe(true);
  });

  it('failed AND dirty keeps the page’s own Discard words; saving keeps it off even with a refusal shown', async () => {
    mounted = await mount(<SettingSaveBar dirty error="Refused." discardLabel="Undo" onSave={noop} onDiscard={noop} />);
    expect(button(mounted.container, 'Undo').disabled).toBe(false);
    await mounted.unmount();
    mounted = await mount(<SettingSaveBar dirty={false} saving error="Refused." onSave={noop} onDiscard={noop} />);
    expect(bar(mounted.container).getAttribute('data-state')).toBe('saving');
    expect(button(mounted.container, 'Discard changes').disabled).toBe(true);
  });
});

describe('SettingField', () => {
  it('shows the error IN PLACE of the help, never both', async () => {
    mounted = await mount(
      <SettingField label="Trigger" help="Dollars per day." error="Use a number above 0.">
        {({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}
      </SettingField>,
    );
    expect(mounted.container.textContent).toContain('Use a number above 0.');
    expect(mounted.container.textContent).not.toContain('Dollars per day.');
    expect(mounted.container.querySelectorAll('[data-setting-field-note]').length).toBe(1);
  });
});

/** A "Back" the way the shell draws one: it leaves through the guard. */
function Leave({ onLeave }: { readonly onLeave: () => void }) {
  const leave = useAskBeforeLeaving();
  return (
    <button type="button" onClick={() => leave(onLeave)}>
      Back
    </button>
  );
}

describe('UnsavedChangesGuard', () => {
  it('lets a clean page leave at once, with no question', async () => {
    let left = 0;
    mounted = await mount(
      <UnsavedChangesGuard>
        <SettingSaveBar dirty={false} onSave={noop} onDiscard={noop} />
        <Leave onLeave={() => (left += 1)} />
      </UnsavedChangesGuard>,
    );
    await interact(() => button(mounted?.container as HTMLElement, 'Back').click());
    expect(left).toBe(1);
    expect(document.body.textContent).not.toContain('Leave without saving?');
  });

  it('asks before leaving a page whose Save bar is dirty; Stay stays, Leave leaves', async () => {
    let left = 0;
    mounted = await mount(
      <UnsavedChangesGuard>
        <SettingSaveBar dirty onSave={noop} onDiscard={noop} />
        <Leave onLeave={() => (left += 1)} />
      </UnsavedChangesGuard>,
    );
    await interact(() => button(mounted?.container as HTMLElement, 'Back').click());
    expect(left, 'nothing left yet').toBe(0);
    expect(document.body.textContent).toContain('Leave without saving?');
    await interact(() => button(document.body, 'Stay').click());
    expect(left, 'Stay stays').toBe(0);
    expect(document.body.textContent).not.toContain('Leave without saving?');
    await interact(() => button(mounted?.container as HTMLElement, 'Back').click());
    await interact(() => button(document.body, 'Leave').click());
    expect(left, 'Leave leaves').toBe(1);
  });

  it('forgets a form that is gone: leaving after it unmounts asks nothing', async () => {
    let left = 0;
    mounted = await mount(
      <UnsavedChangesGuard>
        <SettingSaveBar dirty onSave={noop} onDiscard={noop} />
        <Leave onLeave={() => (left += 1)} />
      </UnsavedChangesGuard>,
    );
    await mounted.render(
      <UnsavedChangesGuard>
        <Leave onLeave={() => (left += 1)} />
      </UnsavedChangesGuard>,
    );
    await interact(() => button(mounted?.container as HTMLElement, 'Back').click());
    expect(left).toBe(1);
  });

  it('is a plain pass-through outside a guard', async () => {
    let left = 0;
    mounted = await mount(
      <>
        <SettingSaveBar dirty onSave={noop} onDiscard={noop} />
        <Leave onLeave={() => (left += 1)} />
      </>,
    );
    await interact(() => button(mounted?.container as HTMLElement, 'Back').click());
    expect(left).toBe(1);
  });
});

describe('SettingFieldset', () => {
  it('turns every control in it off while a Save is in flight, and back on after', async () => {
    mounted = await mount(
      <SettingFieldset saving>
        <input aria-label="Size" />
      </SettingFieldset>,
    );
    const fieldset = must(mounted.container.querySelector('fieldset'), 'the fieldset');
    expect(fieldset.disabled).toBe(true);
    await mounted.render(
      <SettingFieldset saving={false}>
        <input aria-label="Size" />
      </SettingFieldset>,
    );
    expect(must(mounted.container.querySelector('fieldset'), 'the fieldset').disabled).toBe(false);
  });
});

describe('SettingStatus', () => {
  it('says a failure as an alert and a success as a status, in the row it sits in', async () => {
    mounted = await mount(
      <SettingGroup label="Prompts" saves="now">
        <SettingRow name="Ask">
          <SettingStatus tone="err">The machine refused it.</SettingStatus>
        </SettingRow>
      </SettingGroup>,
    );
    const alert = must(mounted.container.querySelector('[role=alert]'), 'the alert');
    expect(alert.textContent).toBe('The machine refused it.');
    expect(alert.closest('[data-setting-row]')?.getAttribute('data-setting-row')).toBe('Ask');
    await mounted.render(<SettingStatus tone="ok">Ask: now on.</SettingStatus>);
    expect(must(mounted.container.querySelector('[role=status]'), 'the status').textContent).toBe('Ask: now on.');
  });
});

/** What a reload or a closed tab does: the browser asks only when the event is cancelled. */
const unload = (): BeforeUnloadEvent => {
  const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
  window.dispatchEvent(event);
  return event;
};

describe('UnsavedHint and the reload prompt', () => {
  it('says "Unsaved changes" only while dirty, and asks the browser before a reload only then', async () => {
    mounted = await mount(
      <UnsavedChangesGuard>
        <UnsavedHint dirty />
      </UnsavedChangesGuard>,
    );
    expect(mounted.container.textContent).toContain('Unsaved changes');
    expect(unload().defaultPrevented, 'a dirty page asks before a reload').toBe(true);
    await mounted.render(
      <UnsavedChangesGuard>
        <UnsavedHint dirty={false} />
      </UnsavedChangesGuard>,
    );
    expect(mounted.container.textContent).not.toContain('Unsaved changes');
    expect(unload().defaultPrevented, 'a clean page never asks').toBe(false);
  });

  it('a Save bar page asks before a reload too, and stops asking once the form is clean', async () => {
    mounted = await mount(
      <UnsavedChangesGuard>
        <SettingSaveBar dirty onSave={noop} onDiscard={noop} />
      </UnsavedChangesGuard>,
    );
    expect(unload().defaultPrevented).toBe(true);
    await mounted.render(
      <UnsavedChangesGuard>
        <SettingSaveBar dirty={false} onSave={noop} onDiscard={noop} />
      </UnsavedChangesGuard>,
    );
    expect(unload().defaultPrevented).toBe(false);
  });

  it('asks before leaving through a hint, and Stay keeps the edit', async () => {
    let left = 0;
    mounted = await mount(
      <UnsavedChangesGuard>
        <UnsavedHint dirty />
        <Leave onLeave={() => (left += 1)} />
      </UnsavedChangesGuard>,
    );
    await interact(() => button(mounted?.container as HTMLElement, 'Back').click());
    expect(document.body.textContent).toContain('Leave without saving?');
    await interact(() => button(document.body, 'Stay').click());
    expect(left).toBe(0);
  });
});
