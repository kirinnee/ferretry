/** Draw a Loops screen with a scripted client, read what it says, press its buttons: no DOM, no network. */
import { render, run, runAsync, settleUntil } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { loopsRuntimeOf } from '../../app/lib/loops-runtime.ts';
import { scriptedClient } from './app-fixtures.ts';

type Json = string | number | null | { readonly children?: readonly Json[] | null } | readonly Json[];

const isRaw = (node: Json): boolean => typeof node === 'string' || typeof node === 'number';

/** Text children that sit side by side in one element read as one run (`Loading` `loops` `…`); elements are separated by a space. */
const textOf = (node: Json): string => {
  if (node === null) return '';
  if (isRaw(node)) return String(node);
  if (Array.isArray(node))
    return node.reduce<string>((text, child, index) => {
      const next = textOf(child);
      const joined = index === 0 ? '' : isRaw(child) && isRaw(node[index - 1] as Json) ? '' : ' ';
      return text + joined + next;
    }, '');
  return textOf(((node as { children?: readonly Json[] | null }).children ?? []) as Json);
};

export interface Page {
  readonly r: ReactTestRenderer;
  /** Everything the screen says, as one string. */
  text(): string;
  /** Waits until the screen says `what`. */
  until(what: string): Promise<void>;
  /** Waits for the event loop to go quiet a few turns. */
  settle(): Promise<void>;
  button(label: string): ReactTestInstance;
  press(label: string): Promise<void>;
  type(label: string, value: string): void;
  /** Chooses `value` in the select box named `label`. */
  pick(label: string, value: string): void;
  field(label: string): ReactTestInstance;
}

export const draw = (element: ReactElement): Page => {
  const r = render(element);
  const text = (): string => textOf(r.toJSON() as Json);
  const flush = async (): Promise<void> => {
    await runAsync(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
  };
  const buttonsOf = (label: string) => {
    const all = r.root.findAll(node => node.type === 'button');
    const exact = all.filter(node => textOf(node.children as unknown as Json[]).trim() === label);
    return exact.length > 0 ? exact : all.filter(node => textOf(node.children as unknown as Json[]).includes(label));
  };
  const fieldsOf = (label: string) =>
    r.root.findAll(
      node =>
        (node.type === 'input' || node.type === 'textarea') &&
        (node.props['aria-label'] === label ||
          (node.parent?.type === 'label' && textOf(node.parent.children as unknown as Json[]).includes(label))),
    );
  const page: Page = {
    r,
    text,
    until: what =>
      settleUntil(
        () => text().includes(what),
        () => `"${what}" — the screen says: ${text()}`,
        runAsync,
      ),
    settle: async () => {
      for (let turn = 0; turn < 5; turn += 1) await flush();
    },
    button: label => {
      const found = buttonsOf(label);
      if (found.length === 0) throw new Error(`no button "${label}" — the screen says: ${text()}`);
      return found[0] as ReactTestInstance;
    },
    press: async label => {
      const button = page.button(label);
      await runAsync(async () => {
        (button.props.onClick as () => unknown)();
      });
    },
    field: label => {
      const found = fieldsOf(label);
      if (found.length === 0) throw new Error(`no field "${label}"`);
      return found[0] as ReactTestInstance;
    },
    pick: (label, value) => {
      const box = r.root.findAll(
        node =>
          node.props.label === label && typeof node.props.onChange === 'function' && Array.isArray(node.props.options),
      )[0];
      if (box === undefined) throw new Error(`no select box "${label}"`);
      run(() => {
        (box.props.onChange as (next: string) => void)(value);
      });
    },
    type: (label, value) => {
      const field = page.field(label);
      run(() => {
        (field.props.onChange as (event: unknown) => void)({ target: { value } });
      });
    },
  };
  return page;
};

/** A runtime over a scripted client; `calls` is every route the screens asked. */
export const runtimeFor = (answers: Parameters<typeof scriptedClient>[0]) => {
  const scripted = scriptedClient(answers);
  return { runtime: loopsRuntimeOf(scripted.client), calls: scripted.calls };
};

/** A promise a test resolves by hand: the daemon "has not answered yet". */
export const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
};
