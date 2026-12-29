/**
 * `ask:loops`, the thin renderer: the Agenda hands it the ask (raiser `loops`), it picks the card from the raise key and draws
 * it. The key is DATA: the card then reads the live watch or task, never the item's words. A key that names no card draws
 * nothing, so the item keeps its own words and buttons.
 */
import type { PluginClient, RendererProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { loopsAskCardOf } from '../../../contract/ask-keys.ts';
import { watchNameOf } from '../../lib/ask-words.ts';
import { AloneCard } from './alone-card.tsx';
import { HeldCard } from './held-card.tsx';
import { WatchCard } from './watch-card.tsx';

/** One text out of what the Agenda handed over (`RendererValue`), or `undefined` for anything else. */
const textOf = (value: unknown, name: 'raiseKey' | 'subject'): string | undefined => {
  const text = (value as Readonly<Record<string, unknown>> | null)?.[name];
  return typeof text === 'string' ? text : undefined;
};

export function loopsAskRenderer(client: Pick<PluginClient, 'call'>) {
  return function LoopsAsk({ value }: RendererProps): ReactNode {
    const card = loopsAskCardOf(textOf(value, 'raiseKey'));
    if (card === undefined) return null;
    // Keyed by the whole card so a different watch or hold is a fresh card with fresh typed words.
    if (card.kind === 'alone')
      return (
        <AloneCard
          card={card}
          client={client}
          key={`${card.task}:g${String(card.generation)}`}
          name={watchNameOf(textOf(value, 'subject'))}
        />
      );
    return card.kind === 'watch' ? (
      <WatchCard
        card={card}
        client={client}
        key={`${card.task}:${card.digest}`}
        name={watchNameOf(textOf(value, 'subject'))}
      />
    ) : (
      <HeldCard card={card} client={client} key={card.hold} />
    );
  };
}
