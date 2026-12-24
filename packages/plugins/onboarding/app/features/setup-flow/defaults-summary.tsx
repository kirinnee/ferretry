/**
 * WHAT WAS SET FOR YOU: one list, one row per step the setup never asked (`asked: false`), each in words with a Change link into
 * its own Settings page. It is ONE component on purpose: the closing page draws it today, and O8's "Review" sheet draws the same
 * list later with the same links, so nothing is written twice.
 *
 * The words describe the default each plugin applies itself (`defaults-host.tsx` runs the plugin's own write); this table holds
 * only words and where to change them, never a value to write. Permissions comes FIRST: it is the one default with real authority.
 * A step the machine did not need (Shells when nix is present) is not listed; a step whose default could not be applied says
 * "Setup could not confirm this." and links to the same page, with the same "Change" link.
 *
 * WHAT A ROW MAY CLAIM (2d). The default's own words stand only when a save the page registered really RAN and resolved in this
 * run, and nobody pressed Change since. Anything else (a page with no save, found already set, set in an earlier run, taken over
 * by the person) is the neutral "Kept as it is on this machine." ("on this device." for a device's own row): no reading, so it is
 * always true. A default that could not be applied has no tick and says "Setup could not confirm this." with the same Change link.
 */
import { daemonSettingsHref } from '@ferretry/app';
import { Check, Minus } from 'lucide-react';
import type { ReactNode } from 'react';
import type { FlowStep } from '../../lib/index.ts';
import { RouterLink, type SummaryStep } from '../../views/steps-screen.tsx';
import type { StandingRow } from '../permissions/permissions-model.ts';
import './end-page.css';

interface Words {
  /** The row's name. */
  readonly name: string;
  /** What the default is, in words. */
  readonly words: string;
  /** Where to change it. */
  readonly href: (daemon: string) => string;
}

/** The step key (`<plugin>.<id>`) to its words. Order here is the order of the list, after Permissions. */
const WORDS: Readonly<Record<string, Words>> = {
  'onboarding.permissions': {
    name: 'Permissions',
    // Never a fixed sentence: the row's words are what the files say now (`standing`), read when the page is drawn.
    words: '',
    href: daemon => daemonSettingsHref(daemon, 'runtimes', 'agents'),
  },
  'onboarding.name': {
    name: 'Machine name',
    words: 'Set. You can change it any time.',
    href: daemon => daemonSettingsHref(daemon),
  },
  'warden.warden': {
    name: 'Warden',
    words: 'Watches your ferrets with rules only: free, and no key needed.',
    href: daemon => daemonSettingsHref(daemon, 'warden'),
  },
  'lessons.lessons': {
    name: 'Lessons',
    words: "Keeps this machine's current lessons setting.",
    href: daemon => daemonSettingsHref(daemon, 'lessons'),
  },
  'shells.nix': {
    name: 'Shells',
    words: 'Uses the tools already on this machine.',
    href: daemon => daemonSettingsHref(daemon, 'shells'),
  },
  'onboarding.appearance': {
    name: 'Look',
    words: "Follows your device's light or dark, with the default style and text size.",
    href: daemon => daemonSettingsHref(daemon, 'appearance'),
  },
  'layouts.layout': {
    name: 'Layout',
    words: 'Words and compact on a phone; icons and roomy on a desktop.',
    href: daemon => daemonSettingsHref(daemon, 'layouts', 'layout'),
  },
  'voice.voice': {
    // Not just "Voice": the machine's own speech engine (voice.machine, group Voice) is another step, and the page may say 'Still to finish: Voice' about it.
    name: 'Voice on this device',
    words: 'Off. Your first tap on the microphone offers it.',
    href: daemon => daemonSettingsHref(daemon, 'voice', 'voice'),
  },
  'voice.speedups': {
    name: 'Speed-ups',
    words: 'Off until you add a key.',
    href: daemon => daemonSettingsHref(daemon, 'voice', 'speedups'),
  },
};

/** What a default is called in words, wherever it is named; undefined for a step that is none. */
const defaultName = (key: string): string | undefined => WORDS[key]?.name;

/** What a step is called wherever the setup names it outside its own page: the default's words, else the name the lists show (its group). */
export const stepName = (step: Pick<FlowStep, 'key' | 'group' | 'title'>): string =>
  defaultName(step.key) ?? step.group ?? step.title;

/** The one default with real authority is listed first. */
const FIRST = 'onboarding.permissions';

/** The question was never answered (the setup was left before it): the files still decide, so the row says what they say. */
const unanswered = (step: SummaryStep): boolean =>
  keyOf(step) === FIRST && (step.state === 'later' || step.state === 'pending');

/** What is true of a default this run did not apply itself: it was left as it is, and nothing more is claimed. */
const alreadySet = (step: SummaryStep): string =>
  step.phase === 'client' ? 'Kept as it is on this device.' : 'Kept as it is on this machine.';

const keyOf = (step: SummaryStep): string => `${step.plugin}.${step.id}`;

/** A step the machine passed over (not needed here) is not a thing that was set for anyone. */
const listed = (step: SummaryStep): boolean => step.asked === false && step.state !== 'skipped' && keyOf(step) in WORDS;

/** The rows of the list, in order: permissions, then the rest as the table has them. */
const defaultedRows = (steps: readonly SummaryStep[], standing?: StandingRow): readonly SummaryStep[] => {
  const order = Object.keys(WORDS);
  return (
    steps
      // The unanswered Permissions question is a row of its own, only when the files say what stands (it is read, never assumed).
      .map(step =>
        standing !== undefined && unanswered(step)
          ? { ...step, asked: false as const, state: standing.inEffect ? ('done' as const) : ('later' as const) }
          : step,
      )
      .filter(listed)
      .filter(step => keyOf(step) !== FIRST || standing !== undefined)
      .sort(
        (a, b) =>
          Number(keyOf(b) === FIRST) - Number(keyOf(a) === FIRST) || order.indexOf(keyOf(a)) - order.indexOf(keyOf(b)),
      )
  );
};

/** The names of the defaults that could not be applied (left for later), for the page's heading. */
export const defaultsLeft = (steps: readonly SummaryStep[]): readonly string[] =>
  defaultedRows(steps)
    .filter(step => step.state !== 'done' && step.state !== 'found' && step.state !== 'pending')
    .map(step => WORDS[keyOf(step)]?.name ?? step.title);

function Row({
  daemon,
  step,
  note,
  onTakeOver,
}: {
  readonly daemon: string;
  readonly step: SummaryStep;
  /** What is really so, read now, in place of the row's fixed words. */
  readonly note?: string | undefined;
  readonly onTakeOver?: ((key: string) => void) | undefined;
}): ReactNode {
  const key = keyOf(step);
  const words = WORDS[key];
  if (words === undefined) return null;
  const set = step.state === 'done' || step.state === 'found';
  const Mark = set ? Check : Minus;
  const ids = { name: `dr-${key}-name`, note: `dr-${key}-note`, go: `dr-${key}-go` };
  return (
    <li className="fy-end__row" data-defaults-row={key} data-defaults-state={set ? 'set' : 'later'}>
      {/* The WHOLE row is the one link (a 44px+ target, one per row). Its accessible name is the row's name, then its note, then the action
          (aria-labelledby, never an aria-label: that would replace the note, and a note like "Your ferrets work on their own" is a safety sentence). */}
      <RouterLink
        href={words.href(daemon)}
        className="fy-end__rowlink"
        aria-labelledby={`${ids.name} ${ids.note} ${ids.go}`}
        data-defaults-change={key}
        onFollow={() => onTakeOver?.(key)}
      >
        <span className="fy-end__mark" data-mark={set ? 'done' : 'none'} aria-hidden="true">
          <Mark size={14} strokeWidth={3} />
        </span>
        <span className="fy-end__name">
          <span id={ids.name}>{words.name}</span>
          <span className="fy-end__note" id={ids.note}>
            {note ??
              (set ? (step.appliedHere === true ? words.words : alreadySet(step)) : 'Setup could not confirm this.')}
          </span>
        </span>
        <span className="fy-end__go" id={ids.go}>
          Change
          <span aria-hidden="true"> ›</span>
        </span>
      </RouterLink>
    </li>
  );
}

export function DefaultsSummary({
  daemon,
  steps,
  standing,
  still = false,
  onTakeOver,
}: {
  readonly daemon: string;
  readonly steps: readonly SummaryStep[];
  /** The machine does not answer, or something was not saved: nothing is being set now, and the page says which. */
  readonly still?: boolean;
  /** What the permission files say now (the Permissions row's words), when it was read; the row is not listed without it. */
  readonly standing?: StandingRow | undefined;
  /** A row's Change link was followed: the person has it from here. */
  readonly onTakeOver?: ((key: string) => void) | undefined;
}): ReactNode {
  const rows = defaultedRows(steps, standing);
  if (rows.length === 0) return null;
  // Still being set (a default is on its way): say so rather than list a tick that may not come.
  if (steps.some(step => step.asked === false && step.state === 'pending'))
    return still ? null : (
      <p role="status" className="fy-end__note" data-defaults-pending="">
        Setting up your defaults…
      </p>
    );
  return (
    <section className="fy-end__list" data-end-list="defaults" aria-label="Change any time">
      <h2 className="fy-end__heading">Change any time</h2>
      <ul className="fy-end__rows">
        {rows.map(step => (
          <Row
            key={keyOf(step)}
            daemon={daemon}
            step={step}
            note={keyOf(step) === FIRST ? standing?.words : undefined}
            onTakeOver={onTakeOver}
          />
        ))}
      </ul>
    </section>
  );
}
