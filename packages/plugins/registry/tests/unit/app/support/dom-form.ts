import { ensureDom, interact, must } from '@ferretry/app/testing';

/** A file that reads the document before it mounts anything needs the DOM at import. */
ensureDom();

/** Types into a controlled React input the way a keyboard does: through the native setter, then `input`. */
export const typeInto = async (
  element: Element | null,
  value: string,
  kind: 'input' | 'textarea' = 'input',
): Promise<void> => {
  const input = must(element, 'an input') as HTMLInputElement;
  const proto = kind === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await interact(() => {
    const setter = must(Object.getOwnPropertyDescriptor(proto, 'value')?.set, 'a value setter');
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

export const click = async (element: Element | null): Promise<void> => {
  const target = must(element, 'a clickable') as HTMLElement;
  await interact(() => target.click());
};

export const byText = (root: ParentNode, selector: string, text: string): HTMLElement =>
  must(
    [...root.querySelectorAll<HTMLElement>(selector)].find(node => node.textContent?.includes(text)),
    `${selector} containing "${text}"`,
  );

/** The real timer, read before any test puts the page on a manual clock. */
const realTimeout = globalThis.setTimeout;
/** Lets a settled promise chain (a fake client's answer, then state updates) run inside `act`. */
export const settle = async (): Promise<void> => {
  await interact(async () => {
    await new Promise(resolve => realTimeout(resolve, 0));
  });
};
