/** Driving the app's `SelectBox` in a unit test: a combobox button whose list opens in the document body; a pick is a click on an option. */
import { interact, must } from '@ferretry/app/testing';

const triggerOf = (host: Element): HTMLElement =>
  host.getAttribute('role') === 'combobox'
    ? (host as HTMLElement)
    : must(host.querySelector<HTMLElement>('[role="combobox"]'), 'the select box');

const labelOf = (option: Element): string => option.querySelector('[data-label]')?.textContent ?? '';
const optionsOpen = (): readonly HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

/** Opens the box and clicks the option that says `label`. */
export const choose = async (host: Element, label: string): Promise<void> => {
  const trigger = triggerOf(host);
  if (trigger.getAttribute('aria-expanded') !== 'true') await interact(() => trigger.click());
  const option = must(
    optionsOpen().find(candidate => labelOf(candidate) === label),
    `the option “${label}”`,
  );
  await interact(() => option.click());
};
