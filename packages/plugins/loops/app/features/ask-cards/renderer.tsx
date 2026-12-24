/**
 * `ask:loops`, the thin renderer: the Agenda hands it the ask (raiser `loops`), it picks the card from the raise key and draws
 * it. The key is DATA: the card then reads the live watch or task, never the item's words. A key that names no card draws
 * nothing, so the item keeps its own words and buttons.
 */
import type { PluginClient, RendererProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { loopsAskCardOf } from '../../../contract/ask-keys.ts';
import { HeldCard } from './held-card.tsx';
import { WatchCard } from './watch-card.tsx';
import { MoneyCard } from './money-card.tsx';

/** The raise key out of what the Agenda handed over (`RendererValue.raiseKey`), or `undefined` for anything else. */
const raiseKeyOf = (value: unknown): string | undefined => {
  const key = (value as { readonly raiseKey?: unknown } | null)?.raiseKey;
  return typeof key === 'string' ? key : undefined;
};

export function loopsAskRenderer(
  client: Pick<PluginClient, 'call'>,
  options: { readonly watchApprovalOn?: boolean } = {},
) {
  return function LoopsAsk({ value }: RendererProps): ReactNode {
    const card = loopsAskCardOf(raiseKeyOf(value));
    if (card === undefined) return null;
    if (card.kind === 'money') {
      const stored = value as { readonly ask?: unknown; readonly why?: unknown; readonly context?: unknown } | null;
      return (
        <MoneyCard
          client={client}
          stopKey={card.key}
          key={card.key}
          stored={{
            ...(typeof stored?.ask === 'string' ? { ask: stored.ask } : {}),
            ...(typeof stored?.why === 'string' ? { why: stored.why } : {}),
            ...(typeof stored?.context === 'string' ? { context: stored.context } : {}),
          }}
        />
      );
    }
    // Keyed by the whole card so a different watch or hold is a fresh card with fresh typed words.
    return card.kind === 'watch' ? (
      <WatchCard approvalOn={options.watchApprovalOn} card={card} client={client} key={`${card.task}:${card.digest}`} />
    ) : (
      <HeldCard card={card} client={client} key={card.hold} />
    );
  };
}
