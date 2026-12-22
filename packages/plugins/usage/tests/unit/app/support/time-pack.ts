/** An invented pack shaped like the daemon's answer: milo leads nora (who has tess) and juno (who has otto), and pax. Times in minutes. */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { type PackLane, type TimePack, TimePackSchema } from '../../../../contract/index.ts';

const min = (minutes: number): number => Math.round(minutes * 60_000);
const id = (name: string) => FerretIdSchema.parse(`f-${name}`);

interface Part {
  readonly name: string;
  readonly parent?: string;
  readonly depth: number;
  /** Start and end, minutes into the pack; then alternating working and waiting (for another ferret) minutes. */
  readonly at: readonly [number, number];
  readonly working: number;
  readonly waiting: number;
  readonly usd: number | null;
  readonly floor?: true;
}

const PARTS: readonly Part[] = [
  { name: 'milo', depth: 0, at: [0, 120], working: 40, waiting: 80, usd: 8_160_000 },
  { name: 'nora', parent: 'milo', depth: 1, at: [20, 80], working: 30, waiting: 30, usd: 4_900_000 },
  { name: 'tess', parent: 'nora', depth: 2, at: [30, 60], working: 30, waiting: 0, usd: 1_700_000 },
  { name: 'juno', parent: 'milo', depth: 1, at: [70, 110], working: 20, waiting: 20, usd: 2_200_000 },
  { name: 'otto', parent: 'juno', depth: 2, at: [75, 90], working: 15, waiting: 0, usd: 600_000 },
  { name: 'pax', parent: 'milo', depth: 1, at: [70, 85], working: 15, waiting: 0, usd: null },
];

const laneOf = (part: Part): PackLane => {
  const [from, to] = part.at.map(min) as [number, number];
  const mid = from + min(part.working);
  return {
    ferret: id(part.name),
    ...(part.parent === undefined ? {} : { parent: id(part.parent) }),
    depth: part.depth,
    name: part.name,
    live: false,
    status: 'read',
    from,
    to,
    spans: [
      { kind: 'model', waiting: false, from, to: mid },
      ...(part.waiting > 0 ? [{ kind: 'ferret' as const, waiting: true, from: mid, to }] : []),
    ],
    totals: [
      { kind: 'model', waiting: false, ms: min(part.working) },
      ...(part.waiting > 0 ? [{ kind: 'ferret' as const, waiting: true, ms: min(part.waiting) }] : []),
    ],
    breakdown: [
      { kind: 'model', waiting: false, ms: min(part.working), count: 1 },
      ...(part.waiting > 0 ? [{ kind: 'ferret' as const, waiting: true, ms: min(part.waiting), count: 1 }] : []),
    ],
    usdMicros: part.usd,
    ...(part.usd === null ? { costWhy: 'Context could not read this ferret.' } : {}),
  };
};

export const timePack = (patch: Partial<TimePack> = {}): TimePack =>
  TimePackSchema.parse({
    v: 1,
    ferret: id('milo'),
    computedAt: new Date(Date.UTC(2026, 11, 20, 12, 0)).toISOString(),
    startedAt: new Date(Date.UTC(2026, 11, 20, 9, 0)).toISOString(),
    wallMs: min(120),
    lanes: PARTS.map(laneOf),
    lanesTotal: PARTS.length,
    // every helper was started; otto and pax never said they were done
    handoffs: [
      { kind: 'started', from: id('milo'), to: id('nora'), at: min(20) },
      { kind: 'started', from: id('nora'), to: id('tess'), at: min(30) },
      { kind: 'finished', from: id('tess'), to: id('nora'), at: min(60) },
      { kind: 'started', from: id('milo'), to: id('juno'), at: min(70) },
      { kind: 'started', from: id('milo'), to: id('pax'), at: min(70) },
      { kind: 'started', from: id('juno'), to: id('otto'), at: min(75) },
      { kind: 'finished', from: id('nora'), to: id('milo'), at: min(80) },
      { kind: 'finished', from: id('juno'), to: id('milo'), at: min(110) },
    ],
    cut: ['cost'],
    ...patch,
  });
