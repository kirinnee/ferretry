/**
 * The cutter's cache on disk: `state.json`, the ETag cache, and the hold file, all under one directory
 * (`~/.local/share/fy-train`). The state is a CACHE: it is read through a strict reader and a file that does not
 * parse is ignored (with a log line), because GitHub is the truth and the next tick rebuilds what it can.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dict, list, num, obj, optional, read, str, bool, lit, type Reader } from '../lib/schema.ts';
import { type CutterState, EMPTY_STATE } from '../lib/types.ts';
import type { StatePort } from '../ports.ts';
import type { EtagCache } from './api.ts';

const member = obj({ pr: num({ int: true }), sha: str() });
const tier = lit('unit', 'int');
const phase = lit(
  'testing',
  'green',
  'red',
  'rerun-flake',
  'base-red',
  'inconclusive',
  'attributing',
  'bisecting',
  'fixing',
  'ejecting',
  'recut',
  'aborted',
  'landed',
);
const kind = lit('day', 'night', 'follow-on', 'now', 'express', 'manual');

const probe = obj({
  k: num({ int: true }),
  ref: str(),
  sha: str(),
  runs: list(obj({ tier, runId: num({ int: true }) })),
  attempts: optional(num({ int: true })),
  result: optional(lit('red', 'green')),
});

const train = obj({
  n: num({ int: true }),
  kind,
  prNumber: num({ int: true }),
  prUrl: str(),
  baseSha: str(),
  headSha: str(),
  cutAt: str(),
  pushedAt: str(),
  members: list(member),
  phase,
  infraReruns: num({ int: true }),
  fixes: list(str()),
  ejected: list(obj({ pr: num({ int: true }), reason: str() })),
  greenAt: optional(str()),
  redAt: optional(str()),
  failing: optional(list(str())),
  runUrl: optional(str()),
  bisect: optional(
    obj({
      members: list(num({ int: true })),
      files: obj({ unit: list(str()), int: list(str()) }),
      lo: num({ int: true }),
      hi: num({ int: true }),
      baseChecked: bool,
      probes: list(probe),
    }),
  ),
  fix: optional(obj({ pr: num({ int: true }), round: num({ int: true }), deadline: str(), files: list(str()) })),
  rounds: dict(num({ int: true })),
  lastRunReadAt: optional(str()),
  awaitingRun: optional(obj({ id: num({ int: true }), attempt: num({ int: true }) })),
});

const stateReader: Reader<unknown> = obj({
  lastN: num({ int: true }),
  current: optional(train),
  opening: optional(obj({ train, body: str(), nightKey: optional(str()) })),
  landing: optional(
    obj({
      n: num({ int: true }),
      prNumber: num({ int: true }),
      kind,
      members: list(member),
      mergedAt: str(),
      cutAt: str(),
      greenAt: str(),
    }),
  ),
  history: list(
    obj({
      n: num({ int: true }),
      outcome: lit('landed', 'aborted'),
      cutAt: str(),
      endedAt: str(),
      wallMinutes: optional(num()),
    }),
  ),
  retargeted: dict(str()),
  ejectedAt: dict(str()),
  followOn: bool,
  reviewHoldSince: optional(str()),
  lastNightKey: optional(str()),
  namespaceBusySince: optional(str()),
  alarms: dict(str()),
  commented: list(str()),
  lastPhaseLine: optional(str()),
  failedTicks: num({ int: true }),
  loginAgendaAt: optional(str()),
});

/** JSON drops `undefined`; the reader accepts a missing optional key, so a round trip is lossless. */
export class FileState implements StatePort {
  constructor(
    private readonly dir: string,
    private readonly log: (line: string) => void,
    private readonly now: () => number,
  ) {}

  private file(name: string): string {
    return join(this.dir, name);
  }

  async load(): Promise<CutterState> {
    const path = this.file('state.json');
    if (!existsSync(path)) return EMPTY_STATE;
    const parsed = read(stateReader, JSON.parse(readFileSync(path, 'utf8')) as unknown);
    if (!parsed.ok) {
      this.log(`state.json ignored (it is a cache; GitHub is read again): ${parsed.errors.join('; ')}`);
      return EMPTY_STATE;
    }
    return parsed.value as CutterState;
  }

  async save(state: CutterState): Promise<void> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.file('state.json.tmp');
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file('state.json'));
  }

  async hold(): Promise<{ readonly present: boolean; readonly ageHours: number }> {
    const path = this.file('hold');
    if (!existsSync(path)) return { present: false, ageHours: 0 };
    return { present: true, ageHours: (this.now() - statSync(path).mtimeMs) / 3_600_000 };
  }
}

/** The conditional-read cache: one small JSON file, bodies and all (a run list is a few KB). */
export class FileEtags implements EtagCache {
  private entries: Record<string, { etag: string; body: unknown }>;

  constructor(
    private readonly path: string,
    private readonly readOnly = false,
  ) {
    try {
      this.entries = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as typeof this.entries) : {};
    } catch {
      this.entries = {};
    }
  }

  get(path: string): { readonly etag: string; readonly body: unknown } | undefined {
    return this.entries[path];
  }

  set(path: string, etag: string, body: unknown): void {
    const keep = Object.entries({ ...this.entries, [path]: { etag, body } }).slice(-40);
    this.entries = Object.fromEntries(keep);
    if (this.readOnly) return;
    mkdirSync(join(this.path, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(this.path, JSON.stringify(this.entries), { mode: 0o600 });
  }
}
