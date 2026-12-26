/**
 * WHICH OF ITS OWN SECTIONS A FERRET LAUNCHED WITH (docs/hypermedia.md), read from the launch environment the runtime
 * wrapper composed its appended system prompt from — the same variables, at the same values, so the answer cannot
 * disagree with what the wrapper did. A ferret that says "hypermedia isn't enabled here" can check instead of guessing,
 * and tell the owner the one place that turns it on. Today's `lib/instructions/report.ts`.
 *
 * Pure: an environment in, the report out.
 */

/** The variables a launch hands the pane (the wire contract with the wrappers; Ferrets reads, never sets, them here). */
const SESSION_MODE_ENV = 'FY_SESSION_MODE';
/** `1` for a helper (a sub-ferret), else `0`: the one switch Ferrets itself sets that the wrappers read for the Sub-ferret section. */
export const SUB_FERRET_ENV = 'FY_SUB_FERRET';
const SECTIONS = [
  { id: 'hypermedia', label: 'Hypermedia', env: 'FY_HYPERMEDIA', action: 'Hypermedia', also: '' },
  {
    id: 'pack',
    label: 'Pack mode',
    env: 'FY_PACK',
    action: 'Pack mode',
    also: ' Settings › Pack mode, the machine’s switch, must be on too.',
  },
  { id: 'agenda', label: 'Agenda mode', env: 'FY_AGENDA', action: 'Agenda mode', also: '' },
  { id: 'lessons', label: 'Lessons', env: 'FY_LEARNING_PASSIVE', action: 'Passive learning', also: '' },
] as const;

/**
 * The launch variables `instructions` answers from: the mode, the sub-ferret limit and the four section switches (never a secret). The ONE
 * list of what a launch records of its environment (`FerretLaunchEnvironmentFiles`) and of what the tool reads back.
 */
export const LAUNCH_SWITCH_VARIABLES = [
  SESSION_MODE_ENV,
  SUB_FERRET_ENV,
  ...SECTIONS.map(section => section.env),
  'FY_BROWSER_STEALTH',
] as const;

/** One per-ferret section, in the order the wrapper appends them. */
interface InstructionSection {
  readonly id: 'hypermedia' | 'pack' | 'agenda' | 'lessons';
  readonly label: string;
  readonly on: boolean;
  /** How the owner turns it on; absent when it already is. */
  readonly turnOn?: string;
  /** Only Agenda mode: this ferret is a helper, and reports to its lead instead. */
  readonly forHelper?: true;
}

export interface InstructionsReport {
  /** Whether this runs inside a ferret's pane at all: `FY_SESSION_ID` is what every launch hands one. */
  readonly inFerret: boolean;
  readonly sessionId?: string;
  readonly mode?: 'auto' | 'interactive';
  /**
   * Whether this process was handed the switches at all. Every launch hands the pane `FY_HYPERMEDIA`, but a tools server
   * under Codex sees only the short list it is told to forward, and "all off" would then be a guess presented as a fact.
   */
  readonly known: boolean;
  readonly sections: readonly InstructionSection[];
}

/** The sentence the owner acts on: the menu entry, and when the change arrives. */
const turnOnSentence = (section: (typeof SECTIONS)[number]): string =>
  section.id === 'agenda'
    ? 'The owner turns it on in Ferretry: open this ferret › Options › Agenda. You are told with your next message.'
    : `The owner turns it on in Ferretry: open this ferret › Actions › ${section.action}. It takes effect when this ferret next restarts (Actions › Restart).`;

export function instructionsReport(environment: Readonly<Record<string, string | undefined>>): InstructionsReport {
  const sessionId = environment.FY_SESSION_ID;
  const mode = environment[SESSION_MODE_ENV];
  const sections = SECTIONS.map(section => {
    // Exactly the wrapper's own test: a section is in the prompt only when its variable is `1`.
    const on = environment[section.env] === '1';
    if (section.id === 'agenda' && environment[SUB_FERRET_ENV] === '1')
      return { id: section.id, label: section.label, on, forHelper: true as const };
    return {
      id: section.id,
      label: section.label,
      on,
      ...(on ? {} : { turnOn: `${turnOnSentence(section)}${section.also}` }),
    };
  });
  return {
    known: SECTIONS.some(section => environment[section.env] !== undefined),
    inFerret: sessionId !== undefined && sessionId !== '',
    ...(sessionId === undefined || sessionId === '' ? {} : { sessionId }),
    ...(mode === 'auto' || mode === 'interactive' ? { mode } : {}),
    sections,
  };
}

/**
 * Agenda mode has no text of its own at launch while it is on: that is the Agenda plugin's (agenda.md). Off, a lead reads at the end of its
 * instructions that it answers in its chat. The switch holds from the ferret's next message on, so this line says how it stood at the launch.
 */
const AGENDA_ON_NOTE =
  ' (answers and questions go on the agenda; the reminder at the end of a turn says to raise an item. Not a text of its own)';

/** The report as a ferret or a person reads it. */
export function renderInstructionsReport(report: InstructionsReport, binary: string): string {
  if (!report.inFerret)
    return 'This is not running inside a ferret, so no sections were launched here. Run it from a ferret’s own terminal, or open the ferret in Ferretry › Info › Runtime.';
  if (!report.known)
    return `This process was not handed ferret ${report.sessionId ?? ''}'s section switches (a Codex tools server is not). Run \`${binary} instructions\` in your own shell instead.`;
  const heading = `Sections ferret ${report.sessionId ?? ''} launched with${report.mode === undefined ? '' : ` (${report.mode})`}:`;
  const lines = report.sections.map(section =>
    section.forHelper === true
      ? `  ✗ ${section.label}: not for a helper; report to your lead`
      : section.on
        ? `  ✓ ${section.label}: on${section.id === 'agenda' ? AGENDA_ON_NOTE : ''}`
        : `  ✗ ${section.label}: off. ${section.turnOn ?? ''}`,
  );
  return [
    heading,
    ...lines,
    'These are fixed for this run: a switch changed now is in the system prompt from the next launch (Agenda: you are told with your next message).',
  ].join('\n');
}
