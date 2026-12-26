/**
 * THE TOPIC PAGE MOUNTED: the shell's real router over happy-dom's history, and the few helpers a suite needs to draw a view, click
 * and let every pending promise step. The daemon behind it is scripted in `topic-world.ts`.
 */

import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { ComponentProps, ReactNode } from 'react';

/** The shell's real router under a view. */
export const Shell = ({
  children,
  screens,
}: {
  readonly children: ReactNode;
  readonly screens?: ComponentProps<typeof RouterProvider>['screens'];
}) => <RouterProvider screens={screens}>{children}</RouterProvider>;

/** Where the page is, as the address bar says it. */
export const goTo = (path: string): void => window.history.pushState(null, '', path);
export const here = (): string => `${window.location.pathname}${window.location.search}`;

/** The screens a machine with Agenda and Topics declares, as the shell's route table reads them. */
export const TOPIC_SCREENS = [
  { plugin: 'agenda', id: 'agenda', path: 'agenda', label: 'Agenda' },
  { plugin: 'agenda', id: 'agenda-ask', path: 'agenda/:ferret/:ask', label: 'Ask' },
  { plugin: 'topics', id: 'topic', path: 'topic/:topic', label: 'Topic' },
  { plugin: 'topics', id: 'topics', path: 'topics', label: 'Topics' },
];

/** Lets every pending promise step and the effects it caused run. */
export const spin = async (turns = 10): Promise<void> => {
  for (let turn = 0; turn < turns; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
};

export const mountShell = async (
  view: ReactNode,
  screens?: ComponentProps<typeof Shell>['screens'],
): Promise<Mounted> => {
  const mounted = await mount(<Shell screens={screens}>{view}</Shell>);
  await spin();
  return mounted;
};

/** Clicks the first element matching `selector` (or the button whose text is exactly `text`). */
export const click = async (root: ParentNode, find: string | { readonly text: string }): Promise<void> => {
  const target =
    typeof find === 'string'
      ? root.querySelector<HTMLElement>(find)
      : [...root.querySelectorAll<HTMLElement>('button')].find(b => b.textContent?.trim() === find.text);
  if (target === null || target === undefined) throw new Error(`nothing to click: ${JSON.stringify(find)}`);
  await interact(() => target.click());
  await spin();
};
