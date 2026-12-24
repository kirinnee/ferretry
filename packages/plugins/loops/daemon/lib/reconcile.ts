/**
 * FILES AGREE WITH ROWS (PLAN §5 "one switch, rows for the rest"). The YAML `enabled` is the OWNER's switch; pause, halted
 * and done are rows. This keeps the two in step: on boot and on every config event a loop's row follows its file in effect —
 * a file that turns the loop on moves an `off` row to `on`; no file, or `enabled: false`, moves `on`/`paused`/`halted` to
 * `off` (a reboot after `stop` agrees); a paused/halted/done loop is never moved by a file that merely stays enabled.
 *
 * And the two gates before any start (§14 rule 4 and 2b): `startGate` reads the HALT row first — database only, no config,
 * no YAML — then whether the machine file or the project's file has no last-good version (then nothing starts there, and a
 * `blocks` row says why).
 */
import type { ConfigFileStatus, ConfigPort } from '@ferretry/kernel/contract';
import { SHOWN_COMMANDS } from '../../contract/shown-commands.ts';
import {
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  type LoopFile,
  LOOPS_CONFIG,
  type LoopState,
} from '../../contract/index.ts';
import type { LoopsStore } from './store.ts';

/** The move a file asks of a row: only a row in one of `from` moves, and to `to`. */
export interface RowMove {
  readonly from: readonly LoopState[];
  readonly to: LoopState;
}

/** What the file in effect asks of the row (`undefined` file: there is none in effect). */
export const rowMove = (file: Pick<LoopFile, 'enabled'> | undefined): RowMove =>
  file?.enabled === true ? { from: ['off'], to: 'on' } : { from: ['on', 'paused', 'halted'], to: 'off' };

export type StartGate = { readonly open: true } | { readonly open: false; readonly reason: string };

const brokenWithNoLastGood = (status: ConfigFileStatus): boolean => status.state === 'invalid' && !status.inEffect;

/** The sentence a block row carries (§14 rule 2b): fail tight, never open. */
const blockReason = (what: string): string =>
  `${what} does not check and no earlier version of it is in effect, so nothing starts until it is fixed`;

type Reads = Pick<ConfigPort, 'collection' | 'etag' | 'fileState'>;

let syncs = 0;

export class Reconciler {
  constructor(
    private readonly store: LoopsStore,
    private readonly config: Reads,
    private readonly nowMs: () => number,
  ) {}

  /** Every loop file in effect, and every row whose file is gone. A chunk at a time: one `mutate` per loop. */
  async all(): Promise<void> {
    const files = this.config.collection(LOOPS_CONFIG);
    for (const slug of files.keys()) await this.slug(slug);
    let after = 0;
    for (;;) {
      const rows = await this.store.page(undefined, after, 200);
      for (const row of rows) if (!files.has(row.slug)) await this.slug(row.slug);
      const last = rows.at(-1);
      if (last === undefined || rows.length < 200) break;
      after = last.seq;
    }
  }

  /** One loop: its row follows its file. An absent file with no row is nothing to do (a held-new loop has its row already). */
  async slug(slug: string): Promise<void> {
    const file = this.config.collection(LOOPS_CONFIG).get(slug);
    if (file === undefined && (await this.store.bySlug(slug)) === undefined) return;
    const etag = await this.config.etag(LOOPS_CONFIG, slug);
    const move = rowMove(file);
    const marks = move.from.map(() => '?').join(',');
    const statements =
      file === undefined
        ? [
            { sql: 'UPDATE loops SET config_etag = ? WHERE slug = ?', params: [etag, slug] },
            {
              sql: `UPDATE loops SET state = ? WHERE slug = ? AND state IN (${marks})`,
              params: [move.to, slug, ...move.from],
            },
          ]
        : [
            {
              sql: `INSERT INTO loops (slug, project, state, creator, config_etag) VALUES (?, ?, 'off', 'owner', ?)
                      ON CONFLICT (slug) DO UPDATE SET project = excluded.project, config_etag = excluded.config_etag`,
              params: [slug, file.project, etag],
            },
            {
              sql: `UPDATE loops SET state = ? WHERE slug = ? AND state IN (${marks})`,
              params: [move.to, slug, ...move.from],
            },
          ];
    syncs += 1;
    await this.store.writeSelf(
      `sync:${slug}:${String(this.nowMs())}:${String(syncs)}`,
      { slug, etag, enabled: file?.enabled ?? null, project: file?.project ?? null },
      statements,
      { entity: 'loop', id: slug },
    );
  }

  /** Records why a scope starts nothing, or clears it: called when a machine or project file's state moves, and by the gate. */
  async note(scope: string, status: ConfigFileStatus, what: string): Promise<void> {
    const broken = brokenWithNoLastGood(status);
    syncs += 1;
    await this.store.writeSelf(
      `block:${scope}:${String(this.nowMs())}:${String(syncs)}`,
      { scope, broken },
      broken
        ? [
            {
              sql: 'INSERT INTO blocks (scope, reason, since) VALUES (?, ?, ?) ON CONFLICT (scope) DO UPDATE SET reason = excluded.reason',
              params: [scope, blockReason(what), this.nowMs()],
            },
          ]
        : [{ sql: 'DELETE FROM blocks WHERE scope = ?', params: [scope] }],
      { entity: 'loop', id: `block:${scope}` },
    );
  }

  /**
   * May a loop of `project` START now? The halt row first (no config read, no YAML), then the two files' standing. A refusal is
   * returned with its reason (the runner writes it on a `skipped` run: silence is never health). The `blocks` rows are kept in
   * step here too, so a file fixed since the last event does not leave a stale reason behind.
   */
  async startGate(project: string): Promise<StartGate> {
    const halt = await this.store.halt();
    if (halt !== undefined)
      return { open: false, reason: `all loops are halted (by ${halt.by}); \`${SHOWN_COMMANDS.loopHalt()}\` lifts it` };
    const scopes = [
      { scope: 'machine', what: 'loops.yaml', status: this.config.fileState(LOOP_CEILING_CONFIG) },
      {
        scope: project,
        what: `the loop settings of project ${project}`,
        status: this.config.fileState(LOOP_PROJECTS_CONFIG, project),
      },
    ];
    const blocks = await this.store.blocks();
    let refusal: string | undefined;
    for (const { scope, what, status } of scopes) {
      if (brokenWithNoLastGood(status)) {
        if (!blocks.has(scope)) await this.note(scope, status, what);
        refusal ??= blocks.get(scope) ?? blockReason(what);
      } else if (blocks.has(scope)) {
        await this.note(scope, status, what);
      }
    }
    return refusal === undefined ? { open: true } : { open: false, reason: refusal };
  }
}
