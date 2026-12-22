import path from 'node:path';
import { SCRATCH_MAX_SEEN, SCRATCH_MAX_TRASH, type ScratchDocument } from '../../../contract/state.ts';
import type { ScratchTrashCandidate, ScratchTrashRequest, TrashedScratch } from '../../../contract/scratch-trash.ts';
import type { TrashAuthorization } from '../../../contract/worktree-trash.ts';
import { WorktreeError } from '../worktrees/errors.ts';
import {
  conversationUnit,
  heldPath,
  sessionNameOf,
  SCRATCH_ENDED_KEEP_MS,
  SCRATCH_TRASH_KEEP_MS,
  unitOf,
  type ScratchUnit,
} from './policy.ts';
import type { OwnerFact, ScratchDisk, ScratchRegistry, ScratchRoster } from './ports.ts';

type Row = ScratchDocument['trash'][number];

interface ScratchNeeds {
  /** `/tmp/claude-<uid>`. */
  readonly base: string;
  readonly registry: ScratchRegistry;
  readonly disk: ScratchDisk;
  /** The ferrets this daemon knows. With `owner`, that ferret's fact is read afresh and included. */
  readonly roster: (owner?: string) => Promise<ScratchRoster>;
  /** Live local ferrets that could have a scratch folder: their id and the conversation the record names. */
  readonly live: () => Promise<readonly { readonly id: string; readonly conversation: string | undefined }[]>;
  /** What the ferret's own transcript names (`Harness.scratchFolder`). */
  readonly named: (ferret: string) => Promise<{ readonly conversation: string; readonly path: string } | undefined>;
  /** Whether a process has the folder as its working folder or holds a file in it; `undefined` when that cannot be told. */
  readonly inUse: (folder: string) => Promise<boolean | undefined>;
  readonly clock: { readonly nowMs: () => number };
  /** One act at a time, as the worktree trash's queue. */
  readonly exclusive: <T>(act: () => Promise<T>) => Promise<T>;
  readonly kept?: (path: string, reason: string) => void;
}

const refuse = (message: string): never => {
  throw new WorktreeError('unsafe_remove', message);
};
const refuseUnauthorized = (): never => refuse('no longer authorized; nothing was done');
/** The caller's answers; anything but a clear yes, a throw included, is a no. */
const stillAuthorized = (authorization: TrashAuthorization): boolean => {
  try {
    return authorization.authorized() === true;
  } catch {
    return false;
  }
};
const confirmed = async (authorization: TrashAuthorization): Promise<boolean> =>
  (await (async () => await authorization.confirm())().catch(() => false)) === true && stillAuthorized(authorization);

const view = (row: Row): TrashedScratch => ({
  path: row.path,
  owner: row.ferret,
  trashedAt: row.trashedAt,
  expiresAt: new Date(Date.parse(row.trashedAt) + SCRATCH_TRASH_KEEP_MS).toISOString(),
  phase: row.phase,
});
const MAX_RECORDED_PER_LOOK = 50;
/** A purge asks the caller again at least this often while it walks. */
const CONFIRM_EVERY_MS = 1_000;

/**
 * Claude Code's scratch folders of finished ferrets, through the worktree trash's act: a journal row BEFORE every move, the
 * caller's `TrashAuthorization` asked afresh and again synchronously before every rename and unlink, identity-bound
 * (`device:inode`) rename and removal through the kernel's narrow `scratch` root. This class decides WHICH folders; it deletes
 * nothing itself and holds no path it was not given by a proof.
 */
/** The owners blessed (kept) right now, read strictly: a list that cannot be read throws and keeps everything. */
export type Blessed = () => Promise<ReadonlySet<string>>;

export class ScratchTrash {
  private purging: Promise<void> | undefined;
  private recordAfter: string | undefined;
  constructor(private readonly needs: ScratchNeeds) {}

  // ─── ownership ───────────────────────────────────────────────────────────────────────────────────────────────

  /** An ended owner: stopped over seven days ago, archived (so pinned, on a task or on an open agenda item is not), autonomous, on this machine, not adopted. */
  private ended(fact: OwnerFact): boolean {
    return (
      fact.state === 'stopped' &&
      fact.endedAtMs !== undefined &&
      Number.isFinite(fact.endedAtMs) &&
      this.needs.clock.nowMs() - fact.endedAtMs > SCRATCH_ENDED_KEEP_MS &&
      fact.archived &&
      fact.mode === 'auto' &&
      (fact.birth === 'agent' || fact.birth === 'daemon') &&
      fact.machine === undefined &&
      fact.folder !== undefined &&
      !fact.adopted
    );
  }

  /** The units one ended ferret can be proved to own, from its record and what was recorded while it lived. */
  private unitsOf(owner: OwnerFact, doc: ScratchDocument): readonly ScratchUnit[] {
    const named =
      owner.conversation === undefined
        ? undefined
        : conversationUnit(this.needs.base, owner.folder!, owner.conversation);
    return [
      ...(named === undefined ? [] : [named]),
      ...doc.seen.flatMap(row => (row.ferret === owner.id ? [unitOf(this.needs.base, row.path) ?? []].flat() : [])),
    ];
  }

  /** Throws unless EXACTLY this ferret provably owns this unit now. Returns the conversation its journal row names. */
  private prove(
    unit: ScratchUnit,
    ownerId: string,
    roster: ScratchRoster,
    doc: ScratchDocument,
    endedAt?: string,
  ): { readonly owner: OwnerFact; readonly conversation: string; readonly recorded?: string } {
    if (!roster.complete) return refuse('kept: the ferrets could not all be read');
    const found = roster.facts.filter(fact => fact.id === ownerId);
    const owner = found.length === 1 ? found[0]! : undefined;
    if (owner === undefined || !this.ended(owner))
      return refuse('kept: no ended, archived owner is proved for this folder');
    if (endedAt !== undefined && new Date(owner.endedAtMs!).toISOString() !== endedAt)
      return refuse('kept: the owner changed');
    if (!this.unitsOf(owner, doc).some(own => own.path === unit.path))
      return refuse("kept: this folder is not this ferret's");
    if (unit.kind === 'conversation') {
      if (roster.facts.some(fact => fact.id !== owner.id && fact.conversation === unit.name))
        return refuse('kept: another ferret names the same conversation');
      return { owner, conversation: unit.name };
    }
    const rows = doc.seen.filter(row => row.path === unit.path);
    if (rows.length !== 1 || rows.some(row => row.ferret !== owner.id))
      return refuse('kept: the folder is not recorded for one ferret');
    // `s/<id>` belongs to a CONVERSATION (not a ferret): whoever else names the recorded conversation, live or stopped, shares it.
    const recorded = rows[0]!;
    if (sessionNameOf(recorded.conversation) !== unit.name)
      return refuse('kept: the recorded conversation is not the one this folder is named for');
    if (roster.facts.some(fact => fact.id !== owner.id && fact.conversation === recorded.conversation))
      return refuse('kept: another ferret names the same conversation');
    return { owner, conversation: recorded.conversation, recorded: `${recorded.device}:${recorded.inode}` };
  }

  /** Folders with ONE proven ended owner that exist now. */
  candidates(): Promise<readonly ScratchTrashCandidate[]> {
    return this.needs.exclusive(async () => {
      const roster = await this.needs.roster();
      if (!roster.complete) return [];
      const doc = await this.needs.registry.read();
      const held = new Set(doc.trash.map(row => row.path));
      const out: ScratchTrashCandidate[] = [];
      for (const owner of roster.facts.filter(fact => this.ended(fact))) {
        for (const unit of this.unitsOf(owner, doc)) {
          if (held.has(unit.path)) continue;
          try {
            this.prove(unit, owner.id, roster, doc);
            if ((await this.needs.disk.look(unit.path)).kind === 'directory')
              out.push({ path: unit.path, owner: owner.id, endedAt: new Date(owner.endedAtMs!).toISOString() });
          } catch {
            // Not proved, or not readable: not a candidate.
          }
        }
      }
      return out;
    });
  }

  // ─── move ────────────────────────────────────────────────────────────────────────────────────────────────────

  trash(request: ScratchTrashRequest, authorization: TrashAuthorization): Promise<TrashedScratch> {
    let unauthorized = false;
    const deny = (): never => {
      unauthorized = true;
      return refuseUnauthorized();
    };
    // Synchronous and last: nothing is awaited between this and the system call it guards.
    const permit = () => {
      if (!stillAuthorized(authorization)) deny();
    };
    const allowed = async () => {
      if (!(await confirmed(authorization))) deny();
    };
    return this.needs.exclusive(async () => {
      await allowed();
      const unit = unitOf(this.needs.base, request.path) ?? refuse('not a scratch folder');
      const existing = (await this.needs.registry.read()).trash.find(row => row.path === unit.path);
      if (existing !== undefined) {
        await this.settle(existing);
        const current = (await this.needs.registry.read()).trash.find(row => row.path === unit.path);
        return current === undefined ? refuse('interrupted move abandoned; folder kept') : view(current);
      }
      // Everything is judged again with every proof, and once more immediately before the rename.
      const evidence = async () => {
        await allowed();
        const [roster, doc, look] = await Promise.all([
          this.needs.roster(request.owner),
          this.needs.registry.read(),
          this.needs.disk.look(unit.path),
        ]);
        const proved = this.prove(unit, request.owner, roster, doc, request.endedAt);
        if (look.kind !== 'directory' || look.identity === undefined) return refuse('kept: not a plain folder');
        if (proved.recorded !== undefined && proved.recorded !== look.identity)
          return refuse('kept: not the folder that was recorded');
        if ((await this.needs.inUse(unit.path)) !== false)
          return refuse('kept: a process has it open, or this cannot be told');
        return { ...proved, identity: look.identity };
      };
      const first = await evidence();
      const scan = await this.needs.disk.scan(unit.path);
      if (!scan.ok) return refuse(`kept: ${scan.reason}`);
      if (this.needs.clock.nowMs() - scan.newestMs <= SCRATCH_ENDED_KEEP_MS)
        return refuse('kept: something in it was written in the last seven days');
      const held = heldPath(unit.path, request.owner, first.conversation);
      if ((await this.needs.disk.look(held)).kind !== 'missing') return refuse('kept: the held name is taken');
      const row: Row = {
        ferret: request.owner,
        conversation: first.conversation,
        path: unit.path,
        held,
        ...splitIdentity(first.identity),
        trashedAt: new Date(this.needs.clock.nowMs()).toISOString(),
        endedAt: request.endedAt,
        phase: 'moving',
      };
      // The journal comes first: a failed write moves nothing.
      if ((await this.needs.registry.read()).trash.length >= SCRATCH_MAX_TRASH)
        return refuse('kept: too many folders are held already');
      await this.needs.registry.write(doc => ({ ...doc, trash: [...doc.trash, row] }));
      await this.needs.disk
        .move(
          unit.path,
          held,
          first.identity,
          async () => {
            const again = await evidence();
            if (again.identity !== first.identity) refuse('kept: the folder changed');
          },
          permit,
        )
        .catch(async error => {
          // Only an authorization that turned to no is settled here; any other failure may be a crash, left to the next settle.
          if (unauthorized) await this.settleQuietly(unit.path);
          throw error;
        });
      await this.settle(row);
      const current = (await this.needs.registry.read()).trash.find(entry => entry.path === unit.path);
      return current === undefined
        ? refuse('the folder changed during the move; it was put back and kept')
        : view(current);
    });
  }

  private async settleQuietly(unitPath: string): Promise<void> {
    try {
      const row = (await this.needs.registry.read()).trash.find(entry => entry.path === unitPath);
      if (row?.phase === 'moving') await this.settle(row);
    } catch {
      // Unproved: the journal stays, and the next settle decides.
    }
  }

  // ─── states ──────────────────────────────────────────────────────────────────────────────────────────────────

  private identityOf(row: Row): string {
    return `${row.device}:${row.inode}`;
  }

  /** Where the journalled folder is NOW: held, at its own name, or gone. A third incarnation at either name refuses. */
  private async location(row: Row): Promise<'held' | 'original' | 'gone'> {
    const [original, held] = await Promise.all([this.needs.disk.look(row.path), this.needs.disk.look(row.held)]);
    if (held.kind !== 'missing') {
      if (held.kind === 'directory' && held.identity === this.identityOf(row)) return 'held';
      return refuse('the held name holds something else; kept');
    }
    if (original.kind === 'missing') return 'gone';
    if (original.kind === 'directory' && original.identity === this.identityOf(row)) return 'original';
    return refuse('the folder at its own name is not the recorded one; kept');
  }

  /** Closes a journal row. `forgotten`: the folder is gone for good, so what was recorded about it goes too; a folder put back keeps its record. */
  private async drop(row: Row, forgotten = false): Promise<void> {
    await this.needs.registry.write(doc => ({
      seen: forgotten ? doc.seen.filter(entry => entry.path !== row.path) : doc.seen,
      trash: doc.trash.filter(entry => entry.path !== row.path),
    }));
  }
  private async phase(row: Row, phase: Row['phase']): Promise<Row> {
    const next = { ...row, phase };
    await this.needs.registry.write(doc => ({
      ...doc,
      trash: doc.trash.map(entry => (entry.path === row.path ? next : entry)),
    }));
    return next;
  }

  /** After the rename, look again at what moved: anything written since, or a process holding it, sends it back. */
  private async unchanged(row: Row): Promise<boolean> {
    const scan = await this.needs.disk.scan(row.held).catch(() => undefined);
    return (
      scan?.ok === true &&
      this.needs.clock.nowMs() - scan.newestMs > SCRATCH_ENDED_KEEP_MS &&
      (await this.needs.inUse(row.held)) === false
    );
  }

  private async settle(row: Row): Promise<void> {
    if (row.phase === 'moving') {
      const at = await this.location(row);
      if (at === 'held' && (await this.unchanged(row))) await this.phase(row, 'held');
      else if (at === 'held') {
        await this.needs.disk.put(row.held, row.path, this.identityOf(row));
        await this.drop(row);
      } else {
        // Never moved, or gone by itself: nothing is held, the row is closed.
        if (at === 'gone') this.needs.kept?.(row.path, 'the folder was gone before it could be held');
        await this.drop(row, at === 'gone');
      }
    } else if (row.phase === 'restoring') {
      if ((await this.location(row)) === 'held') {
        // A put-back that lost the race to a folder Claude made at the name: both stay, and the row is held again (never stuck).
        if ((await this.needs.disk.look(row.path)).kind !== 'missing') {
          await this.phase(row, 'held');
          return;
        }
        await this.needs.disk.put(row.held, row.path, this.identityOf(row));
      }
      await this.drop(row);
    }
  }

  list(): Promise<readonly TrashedScratch[]> {
    return this.needs.exclusive(async () => (await this.needs.registry.read()).trash.map(view));
  }

  restore(unitPath: string): Promise<void> {
    return this.needs.exclusive(async () => {
      const row = (await this.needs.registry.read()).trash.find(entry => entry.path === unitPath);
      if (row === undefined || row.phase === 'purging') return refuse('this folder is not restorable');
      const at = await this.location(row);
      if (at !== 'held') return refuse('nothing is held under that name');
      if ((await this.needs.disk.look(row.path)).kind !== 'missing')
        return refuse('the original name is not free; trash kept');
      const restoring = await this.phase(row, 'restoring');
      await this.needs.disk.put(restoring.held, restoring.path, this.identityOf(restoring));
      await this.drop(restoring);
    });
  }

  // ─── purge ───────────────────────────────────────────────────────────────────────────────────────────────────

  purge(authorization: TrashAuthorization, blessed?: Blessed): Promise<void> {
    this.purging ??= this.purgeOnce(authorization, blessed).finally(() => {
      this.purging = undefined;
    });
    return this.purging;
  }

  private purgeOnce(authorization: TrashAuthorization, blessed: Blessed | undefined): Promise<void> {
    const allowed = async () => {
      if (!(await confirmed(authorization))) refuseUnauthorized();
    };
    const permit = () => {
      if (!stillAuthorized(authorization)) refuseUnauthorized();
    };
    return this.needs.exclusive(async () => {
      if (!(await confirmed(authorization))) return;
      for (const listed of (await this.needs.registry.read()).trash) {
        if (!(await confirmed(authorization))) return;
        await this.purgeOne(listed, allowed, permit, blessed).catch(error =>
          this.needs.kept?.(
            listed.path,
            error instanceof WorktreeError ? error.message : 'the trash could not be verified',
          ),
        );
      }
    });
  }

  /**
   * The whole ownership proof again, for the purge: every ferret read, exactly one owner, still ended and archived with the end
   * time the journal names, no other ferret naming the conversation, the folder still this ferret's, and no blessing. A ferret that
   * came back to life, or whose owner is blessed meanwhile, answers 'back' (its folder is put back); anything else unknown,
   * incomplete or changed throws a refusal. Absence is not proof.
   */
  private async recheck(row: Row, blessed: Blessed | undefined): Promise<'ok' | 'back'> {
    const roster = await this.needs.roster(row.ferret);
    if (!roster.complete) return refuse('kept: the ferrets could not all be read');
    const owners = roster.facts.filter(fact => fact.id === row.ferret);
    if (owners.length !== 1) return refuse('kept: the owner is not proved');
    const blessing = blessed === undefined ? new Set<string>() : await blessed();
    // Running again, blessed, or no longer archived (pinned, put on a task or an agenda item): its folder goes back, not into hiding.
    if (owners[0]!.state !== 'stopped' || blessing.has(row.ferret) || !owners[0]!.archived) return 'back';
    const unit = unitOf(this.needs.base, row.path);
    if (unit === undefined) return refuse('kept: this is not a scratch folder');
    const doc = await this.needs.registry.read();
    // Another ferret that now names the folder's conversation (continuing it): the folder is that ferret's too, so it goes back.
    const named =
      unit.kind === 'conversation' ? unit.name : doc.seen.find(entry => entry.path === unit.path)?.conversation;
    if (named !== undefined && roster.facts.some(fact => fact.id !== row.ferret && fact.conversation === named))
      return 'back';
    this.prove(unit, row.ferret, roster, doc, row.endedAt);
    return 'ok';
  }

  /** Puts a held folder back for an owner that is running again or blessed: only into a free name, and never one half removed. */
  private async putBack(row: Row): Promise<void> {
    if ((await this.needs.disk.look(row.path)).kind !== 'missing' || row.phase === 'purging')
      return refuse('kept: the owner is running again, blessed, kept alive or no longer provably ended');
    const restoring = await this.phase(row, 'restoring');
    await this.needs.disk.put(restoring.held, restoring.path, this.identityOf(restoring));
    await this.drop(restoring);
  }

  private async purgeOne(
    listed: Row,
    allowed: () => Promise<void>,
    permit: () => void,
    blessed: Blessed | undefined,
  ): Promise<void> {
    let row = listed;
    await this.settle(row);
    const current = (await this.needs.registry.read()).trash.find(entry => entry.path === row.path);
    if (current === undefined) return;
    row = current;
    if (this.needs.clock.nowMs() - Date.parse(row.trashedAt) < SCRATCH_TRASH_KEEP_MS) return;
    if (!['held', 'purge-pending', 'purging'].includes(row.phase)) return;
    if ((await this.location(row)) === 'gone') {
      // Gone by itself (a boot's /tmp clean, a 30-day rule): the row closes, with no endless retry.
      this.needs.kept?.(row.path, 'the held folder vanished by itself');
      return await this.drop(row, true);
    }
    // The owner is proved again before anything else is looked at, and once more as the very first act of the walk (beforeDelete).
    if ((await this.recheck(row, blessed)) === 'back') return await this.putBack(row);
    if ((await this.needs.inUse(row.held)) !== false)
      return refuse('a process has it open, or this cannot be told; kept');
    const scan = await this.needs.disk.scan(row.held);
    if (!scan.ok) return refuse(`kept: ${scan.reason}`);
    if (row.phase === 'held') {
      permit();
      // Permission gone during the proofs: nothing is recorded, so the folder stays restorable.
      row = await this.phase(row, 'purge-pending');
      // The journal write is asynchronous: ask again now that it has landed, before any delete.
      permit();
    }
    let confirmedAt = this.needs.clock.nowMs();
    let proved = false;
    let latest = row;
    const result = await this.needs.disk.remove(row.held, this.identityOf(row), {
      resumed: row.phase === 'purging',
      permit,
      beforeDelete: async () => {
        const now = this.needs.clock.nowMs();
        if (!proved || now - confirmedAt >= CONFIRM_EVERY_MS) {
          confirmedAt = now;
          await allowed();
          // Before the first delete, then every second: a ferret revived or blessed meanwhile stops the walk (the next pass puts it back).
          if ((await this.recheck(latest, blessed)) === 'back') refuse('kept: the owner is running again or blessed');
          proved = true;
          const again = (await this.needs.registry.read()).trash.find(entry => entry.path === latest.path);
          if (again === undefined || again.phase === 'moving' || again.phase === 'restoring')
            refuse('the trash row changed');
        }
      },
      afterDelete: async relative => {
        if (relative === '') await this.drop(latest, true);
        else if (latest.phase !== 'purging') latest = await this.phase(latest, 'purging');
      },
    });
    if (result === 'already_missing') await this.drop(latest, true);
  }

  // ─── what a live ferret's transcript names ───────────────────────────────────────────────────────────────────

  /** Remembers `s/<id>`, from a transcript, only in the exact shape, for the ferret's CURRENT conversation, while it lives. */
  record(authorization: TrashAuthorization): Promise<void> {
    return this.needs.exclusive(async () => {
      const live = await this.needs.live();
      const from = this.recordAfter === undefined ? 0 : live.findIndex(row => row.id > this.recordAfter!);
      const round = [...live.slice(from < 0 ? 0 : from), ...live.slice(0, from < 0 ? 0 : from)].slice(
        0,
        MAX_RECORDED_PER_LOOK,
      );
      for (const ferret of round) {
        if (!(await confirmed(authorization))) return;
        this.recordAfter = ferret.id;
        try {
          const named = await this.needs.named(ferret.id);
          if (named === undefined || named.conversation !== ferret.conversation) continue;
          if (path.basename(named.path) !== 'scratchpad') continue;
          const unit = unitOf(this.needs.base, path.dirname(named.path));
          if (unit?.kind !== 'session' || sessionNameOf(named.conversation) !== unit.name) continue;
          const look = await this.needs.disk.look(unit.path);
          if (look.kind !== 'directory' || look.identity === undefined) continue;
          const [device, inode] = look.identity.split(':') as [string, string];
          await this.needs.registry.write(doc =>
            doc.seen.length >= SCRATCH_MAX_SEEN ||
            doc.seen.some(row => row.ferret === ferret.id && row.path === unit.path)
              ? doc
              : {
                  ...doc,
                  seen: [
                    ...doc.seen,
                    {
                      ferret: ferret.id,
                      conversation: named.conversation,
                      path: unit.path,
                      device,
                      inode,
                      seenAt: new Date(this.needs.clock.nowMs()).toISOString(),
                    },
                  ],
                },
          );
        } catch {
          // This ferret's folder is not recorded this time; nothing about it is ever guessed.
        }
      }
    });
  }
}

function splitIdentity(identity: string): { readonly device: string; readonly inode: string } {
  const [device, inode] = identity.split(':') as [string, string];
  return { device, inode };
}
