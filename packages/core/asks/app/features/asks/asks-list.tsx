/**
 * THE LIST BOTH VIEWS DRAW: what `useAsks` read, as cards, or the one sentence that says why there are none. A read the
 * daemon wanted the passkey step-up for is the shared "Confirm it's you" button, never a blank or a spinner.
 */
import { SurePresses } from '@ferretry/app';
import { ConfirmToSee, Loading } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import type { WaitingAsk } from './asks-model.ts';
import { AskCard } from './ask-card.tsx';
import type { AsksView } from './use-asks.ts';

export interface AsksListProps {
  readonly view: AsksView;
  readonly asks: (ready: readonly WaitingAsk[]) => readonly WaitingAsk[];
  /** What a card says about its ferret above the question (the list across ferrets names each). */
  readonly ferretLink?: (ask: WaitingAsk) => ReactNode;
  /** Said when nothing waits. */
  readonly empty: string;
}

export function AsksList({ view, asks, ferretLink, empty }: AsksListProps) {
  const { read } = view;
  if (read.status === 'loading') return <Loading kind="page" compact label="Reading your asks" />;
  if (read.status === 'confirm')
    return (
      <ConfirmToSee
        line="This machine asks for your passkey before it shows what is waiting on you."
        onConfirm={() => view.refresh(true)}
      />
    );
  if (read.status === 'failed')
    return (
      <p className="m-0 min-w-0 break-words text-cell leading-base text-err" role="alert">
        Could not read your asks: {read.message}
      </p>
    );
  const shown = asks(read.asks);
  return (
    <SurePresses className="flex flex-col gap-3" data-asks-list="">
      {shown.length === 0 ? (
        <p className="m-0 min-w-0 text-cell leading-base text-muted" data-asks-empty="">
          {empty}
        </p>
      ) : (
        shown.map(ask => (
          <AskCard
            answer={view.answer}
            readParts={view.parts}
            ask={ask}
            key={`${ask.ferret.id}/${ask.item.id}`}
            {...(ferretLink === undefined ? {} : { ferretLink: ferretLink(ask) })}
          />
        ))
      )}
      {read.unread.length === 0 ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" data-asks-unread="" role="alert">
          Some asks could not be read — {read.unread.join('; ')}
        </p>
      )}
    </SurePresses>
  );
}
