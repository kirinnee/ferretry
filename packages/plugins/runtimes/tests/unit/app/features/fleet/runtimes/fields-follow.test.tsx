/** A name and a first pick are the machine's words of now until the person types or picks: an answer that comes later is taken over. */
import { afterEach, expect, it } from 'bun:test';
import { useState } from 'react';
import { RemoveRuntimeDialog } from '../../../../../../app/features/fleet/runtimes/runtime-actions.tsx';
import { RenameInPlace } from '../../../../../../app/features/fleet/runtimes/rename-in-place.tsx';
import type { RuntimeView, RuntimeWords } from '../../../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../../../../support/dom.ts';
import { machine, runtime } from '../account-support.ts';

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const changes = {
  authority: { kind: 'open' },
  busy: false,
  refusal: null,
  clear: () => undefined,
  apply: async () => ({ kind: 'refused' }),
  stage: async () => ({ kind: 'refused', sentence: '' }),
} as never;
const wordsOf = (name: string): ReadonlyMap<string, RuntimeWords> =>
  new Map([['claude-work', { name } as RuntimeWords]]);

it('a runtime given another name elsewhere shows that one in the field, until somebody types', async () => {
  let change = (_next: string): void => undefined;
  function Held() {
    const [label, setLabel] = useState('Old name');
    change = setLabel;
    return (
      <RenameInPlace
        changes={changes}
        onClose={() => undefined}
        onRenamed={() => undefined}
        stored="claude-work"
        words={wordsOf(label)}
      />
    );
  }
  view = await mount(<Held />);
  const field = must(view.container.querySelector<HTMLInputElement>('[data-runtime-rename-input]'), 'the field');
  expect(field.value).toBe('Old name');
  await interact(() => change('New name'));
  expect(field.value).toBe('New name');
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'Mine');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await interact(() => change('Third name'));
  expect(field.value).toBe('Mine');
});

it('a new default offered by itself is one that is still there', async () => {
  const own = runtime({ name: 'claude-default' });
  let change = (_next: readonly RuntimeView[]): void => undefined;
  function Held() {
    const [others, setOthers] = useState<readonly RuntimeView[]>([runtime({ name: 'claude-gone' })]);
    change = setOthers;
    return (
      <RemoveRuntimeDialog
        changes={changes}
        machine={machine()}
        machineName="studio-mac"
        onClose={() => undefined}
        onMachineChanged={() => undefined}
        onRemoved={() => undefined}
        runtime={own}
        runtimes={[own, ...others]}
        words={new Map()}
      />
    );
  }
  view = await mount(<Held />);
  const press = () =>
    must(document.querySelector('[data-runtime-dialog] [data-change-submit]'), 'the press').textContent;
  expect(press()).toBe('Make claude-gone the default');
  await interact(() => change([runtime({ name: 'claude-here' })]));
  expect(press()).toBe('Make claude-here the default');
});
