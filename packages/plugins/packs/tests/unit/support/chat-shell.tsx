import { PUSH_TAP_SCREENS, ScreenHrefProvider, routeTable } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing';
import type { ReactNode } from 'react';

/**
 * The shell as a panel meets it: the REAL router and route table, built from the screens the shell registers for a push tap
 * (`PUSH_TAP_SCREENS`: Conversation's `chat` is `ferrets/:ferret/chat`). What a press opens is parsed back through the same table,
 * so an address the app does not register fails a test. `screens: false` is a shell with no page for a ferret.
 */
export const chatRoutes = routeTable(PUSH_TAP_SCREENS);
const hrefOf = (daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) => {
  const ref = PUSH_TAP_SCREENS.find(candidate => candidate.plugin === plugin && candidate.id === screen);
  return ref === undefined ? undefined : chatRoutes.href(ref, params, daemon);
};

export const ChatShell = ({
  children,
  screens = true,
}: {
  readonly children: ReactNode;
  readonly screens?: boolean;
}) => (
  <RouterProvider screens={PUSH_TAP_SCREENS}>
    <ScreenHrefProvider href={screens ? hrefOf : () => undefined}>{children}</ScreenHrefProvider>
  </RouterProvider>
);
