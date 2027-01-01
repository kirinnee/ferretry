import type { FerretId } from '@ferretry/kernel/contract';

/**
 * AN OWED TURN: the turn of a relaunch (a move, a Restart, a resume) whose harness came up too slowly to be typed into. The relaunch stands and
 * the Mailbox types the line as soon as the ferret is ready. Its send id says all that is special about it, so no stored line gains a field:
 * which launch it is for (another launch, or a stop, ends it) and which numbered turn it is (a repeat is the same letter).
 */
export const owedTurnId = (ferret: FerretId, launch: number, turn: number): string =>
  `owed-turn:${String(launch)}:${String(turn)}:${ferret}`;

/** The launch an owed turn is for, read off its send id; `undefined` for every other message. */
export function owedTurnLaunch(sendId: string): number | undefined {
  const launch = /^owed-turn:(\d+):\d+:/u.exec(sendId)?.[1];
  return launch === undefined ? undefined : Number(launch);
}
