/**
 * "Ferretry isn't on that computer yet": the ONE place the Connect page teaches an install (onboarding O4).
 *
 * It replaces the chooser, the install stage, the start-daemon stage and the open-from-terminal stage. It is closed by
 * default, because the person who has Ferretry running already (the usual case) needs none of it. Open, it is three
 * copyable commands in the order they are run on the OTHER computer: install, start, pair. The page cannot see that
 * terminal, so nothing here claims a check it did not make.
 */
import { useState } from 'react';

import type { ClipboardWriter } from '@ferretry/app/ui';

import { CommandBlock } from '../../components/command-block.tsx';
import {
  DAEMON_START_COMMAND,
  type InstallChannelId,
  installChannel,
  installChannels,
  PAIR_COMMAND,
  VERIFY_COMMAND,
} from '../../lib/install-facts.ts';

const CHOICE =
  'min-h-[44px] rounded-control border px-2 text-meta focus-visible:outline-focus focus-visible:outline-offset-focus';
const CHOICE_TONE = {
  on: 'border-accent bg-accent-soft font-semibold text-fg',
  off: 'border-border bg-surface-2 text-muted',
} as const;

export interface InstallDisclosureProps {
  readonly write: ClipboardWriter;
  /** The route to show first, guessed from the browser; every other stays one tap away. */
  readonly channel: InstallChannelId;
  /** This build's version, which the script route needs; without it that route is not offered. */
  readonly version?: string | undefined;
}

export function InstallDisclosure({ write, channel, version }: InstallDisclosureProps) {
  const [selected, setSelected] = useState<InstallChannelId>(channel);
  const options = installChannels(version);
  const chosen = installChannel(selected, version) ?? options[0];
  if (chosen === undefined) return null;
  return (
    <details className="min-w-0 rounded-control border border-border bg-surface-2 px-3 py-1" data-pair-install="">
      <summary className="min-h-[44px] cursor-pointer py-2 text-ui text-fg focus-visible:outline-focus focus-visible:outline-offset-focus">
        Ferretry isn&apos;t on that computer yet
      </summary>
      <div className="flex min-w-0 flex-col gap-3 pb-3">
        <p className="m-0 text-meta font-semibold text-fg">1. Install it there</p>
        <div role="toolbar" aria-label="Install method" className="grid grid-cols-2 gap-1 sm:grid-cols-4">
          {options.map(option => (
            <button
              key={option.id}
              type="button"
              className={`${CHOICE} ${option.id === chosen.id ? CHOICE_TONE.on : CHOICE_TONE.off} ${
                option.fallback === undefined ? '' : 'col-span-2 sm:col-span-4'
              }`}
              aria-pressed={option.id === chosen.id}
              onClick={() => setSelected(option.id)}
              data-pair-install-channel={option.id}
            >
              {option.label}
            </button>
          ))}
        </div>
        <CommandBlock command={chosen.command} copyLabel="Copy install command" write={write} />
        <p className="m-0 text-meta text-muted">
          Check it landed with <code className="font-mono text-fg">{VERIFY_COMMAND}</code>.
        </p>
        <p className="m-0 text-meta font-semibold text-fg">2. Start it</p>
        <CommandBlock command={DAEMON_START_COMMAND} copyLabel="Copy start command" write={write} />
        <p className="m-0 text-meta font-semibold text-fg">3. Pair</p>
        <CommandBlock command={PAIR_COMMAND} copyLabel="Copy pair command" write={write} />
        <p className="m-0 text-meta text-muted">
          It prints a QR code and a link. Scan the code, or paste the link above.
        </p>
      </div>
    </details>
  );
}
