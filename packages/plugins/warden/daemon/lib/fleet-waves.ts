/** The revive order, also used when an outage releases the fleet: parents precede their children in separate waves. */
interface WaveMember {
  readonly id: string;
  readonly parent?: string;
  readonly mode?: string;
  readonly at?: number;
}

/** People first, then leads, then the earliest affected turn; cycles release one member instead of wedging the fleet. */
export function fleetWaves<T extends WaveMember>(subjects: readonly T[], size: number): readonly (readonly T[])[] {
  const leads = new Set(subjects.flatMap(subject => (subject.parent === undefined ? [] : [subject.parent])));
  const compare = (a: T, b: T): number =>
    Number(b.mode === 'interactive') - Number(a.mode === 'interactive') ||
    Number(leads.has(b.id)) - Number(leads.has(a.id)) ||
    (a.at ?? 0) - (b.at ?? 0) ||
    a.id.localeCompare(b.id);
  const waves: T[][] = [];
  const waiting = [...subjects];
  while (waiting.length > 0) {
    const ready = waiting
      .filter(subject => subject.parent === undefined || !waiting.some(other => other.id === subject.parent))
      .toSorted(compare)
      .slice(0, size);
    const wave = ready.length > 0 ? ready : [waiting.toSorted(compare)[0] as T];
    waves.push(wave);
    for (const placed of wave) waiting.splice(waiting.indexOf(placed), 1);
  }
  return waves;
}
