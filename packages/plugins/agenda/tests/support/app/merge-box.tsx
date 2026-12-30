/** A question of a waiting merge as Git accounts writes it, and a shell in which Pull requests draws its merge box: a stand-in that only notes what it was given. */
import { useLinkPlace } from '@ferretry/app';
import { MERGE_QUESTION_KEY, pullMark } from '@ferretry/core-asks/contract/v2';
import type { ReactNode } from 'react';

export const MERGE_KEY = `${MERGE_QUESTION_KEY}${pullMark('octo/demo', 7)}x:once`;
/** As Git accounts writes it (`merge-consent/resolver.ts`). */
export const MERGE_WHY = [
  '“Sort the baskets” in octo/demo#7. Only this one merge goes through.',
  '- Pull request: octo/demo#7',
  '- Ferret: `ferret-1`',
  '- Title: “Sort the baskets”',
].join('\n');

export interface Drawn {
  readonly repo: string;
  readonly number: number;
  readonly onStands: (stands: boolean, tells?: boolean, stand?: string) => void;
  /** Only where the page draws the button. */
  readonly onAct?: (
    act:
      | { readonly does: string; readonly label: string; readonly held: boolean; readonly press: () => void }
      | undefined,
  ) => void;
}

/** Whose words the box stands in: with nobody, Pull requests does not know the project and draws no pull request. */
function ProbeBox({ value }: { readonly value: Drawn }): ReactNode {
  const place = useLinkPlace();
  return (
    <div
      data-probe-merge-card={`${value.repo}#${value.number}`}
      data-probe-place={place !== null && 'ferret' in place ? place.ferret : undefined}
    />
  );
}

/** `from`: the plugin that offers the box. */
export const shellWithCard = (drawn: Drawn[], blocked = false, from = 'pulls') =>
  ({
    runtime: {
      surfaces: [{ id: from, manifest: { ui: { renderers: [{ key: 'reference:%merge' }] } } }],
      uiHidden: () => false,
      appHook: (): unknown => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => (blocked ? 'Pull requests is off' : undefined),
      pluginOff: () => false,
      partClosed: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({
        kind: 'ready',
        renderers: {
          'reference:%merge': ({ value }: { readonly value: Drawn }): ReactNode => {
            drawn.push(value);
            return <ProbeBox value={value} />;
          },
        },
      }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: { panels: () => [] },
  }) as never;
