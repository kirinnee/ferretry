/**
 * WHAT A RUN WRITES DOWN, and how it reads. Every number is MEASURED (M): a cell holds each run's own value, and a run that
 * failed holds the REASON it failed, never a blank. The median and the worst are computed here, so a table is always the
 * data under it.
 */
export type CellKind = 'ms' | 'bytes' | 'count' | 'text';

export interface Cell {
  readonly kind: CellKind;
  /** One value per run that produced one (a text cell holds what was seen). */
  readonly values: readonly (number | string)[];
  /** One reason per run that failed. */
  readonly failures: readonly string[];
}

export const emptyCell = (kind: CellKind): { kind: CellKind; values: (number | string)[]; failures: string[] } => ({
  kind,
  values: [],
  failures: [],
});

/** One profile's cells by metric key. */
export type ProfileResults = Record<string, Cell>;

export const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

const group = (value: number): string => Math.round(value).toLocaleString('en-US');

const show = (kind: CellKind, value: number): string =>
  kind === 'ms' ? `${group(value)} ms` : kind === 'bytes' ? `${group(value / 1024)} KB` : group(value);

/** Item ids (`^A12`) differ run to run and say nothing; runs that saw the same thing group together. */
const plain = (text: string): string => text.replace(/\^A\d+/g, '^A#');

/** The distinct failure reasons with how many runs gave each. */
const reasons = (failures: readonly string[]): string => {
  const counts = new Map<string, number>();
  for (const reason of failures.map(plain)) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].map(([reason, n]) => (n > 1 ? `${reason} ×${n}` : reason)).join('; ');
};

/** A value inside a Markdown table cell: a `|` would end the cell, so it is escaped; a line break would end the row. */
export const escapeCell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** How many cells a rendered table row has (unescaped `|` split them). */
export const cellCount = (row: string): number => row.split(/(?<!\\)\|/).length - 2;

/** A cell as a table entry: "median / worst (n runs)", "failed (reason)", or both. */
export const formatCell = (cell: Cell | undefined): string => {
  if (cell === undefined) return 'not run';
  const runs = cell.values.length + cell.failures.length;
  if (cell.kind === 'text') {
    const counts = new Map<string, number>();
    for (const value of cell.values.map(entry => plain(String(entry)))) counts.set(value, (counts.get(value) ?? 0) + 1);
    const seen = [...counts].map(([text, n]) => (counts.size > 1 || n > 1 ? `${text} ×${n}` : text)).join('; ');
    return (
      [seen, cell.failures.length > 0 ? `failed (${reasons(cell.failures)})` : ''].filter(Boolean).join('; ') ||
      'no run got that far'
    );
  }
  const numbers = cell.values.filter((value): value is number => typeof value === 'number');
  if (numbers.length === 0) return runs === 0 ? 'not run' : `failed (${reasons(cell.failures)})`;
  const worst = Math.max(...numbers);
  const head = `${show(cell.kind, median(numbers))} median / ${show(cell.kind, worst)} worst`;
  return cell.failures.length === 0
    ? `${head} (${numbers.length} runs)`
    : `${head} (${numbers.length} of ${runs} runs); ${cell.failures.length} failed (${reasons(cell.failures)})`;
};

/** Every metric, in table order: key, what the row says. */
export const METRICS: readonly (readonly [key: string, label: string])[] = [
  ['openCurrent', '1a Cold open to a readable agenda (worker installed, release current)'],
  ['openDue', '1b First open after 10 min (the release check is due)'],
  ['offlineShell', '1c Offline: the app shell paints'],
  ['openOffline', '1d Offline: an agenda is readable (a visible row with text)'],
  ['openOfflineMarker', '1d′ … which marker matched (runs made before it was recorded have none)'],
  ['bytesSiteDown', '2a Bytes per cold open DELIVERED (written to the far side): site → phone'],
  ['bytesSiteUp', '2b … delivered: phone → site'],
  ['bytesDaemonDown', '2c … delivered: daemon → phone'],
  ['bytesDaemonUp', '2d … delivered: phone → daemon'],
  [
    'offeredSiteDown',
    '2e Bytes per cold open OFFERED to the link (some still queued when the run ended): site → phone',
  ],
  ['offeredSiteUp', '2f … offered: phone → site'],
  ['offeredDaemonDown', '2g … offered: daemon → phone'],
  ['offeredDaemonUp', '2h … offered: phone → daemon'],
  [
    'boardReads',
    '2i Daemon sessions that received 500 KB or more per cold open, counted a fixed time after the agenda showed (sessions, not routes: a read count is not inferred)',
  ],
  ['boardSessions', '2j … every daemon session that received 50 KB or more, in KB'],
  ['boardReadsLong', '2i′ Daemon sessions of 500 KB or more, counted 60 s after the agenda showed (A, re-run)'],
  ['boardSessionsLong', '2j′ … every daemon session that received 50 KB or more, in KB (A, re-run)'],
  ['phaseDial', 'N7-a Cold open, navigation → the first socket to the daemon is dialled'],
  ['phaseSession', 'N7-a … → a socket to the daemon is first heard from (the sealed session answered)'],
  ['phaseInventory', 'N7-a … → the daemon answered the plugin list (the daemon’s clock; the phone has it later)'],
  ['phaseFirstRoute', 'N7-a … → the daemon answered its first route that is not the plugin list or health'],
  ['phasePaint', 'N7-a … → the page’s first paint'],
  ['phaseReadable', 'N7-a … → the first readable agenda row (the same stretch as 1a)'],
  [
    'openFirstRows',
    'PR4 Cold open, navigation → the first agenda text on screen, held by the device or live (1a is the first LIVE row)',
  ],
  ['sessionsAtOpen', 'N7-b Sessions (sockets to the daemon) dialled by the time the agenda is readable'],
  ['sessionsAfterWatch', 'N7-b … dialled after the post-open watch (every stream is a session of its own)'],
  [
    'firstScreenRouteBytes',
    'N7-c First screen: answer bytes the daemon handed the sessions before the agenda was readable',
  ],
  [
    'routesAtOpen',
    'N7-c Answer bytes by route when the agenda was readable (biggest first; request routes only, not streams)',
  ],
  ['routesAfterWatch', 'N7-c … by route after the post-open watch'],
  ['answerBeforeApplied', '3a Blackout 30 s before the answer lands: times the daemon applied it'],
  ['answerBeforeSettle', '3b … restore → the daemon holds the answer, with nobody touching the phone'],
  ['answerBeforeUI', '3c … what the phone showed about it'],
  [
    'answerAfterApplied',
    '3d Blackout 30 s after it reached the daemon, before the reply: times applied (watched 30 s after restore)',
  ],
  ['answerAfterUI', '3e … what the phone showed about it'],
  [
    'reconnectSession',
    '4a Blackout 30 s: restore → the page has a session that is receiving (the first frame on a new one)',
  ],
  ['reconnectToLive', '4b … restore → live: that session AND an item raised then is shown'],
  ['falseDrops4408', '4c False 4408 drops in a quiet run (no blackout)'],
  ['quietDrops', '4d … every drop that run logged'],
  ['voicePath', '5 Voice mode pressed: what the phone did'],
  [
    'tailBytes',
    '0 Chat tail read by the phone at the start of each chat run (200 events of about 450 B each), as the daemon serves it',
  ],
  ['chatOpen', '0 Chat page open and the composer usable (a letter lights Send up): the setup of every send run'],
  ['chatOpenRead', '0 Chat page open and the tail drawn: the setup of every reply and resume run'],
  ['sendShown', '6a Tap → the sent words are on screen as a message'],
  ['sendGone', '6b Time the sent words were NOT on screen after first showing, tap → ledger tick (0 = never gone)'],
  ['sendSettle', "6b (ledger) Tap → the daemon's record of the send shows"],
  [
    'sendDelivered',
    "6b (delivered) Tap → the receipt says Delivered (the machine's own record; the ledger row above can be the phone's own copy)",
  ],
  ['sendLabels', '6c Receipt words seen, in order'],
  ['sendDaemon', '6c (daemon) Times the daemon held the message'],
  ['sendBoxEmpty', '6d Tap → the box is empty'],
  ['blackoutShown', '6a (blackout 30 s before the tap) Tap → the sent words are on screen as a message'],
  ['blackoutFirstLabel', '6c (blackout) Tap → the first receipt words'],
  [
    'blackoutLabels',
    '6c (blackout) Receipt words seen, in order, until the signal is back and the daemon has the message',
  ],
  ['blackoutSettle', "6b (blackout) Signal back → the daemon's record of the send shows"],
  [
    'blackoutDelivered',
    "6c (blackout) Signal back → the receipt says Delivered (the machine's own record; the ledger row above can be the phone's own copy)",
  ],
  ['blackoutDaemon', '6c (blackout, daemon) Times the daemon held the message'],
  ['blackoutScreen', '6c (blackout) What the screen showed one second after the tap'],
  ['reply200', '7a Ferret writes a 200 B line → shown on the phone'],
  ['reply4k', '7a Ferret writes a 4 KB line → shown on the phone'],
  ['reply40k', '7a Ferret writes a 40 KB line → shown on the phone'],
  ['reply200Down', '7b Bytes for a 200 B line, daemon → phone (delivered, from the write until it is shown)'],
  ['reply200Up', '7b Bytes for a 200 B line, phone → daemon'],
  ['reply4kDown', '7b Bytes for a 4 KB line, daemon → phone'],
  ['reply4kUp', '7b Bytes for a 4 KB line, phone → daemon'],
  ['reply40kDown', '7b Bytes for a 40 KB line, daemon → phone'],
  ['reply40kUp', '7b Bytes for a 40 KB line, phone → daemon'],
  ['turnFirst', '7a A 20-record turn (1 KB each, one a second): first record written → shown'],
  ['turnLast', '7a A 20-record turn: last record written → shown'],
  ['turnDown', '7b A 20-record turn: bytes daemon → phone, first write until the last record is shown'],
  ['turnUp', '7b A 20-record turn: bytes phone → daemon'],
  ['reopenCold', '7d A chat opened the first time (the tail read live): page up → the tail drawn'],
  ['reopenPainted', '7d The same chat opened again on the same phone, nothing changed: page up → the tail drawn'],
  ['reopenBytes', '7d … bytes daemon → phone from that second open until the link was quiet'],
  ['reopenChatBytes', '7d … of those, the chat’s own reads (its tail, ledger and queue)'],
  ['reopenRoutes', '7d … answer bytes by route for that second open (what it asked for)'],
  ['resumeShown', '7c A 30 s blackout mid-turn with 10 records written meanwhile: signal back → all 10 shown'],
  ['resumeBytes', '7c … bytes daemon → phone from the signal back until all 10 are shown'],
  ['resumeMissed', '7c … bytes of the 10 records written in the blackout'],
  ['resumeRatio', '7c … bytes sent against bytes missed'],
  ['resumeRoutes', '7c … answer bytes by route from the signal back until all 10 are shown (who spent the bytes)'],

  [
    'warmPaintN1',
    'W Warm return, 1 new message written while the page was closed: navigation → the held chat (last line of the first open) is drawn',
  ],
  ['warmFromN1', 'W … was that drawn from the held copy (before the daemon answered the chat tail read)?'],
  ['warmFirstN1', 'W … navigation → the FIRST new message is drawn'],
  ['warmLastN1', 'W … navigation → the LAST new message is drawn'],
  [
    'warmOfferedN1',
    'W … bytes daemon → phone OFFERED to the link, from the navigation until the last new message is drawn',
  ],
  ['warmDeliveredN1', "W … the same, DELIVERED (written to the phone's side)"],
  ['warmSiteDeliveredN1', "W … bytes site → phone DELIVERED over the same stretch (the app's own files)"],
  [
    'warmRoutesN1',
    "W … answer bytes by route (the daemon's request meter: what it handed the sessions) until the last new message is drawn",
  ],
  ['warmQuietOfferedN1', 'W … bytes daemon → phone OFFERED until the link was quiet again (cap 120 s)'],
  ['warmQuietDeliveredN1', 'W … the same, DELIVERED'],
  ['warmQuietRoutesN1', 'W … answer bytes by route until the link was quiet again'],
  [
    'warmSocketsN1',
    'W … the page’s sockets to the daemon when the last new message showed (or the cap ended): dialled, heard from, frame bytes',
  ],
  [
    'warmOrderN1',
    'W … every route the open asked, once, in the order the daemon first answered it, with seconds from the navigation (the daemon’s clock, not the phone’s)',
  ],
  [
    'warmTailN1',
    'W … navigation → the daemon answered the chat’s tail read (the daemon’s clock, not the phone’s; a failure means it never had)',
  ],
  [
    'warmPaintN5',
    'W Warm return, 5 new messages written while the page was closed: navigation → the held chat (last line of the first open) is drawn',
  ],
  ['warmFromN5', 'W … was that drawn from the held copy (before the daemon answered the chat tail read)?'],
  ['warmFirstN5', 'W … navigation → the FIRST new message is drawn'],
  ['warmLastN5', 'W … navigation → the LAST new message is drawn'],
  [
    'warmOfferedN5',
    'W … bytes daemon → phone OFFERED to the link, from the navigation until the last new message is drawn',
  ],
  ['warmDeliveredN5', "W … the same, DELIVERED (written to the phone's side)"],
  ['warmSiteDeliveredN5', "W … bytes site → phone DELIVERED over the same stretch (the app's own files)"],
  [
    'warmRoutesN5',
    "W … answer bytes by route (the daemon's request meter: what it handed the sessions) until the last new message is drawn",
  ],
  ['warmQuietOfferedN5', 'W … bytes daemon → phone OFFERED until the link was quiet again (cap 120 s)'],
  ['warmQuietDeliveredN5', 'W … the same, DELIVERED'],
  ['warmQuietRoutesN5', 'W … answer bytes by route until the link was quiet again'],
  [
    'warmSocketsN5',
    'W … the page’s sockets to the daemon when the last new message showed (or the cap ended): dialled, heard from, frame bytes',
  ],
  [
    'warmOrderN5',
    'W … every route the open asked, once, in the order the daemon first answered it, with seconds from the navigation (the daemon’s clock, not the phone’s)',
  ],
  [
    'warmTailN5',
    'W … navigation → the daemon answered the chat’s tail read (the daemon’s clock, not the phone’s; a failure means it never had)',
  ],
];

/** One profile's table: BEFORE, and AFTER when a second results file is given. */
const renderProfile = (before: ProfileResults | undefined, after?: ProfileResults): string => {
  const rows = METRICS.filter(([key]) => before?.[key] !== undefined || after?.[key] !== undefined).map(
    ([key, label]) =>
      `| ${escapeCell(label)} | ${escapeCell(formatCell(before?.[key]))} | ${escapeCell(after === undefined ? 'PR 11' : formatCell(after[key]))} |`,
  );
  return ['| Measurement (M) | BEFORE (base) | AFTER |', '| --- | --- | --- |', ...rows].join('\n');
};

const PROFILE_TITLES: Readonly<Record<string, string>> = {
  clean: 'Clean control (0 ms RTT, unlimited, no loss)',
  A: 'Profile A (800 ms RTT, 256 kbps each way, 3% loss)',
  B: 'Profile B (2,000 ms RTT, 64 kbps each way, 10% loss)',
};

/** The per-profile tables of `RESULTS.md` for a whole run (`after` is a second run's results, from PR 11 on). */
export const renderTables = (
  before: Readonly<Record<string, ProfileResults>>,
  after?: Readonly<Record<string, ProfileResults>>,
): string =>
  Object.keys(before)
    .map(name => `### ${PROFILE_TITLES[name] ?? name}\n\n${renderProfile(before[name], after?.[name])}\n`)
    .join('\n');

/** The chat rows (6a–7c) alone, in table order: what the F8056/F8057 rig added. */
export const CHAT_METRICS: readonly (readonly [key: string, label: string])[] = METRICS.slice(
  METRICS.findIndex(([key]) => key === 'tailBytes'),
);
