/**
 * THE FOUR STEPS OF `/start`, one question on the screen at a time, in the app's own step frame and progress bar.
 *
 * No colour, font or size of its own: the frame, the cards, the command block and the quiet buttons take the theme. The page cannot see the
 * other computer's terminal, so nothing here claims a check it did not make: the way on is the person's own press ("I've run it").
 * What is said about the installer is what `scripts/release/install.sh` and INSTALLATION.md say; a sentence they do not carry is not here.
 */
import { ChoiceCards, SettingSwitch, type StepPageBack, StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { Button, type ClipboardWriter } from '@ferretry/app/ui';
import { type ComputerId, type InstallPlan, installPlan, START_COMMAND } from '@ferretry/std';
import { type ReactNode, useId, useState } from 'react';
import { CommandBlock } from '../../components/command-block.tsx';
import type { DeviceKind } from '../../lib/device-kind.ts';
import { PAIR_COMMAND } from '../../lib/install-facts.ts';

/** What a person calls each computer: the card's title and, in a sentence, "your <name>". */
const COMPUTER_CARDS: readonly { readonly id: ComputerId; readonly title: string; readonly line?: string }[] = [
  { id: 'mac', title: 'Mac', line: 'Apple chip, M1 or newer' },
  { id: 'debian', title: 'Ubuntu or Debian' },
  { id: 'fedora', title: 'Fedora' },
  { id: 'linux', title: 'Another Linux' },
];

/** The chosen kind, said as a person says it. */
const YOUR_COMPUTER: Readonly<Record<ComputerId, string>> = {
  mac: 'your Mac',
  debian: 'your Ubuntu or Debian computer',
  fedora: 'your Fedora computer',
  linux: 'your Linux computer',
};
const yourComputer = (computer: ComputerId): string => YOUR_COMPUTER[computer];

interface Trouble {
  readonly question: string;
  readonly answer: ReactNode;
}

/** ONE closed disclosure of at most four short entries, in the step where it belongs. */
export function Troubleshooting({ entries }: { readonly entries: readonly Trouble[] }) {
  if (entries.length === 0) return null;
  return (
    <details className="min-w-0 rounded-control border border-border bg-surface-2 px-3 py-1" data-start-trouble="">
      <summary className="min-h-[44px] cursor-pointer py-2 text-ui text-fg focus-visible:outline-focus focus-visible:outline-offset-focus">
        Something wrong?
      </summary>
      <ul className="m-0 flex list-none flex-col gap-3 p-0 pb-3">
        {entries.slice(0, 4).map(entry => (
          <li key={entry.question} className="flex min-w-0 flex-col gap-1">
            <p className="m-0 text-meta font-semibold text-fg">{entry.question}</p>
            <div className="m-0 text-meta leading-base text-muted">{entry.answer}</div>
          </li>
        ))}
      </ul>
    </details>
  );
}

const code = (text: string): ReactNode => <code className="font-mono text-fg">{text}</code>;

/**
 * The install step's entries (at most four); each is from INSTALLATION.md or the installer's own words. The program that fetches the
 * installer comes first, and only where the line IS the script: Ubuntu or Debian fetch with wget, the others with curl. The Mac's
 * quarantine entry is only for the script too, since the cask clears it by itself. A Nix line needs neither.
 */
const installTrouble = (computer: ComputerId, plan: InstallPlan): readonly Trouble[] => [
  ...(!plan.install.includes('install.sh')
    ? []
    : computer === 'debian'
      ? [
          {
            question: 'wget: command not found',
            answer: <>Run {code('sudo apt install wget')}, then paste the line again.</>,
          },
        ]
      : [
          {
            question: 'curl: command not found',
            answer: <>Install curl with your package manager, then paste the line again.</>,
          },
        ]),
  {
    question: 'fy: command not found',
    answer: (
      <>The installer says when its folder is not on your PATH and how to add it. Open a new terminal after that.</>
    ),
  },
  ...(computer === 'mac' && plan.install.includes('install.sh')
    ? [
        {
          question: 'Your Mac says it cannot open fy',
          answer: <>Run {code('xattr -d com.apple.quarantine "$(command -v fy)"')} once.</>,
        },
      ]
    : []),
  {
    question: 'It asks for a password',
    answer: <>That is your computer&apos;s own. Ferretry never sees it.</>,
  },
];

export const pairTrouble: readonly Trouble[] = [
  {
    question: 'The code has run out',
    answer: <>It works for 2 minutes and once. Run {code(PAIR_COMMAND)} on that computer for a new one.</>,
  },
  { question: 'Nothing happens after the scan', answer: <>Is that computer on and online?</> },
];

interface StepProps {
  readonly progress: StepProgressProps;
  readonly back?: StepPageBack;
}

/**
 * "I use Nix": ONE row no taller than a card, on the cards' own surface and border, the switch at the row's right edge. Not a `SettingRow`:
 * that lays its control out at 40 % of the row and draws on the page's surface, which read as a second kind of thing under the cards.
 */
function NixRow({ nix, onNix }: { readonly nix: boolean; readonly onNix: (next: boolean) => void }) {
  const labelId = useId();
  return (
    <div
      className="flex min-h-[44px] min-w-0 items-center justify-between gap-3 rounded-panel border border-border-strong bg-surface-2 pl-panel pr-2"
      data-start-nix=""
    >
      <span id={labelId} className="text-ui font-semibold text-fg">
        I use Nix
      </span>
      <SettingSwitch checked={nix} onChange={onNix} labelledBy={labelId} />
    </div>
  );
}

export interface ComputerStepProps extends StepProps {
  readonly computer: ComputerId;
  readonly nix: boolean;
  readonly onComputer: (next: ComputerId) => void;
  readonly onNix: (next: boolean) => void;
  readonly onNext: () => void;
}

/** Step 1. The guessed computer is chosen already; "I use Nix" is small, under the cards; Windows is one quiet line. */
export function ComputerStep({ progress, back, computer, nix, onComputer, onNix, onNext }: ComputerStepProps) {
  return (
    <StepPageFrame
      page="start-computer"
      title="Which computer will Ferretry run on?"
      line="Your AI tools run there. It does not have to be this one."
      pose="sit"
      progress={progress}
      {...(back === undefined ? {} : { back })}
      next={{ label: 'Next', onClick: onNext }}
      settle={false}
    >
      <div className="flex min-w-0 flex-col gap-3">
        {/* The words of a card with one line stand in the middle of its height; the rule is this page's own, the shared cards are untouched. */}
        <div className="min-w-0 [&_.fy-cc__card]:justify-center" data-start-cards="">
          <ChoiceCards
            label="Computer"
            value={computer}
            onChange={next => onComputer(next as ComputerId)}
            options={COMPUTER_CARDS.map(card => ({
              id: card.id,
              title: card.title,
              ...(card.line === undefined ? {} : { line: card.line }),
            }))}
          />
        </div>
        <NixRow nix={nix} onNix={onNix} />
        <p className="m-0 text-meta text-muted">Windows: Ferretry does not run there yet.</p>
      </div>
    </StepPageFrame>
  );
}

export interface InstallStepProps extends StepProps {
  readonly computer: ComputerId;
  readonly nix: boolean;
  readonly tag: string | undefined;
  /** What this browser is: a phone cannot hand a line to the other computer, so it shows the short address instead. */
  readonly device: DeviceKind;
  /** The short address to open on the other computer: this page's own host and /start. */
  readonly address: string;
  readonly write: ClipboardWriter;
  /** The phone's own Share, or `undefined` where there is none (what would be shared is then copied). */
  readonly share: ShareHandOver | undefined;
  /** True only when this device really kept the step (storage that took the write): the page says so, and only then. */
  readonly keepsStep?: boolean;
  readonly onNext: () => void;
}

/** What a phone's Share is handed: a link, or plain text, never both. */
export type SharePayload = { readonly url: string } | { readonly text: string };
export type ShareHandOver = (payload: SharePayload) => void;

interface HandOverProps {
  readonly what: 'address' | 'line';
  /** "the address" / "the line": the button reads "Share the line" or "Copy the line". */
  readonly label: string;
  readonly payload: SharePayload;
  readonly copyText: string;
  readonly size: 'sm' | 'md';
  readonly write: ClipboardWriter;
  readonly share: ShareHandOver | undefined;
}

/** The ordinary framed button that hands something to the phone's Share, or copies it where there is no Share. */
function HandOver({ what, label, payload, copyText, size, write, share }: HandOverProps) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  if (share !== undefined)
    return (
      <Button variant="secondary" size={size} onClick={() => share(payload)} data-start-share={what}>
        Share {label}
      </Button>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        size={size}
        data-start-copy={what}
        onClick={() =>
          void write(copyText).then(
            () => setState('copied'),
            () => setState('failed'),
          )
        }
      >
        {state === 'copied' ? 'Copied' : `Copy ${label}`}
      </Button>
      <span role="status" className={state === 'failed' ? 'text-meta text-warn' : 'sr-only'}>
        {state === 'failed' ? 'Could not copy. Select the text and copy it.' : state === 'copied' ? 'Copied' : ''}
      </span>
    </span>
  );
}

/** The sentence under the line: what the install does, as INSTALLATION.md and the installer say it. */
const WHAT_HAPPENS_SCRIPT = 'It asks before it adds anything, starts Ferretry and shows a code. Keep it open.';
const WHAT_HAPPENS_ONLY_INSTALLS = 'It installs Ferretry. The next step starts it.';

/** Step 2. ONE command and Copy on a computer; on a phone the short address to open there, and the line only as the second way. */
export function InstallStep(props: InstallStepProps) {
  const { progress, back, computer, nix, tag, device, address, write, share, keepsStep = false, onNext } = props;
  const plan = installPlan(computer, nix, tag);
  const script = plan.start === undefined;
  const phone = device === 'mobile';
  if (phone) {
    return (
      <StepPageFrame
        page="start-install"
        title={`Install it on ${yourComputer(computer)}`}
        pose="sit"
        progress={progress}
        {...(back === undefined ? {} : { back })}
        next={{ label: script ? 'I see the code' : "I've run it", onClick: onNext }}
        settle={false}
      >
        <div className="flex min-w-0 flex-col gap-4" data-start-phone="">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="m-0 text-ui text-fg">On that computer, open:</p>
            <p
              className="m-0 break-all font-display text-display font-semibold leading-snug text-fg"
              data-start-address=""
            >
              {address}
            </p>
            <p className="m-0 text-meta text-muted">It shows the one line to paste.</p>
            <div>
              <HandOver
                what="address"
                label="the address"
                payload={{ url: `https://${address}` }}
                copyText={`https://${address}`}
                size="md"
                write={write}
                share={share}
              />
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <p className="m-0 text-ui font-medium text-fg">Or send yourself the line</p>
            <div
              className="flex min-w-0 flex-col items-start gap-3 rounded-control border border-code-border bg-code-bg p-3"
              data-start-line-box=""
            >
              <pre
                className="m-0 w-full whitespace-pre-wrap break-words font-mono text-meta leading-base text-code-fg"
                data-start-line=""
              >
                {plan.install}
              </pre>
              <HandOver
                what="line"
                label="the line"
                payload={{ text: plan.install }}
                copyText={plan.install}
                size="sm"
                write={write}
                share={share}
              />
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <p className="m-0 text-meta text-muted">
              {script ? 'It ends with a QR code. Then come back here and scan it.' : WHAT_HAPPENS_ONLY_INSTALLS}
            </p>
            {keepsStep ? (
              <p className="m-0 text-meta text-muted" data-start-kept="">
                You can close this page. This phone keeps your step.
              </p>
            ) : null}
          </div>
          <Troubleshooting entries={installTrouble(computer, plan)} />
        </div>
      </StepPageFrame>
    );
  }
  return (
    <StepPageFrame
      page="start-install"
      title={`Install it on ${yourComputer(computer)}`}
      line="Open a terminal there and paste this line."
      pose="sit"
      progress={progress}
      {...(back === undefined ? {} : { back })}
      next={{ label: "I've run it", onClick: onNext }}
      settle={false}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <CommandBlock command={plan.install} copyLabel="Copy install line" write={write} />
        <p className="m-0 text-meta leading-base text-muted">
          {script ? (
            <>
              {WHAT_HAPPENS_SCRIPT} The code works for 2 minutes and once; a new one: {code(PAIR_COMMAND)}.
            </>
          ) : (
            WHAT_HAPPENS_ONLY_INSTALLS
          )}
        </p>
        <Troubleshooting entries={installTrouble(computer, plan)} />
      </div>
    </StepPageFrame>
  );
}

export interface StartStepProps extends StepProps {
  readonly device: DeviceKind;
  readonly write: ClipboardWriter;
  readonly onNext: () => void;
}

/** Step 3, only for Homebrew and Nix, which install and stop: `fy setup` starts Ferretry and shows the code. */
export function StartStep({ progress, back, device, write, onNext }: StartStepProps) {
  const phone = device === 'mobile';
  return (
    <StepPageFrame
      page="start-start"
      title="Start Ferretry"
      line="Run this in the same terminal. It starts Ferretry and shows a code. Keep it open."
      pose="sit"
      progress={progress}
      {...(back === undefined ? {} : { back })}
      next={{ label: "I've run it", onClick: onNext }}
      settle={false}
    >
      <div className="flex min-w-0 flex-col gap-3">
        {phone ? (
          <p className="m-0 break-all font-mono text-display font-semibold text-fg" data-start-line="">
            {START_COMMAND}
          </p>
        ) : (
          <CommandBlock command={START_COMMAND} copyLabel="Copy start command" write={write} />
        )}
        <p className="m-0 text-meta text-muted">
          The code works for 2 minutes and once; a new one: {code(PAIR_COMMAND)}.
        </p>
      </div>
    </StepPageFrame>
  );
}
