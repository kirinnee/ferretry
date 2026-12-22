import { DataViewSwitch } from '@ferretry/app/ui';
import { interact, mount } from '@ferretry/app/testing';

/** Shows the cost in Practical, hands over `cool()`, and always leaves the device on Practical again. */
export const withView = async (
  node: React.ReactNode,
  run: (page: { container: HTMLElement; cool: () => Promise<void> }) => Promise<void>,
) => {
  const view = await mount(
    <>
      <DataViewSwitch />
      {node}
    </>,
  );
  const choose = (segment: string) =>
    interact(() => (view.container.querySelector(`[data-segment="${segment}"]`) as HTMLElement).click());
  try {
    await run({ container: view.container, cool: () => choose('cool') });
  } finally {
    await choose('practical');
    await view.unmount();
  }
};

export const cell = (container: HTMLElement, group: string, name: string): string =>
  container.querySelector(`[data-command-row="${group}"] [data-cell="${name}"]`)?.textContent ?? '';
export const rowOrder = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-command-row]')].map(row => row.getAttribute('data-command-row') ?? '');
