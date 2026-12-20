/**
 * The Replies control on a runtime's page (docs/reply-streaming.md): two cards, Live and Normal, for a harness whose protocol is
 * measured to stream and that has a normal route to fall back to; for every other harness ONE plain line saying why there is
 * nothing to switch. Built from the app's shared pieces only (`ChoiceCards`, `kt-panel`): no new component.
 */

import { ChoiceCards, daemonHomeHref } from '@ferretry/app';
import { useState } from 'react';
import type { RuntimeView } from '../../../../contract/index.ts';
import type { AccountChanges } from '../shell/apply-change-panel.tsx';
import { currentDaemon, followInApp } from '../shell/machine-route.ts';
import { REPLIES_NOTE, type RepliesChoice, repliesChange, repliesControl } from './replies-model.ts';

export function RepliesSection({
  runtime,
  online,
  changes,
  reload,
}: {
  readonly runtime: RuntimeView;
  readonly online: boolean;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
}) {
  const control = repliesControl(runtime);
  const [failed, setFailed] = useState<string | null>(null);
  if (control.kind === 'none' || runtime.channel === undefined) return null;
  const { channel } = runtime;
  if (control.kind === 'line')
    return (
      <p className="kt-panel m-0 p-panel text-cell leading-base text-muted" data-runtime-replies-line="">
        {control.line}
      </p>
    );
  const pick = async (next: string): Promise<void> => {
    setFailed(null);
    const result = await changes.apply(repliesChange(runtime, channel, next as RepliesChoice));
    if (result.kind !== 'applied') {
      setFailed(result.sentence);
      return;
    }
    await reload();
  };
  const daemon = currentDaemon();
  return (
    <div className="flex flex-col gap-2" data-runtime-replies="">
      <ChoiceCards
        label="Replies"
        value={control.value}
        disabled={!online || changes.busy}
        onChange={next => void pick(next)}
        options={control.cards.map(card => ({
          id: card.id,
          title: card.title,
          line: card.line,
          disabled: card.disabled,
        }))}
      />
      {control.liveHeld === undefined || daemon === null ? null : (
        <a
          href={`${daemonHomeHref(daemon)}/settings`}
          onClick={followInApp}
          className="w-fit text-cell font-semibold text-accent underline"
          data-runtime-replies-settings=""
        >
          Open Settings
        </a>
      )}
      {control.condition === undefined ? null : (
        <p className="m-0 text-cell leading-base text-muted" data-runtime-replies-condition="">
          {control.condition}
        </p>
      )}
      {runtime.channel.why === undefined ? null : (
        <p className="m-0 text-cell leading-base text-warn" data-runtime-replies-why="">
          {runtime.channel.why}
        </p>
      )}
      {failed === null ? null : (
        <p role="status" className="m-0 text-meta leading-base text-err" data-runtime-replies-failed="">
          {failed}
        </p>
      )}
      <p className="m-0 text-meta leading-base text-muted" data-runtime-replies-note="">
        {REPLIES_NOTE}
      </p>
    </div>
  );
}
