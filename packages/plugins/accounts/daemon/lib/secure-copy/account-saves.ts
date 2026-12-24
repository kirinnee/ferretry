import { randomBytes } from 'node:crypto';
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { AuditDetail } from '@ferretry/core-gate/contract';
import {
  type AccountId,
  AccountIdSchema,
  type AccountSwitch,
  type CopyName,
  type CopySaveId,
  CopySaveIdSchema,
  signInApprovalKey,
} from '../../../contract/index.ts';
import {
  type AccountRecord,
  type AccountSummary,
  type CopySaveView,
  type PutAccountRequest,
  type SaveCopyRequest,
} from '../../../contract/routes/index.ts';
import type { AccountDraft } from '../accounts.ts';
import type { AuditSink, ClockPort } from '../local-ports.ts';
import { SecureCopyError } from './errors.ts';
import { hostOfOrigin } from './suggested-names.ts';
import type { SecureCopyService } from './service.ts';

/**
 * A SECURE COPY SAVED ONTO AN ACCOUNT (docs/secure-copy.md, "Onto an account"): the ferret names an account (or a new
 * "API key" account) and a field; the OWNER decides with one Save; this service writes the value itself, through the
 * account directory's own seal path, inside ONE turn of that directory.
 *
 * - The value is opened (`SecureCopyService.open`, bound to the capture) only inside the write, after every refusal check,
 *   and never leaves it: no result, audit line, list or ask carries it, a prefix of it or a digest of it.
 * - A ferret's credential cannot Save: the routes are a person's (manifest `caller: 'person'`), and the ferret only ever
 *   raises.
 * - Nothing is written when the account moved since the save was drawn (`changed`), or the copy is gone.
 * - A pending save lives in memory only: a restart drops it, as it drops the copy.
 */

/** What the daemon knows of the ferret's project: the accounts it uses and the browser profile it signs in from. */
interface CopySaveProject {
  readonly accounts: readonly string[];
  readonly profile: string;
}

/** The account directory's side of a save. */
interface CopySaveDirectory {
  list(): Promise<{ readonly accounts: readonly AccountSummary[] }>;
  transact<T>(work: (draft: AccountDraft) => Promise<T> | T): Promise<T>;
  applyAccount(draft: AccountDraft, id: AccountId, change: PutAccountRequest): Promise<AccountRecord>;
  freshSignInId(draft: Pick<AccountDraft, 'signIns'>): string;
}

interface CopySaveAsks {
  raise(
    ferret: string,
    raise: {
      readonly key: string;
      readonly kind: 'permission';
      /** What the ferret wants, to follow its name in the title. */
      readonly ferretDoes: string;
      /** One sentence: what a yes does. */
      readonly why: string;
      readonly context: string;
      readonly howToResolve: string;
    },
  ): Promise<{ ok: true; id: string } | { ok: false; message: string }>;
  close(id: string, reason: 'expired' | 'withdrawn' | 'source-gone', note?: string): Promise<void>;
}

export interface CopyAccountSavesDeps {
  readonly clock: ClockPort;
  readonly copies: Pick<SecureCopyService, 'describe' | 'open' | 'used'>;
  readonly directory: CopySaveDirectory;
  /** The project the ferret works on, or `undefined` for an Unfiled ferret or when Projects is off. */
  readonly projectOf: (ferret: string) => Promise<CopySaveProject | undefined>;
  /** The account's ferret switch as it stands now. */
  readonly switchOf: (account: AccountId) => AccountSwitch | Promise<AccountSwitch>;
  readonly asks: CopySaveAsks;
  readonly audit: AuditSink;
  readonly newId?: () => string;
  /** How long a save waits for the owner. */
  readonly waitMs?: number;
}

const DEFAULT_FIELD_LABEL = 'API key';
/** The profile an Unfiled ferret, or a project that names none, signs in from (adapters/pending-reads.ts). */
const DEFAULT_SIGN_IN_PROFILE = 'agent';
/** What the closed ask says, from the daemon's own knowledge: never the account's or the copy's facts. */
const CLOSING_WORDS: Readonly<Record<Exclude<CopyState, 'pending'>, string>> = {
  saved: 'The owner saved it.',
  declined: 'The owner declined.',
  expired: 'The save ran out of time.',
  changed: 'The account changed, so nothing was written.',
  gone: 'The copy did not last.',
};
const STALE_WORDS = 'that account changed since the request was drawn: look at it again, then Save.';
const WAIT_MS = 15 * 60 * 1000;
const MAX_VALUE = 1_024;
const MAX_PENDING_PER_FERRET = 8;

interface Pending {
  readonly id: CopySaveId;
  readonly ferret: string;
  readonly name: CopyName;
  readonly capturedAt: string;
  readonly host: string | undefined;
  readonly length: number;
  /** The existing account, or the new one's handle and label. */
  account: { readonly id: AccountId; readonly label: string; readonly isNew: boolean };
  field: string;
  readonly project: CopySaveProject | undefined;
  /** The account's `updatedAt` when this was drawn: a different one at Save means it moved. */
  drawnAt: string | undefined;
  readonly raisedAt: string;
  readonly expiresAt: string;
  state: CopyState;
  ask: string | undefined;
  /** The owner picked the account or named it on the card: its handle is chosen again when it is written. */
  renamed?: boolean;
  /** The one answer being worked out: a second card's Save or Decline joins it instead of racing it. */
  deciding?: Promise<CopySaveView>;
}
/** A destination as ONE decision carries it into the write: never read from the shared record while it awaits. */
interface Destination {
  readonly account: Pending['account'];
  readonly field: string;
  readonly drawnAt: string | undefined;
  readonly renamed: boolean;
}
type CopyState = CopySaveView['state'];

const foldedLabel = (label: string): string => label.normalize('NFKC').toLowerCase();

/** A handle for a new account: its name as upper-case words, free in `taken`. */
export function freshAccountHandle(label: string, taken: ReadonlySet<string>): AccountId {
  const base =
    label
      .normalize('NFKD')
      .toUpperCase()
      .replaceAll(/[^A-Z0-9]+/gu, '_')
      .replaceAll(/^_+|_+$/gu, '')
      .slice(0, 48) || 'API_KEY';
  const start = /^[A-Z]/u.test(base) ? base : `A_${base}`;
  for (let n = 1; ; n += 1) {
    const handle = AccountIdSchema.parse(n === 1 ? start : `${start}_${String(n)}`);
    if (!taken.has(handle)) return handle;
  }
}

export class CopyAccountSaves {
  private readonly pending = new Map<string, Pending>();
  private readonly newId: () => string;
  private readonly waitMs: number;

  constructor(private readonly deps: CopyAccountSavesDeps) {
    this.newId = deps.newId ?? (() => `cs_${randomBytes(12).toString('hex')}`);
    this.waitMs = deps.waitMs ?? WAIT_MS;
  }

  /**
   * A ferret's ask: validates everything it can say no to now, draws the save and raises the owner's ask. The same copy
   * asked for the same place again answers where the first stands (so a ferret learns the outcome by asking again).
   */
  async raise(
    ferret: string,
    name: CopyName,
    to: {
      readonly account?: string | undefined;
      readonly field?: string | undefined;
      readonly name?: string | undefined;
    },
  ): Promise<string> {
    this.sweep();
    const copy = this.deps.copies.describe(ferret, name);
    if (copy === undefined)
      throw new SecureCopyError('not_found', `sealed:${name} is not a live copy: capture it again first.`);
    const field = (to.field ?? DEFAULT_FIELD_LABEL).trim();
    if (field === '') throw new SecureCopyError('bad_request', 'the field needs a name.');
    if (copy.length > MAX_VALUE)
      throw new SecureCopyError('bad_request', `an account field holds at most ${String(MAX_VALUE)} characters.`);
    const same = [...this.pending.values()].find(
      each => each.ferret === ferret && each.name === name && each.capturedAt === copy.capturedAt,
    );
    if (same !== undefined) return this.standing(same);
    if (
      [...this.pending.values()].filter(each => each.ferret === ferret && each.state === 'pending').length >=
      MAX_PENDING_PER_FERRET
    )
      throw new SecureCopyError('capacity', 'the owner already has several saves waiting from you; wait for them.');
    const project = await this.deps.projectOf(ferret).catch(() => undefined);
    const listing = await this.deps.directory.list();
    const host = hostOfOrigin(copy.from.origin);
    let account: Pending['account'];
    let drawnAt: string | undefined;
    if (to.account === undefined) {
      if (host === undefined)
        throw new SecureCopyError(
          'bad_request',
          'a new account is named by the site the copy came from, and this copy has none: name an existing account.',
        );
      const label = (to.name ?? host).trim();
      const taken = new Set(listing.accounts.map(each => each.id));
      account = { id: freshAccountHandle(label, taken), label, isNew: true };
    } else {
      const id = AccountIdSchema.parse(to.account);
      const found = await this.eligible(id, listing.accounts, project);
      account = { id, label: found.label, isNew: false };
      drawnAt = found.updatedAt;
    }
    const now = this.deps.clock.now();
    const id = CopySaveIdSchema.parse(this.newId());
    const save: Pending = {
      id,
      ferret,
      name,
      capturedAt: copy.capturedAt,
      host,
      length: copy.length,
      account,
      field,
      project,
      drawnAt,
      raisedAt: now,
      expiresAt: new Date(Date.parse(now) + this.waitMs).toISOString(),
      state: 'pending',
      ask: undefined,
    };
    this.pending.set(id, save);
    const place = account.isNew ? `a new API key account, ${account.label}` : account.label;
    const asked = await this.deps.asks.raise(ferret, {
      key: signInApprovalKey({ kind: 'copy-save', id }),
      kind: 'permission',
      ferretDoes: 'asks to save a copy',
      // The account a copy lands on is the one thing the owner must be sure of: whole in the first detail, cut at a word here.
      why: `Save the copied text as ${clipAtWord(field, 40)} on ${clipAtWord(place, 70)}? Nothing is saved until you tap Save.`,
      context: [
        `Account: ${place}`,
        `Field: ${field}`,
        `${String(copy.length)} characters${host === undefined ? '' : `, copied on ${host}`}.`,
        'Nothing is saved until you tap Save.',
      ].join('\n'),
      howToResolve: 'Open the request: Save keeps it on the account, Decline saves nothing.',
    });
    if (!asked.ok) {
      this.pending.delete(id);
      throw new SecureCopyError('unavailable', 'the owner could not be asked: nothing was saved.');
    }
    save.ask = asked.id;
    await this.record('requested', save, 'succeeded');
    return `Asked the owner to save sealed:${name} as ${field} on ${place} (${id}). It is saved only when they tap Save; ask again with the same call to learn where it stands. Do not type the value anywhere yourself.`;
  }

  /** The account a copy may land on, or the sentence that says why not: one of the ferret's project's, not set to Use automatically. */
  private async eligible(
    id: AccountId,
    accounts: readonly AccountSummary[],
    project: CopySaveProject | undefined,
  ): Promise<AccountSummary> {
    const found = accounts.find(each => each.id === id);
    if (found === undefined)
      throw new SecureCopyError('forbidden', "that is not an account this ferret's project uses.");
    await this.allowed(id, project);
    if (found.kind === 'authenticator' || found.kind === 'recovery-codes' || found.kind === 'secure-note')
      throw new SecureCopyError('bad_request', 'a field cannot be saved onto that kind of account.');
    return found;
  }

  /** The project's membership and the account's switch as they stand NOW: the part of eligibility that moves without the account. */
  private async allowed(id: AccountId, project: CopySaveProject | undefined): Promise<void> {
    if (project === undefined || !project.accounts.includes(id))
      throw new SecureCopyError('forbidden', "that is not an account this ferret's project uses.");
    if ((await this.deps.switchOf(id)) === 'auto')
      throw new SecureCopyError(
        'forbidden',
        'that account is set to Use automatically; the owner must set it to Ask first before a copy can be saved onto it.',
      );
  }

  /** The ferret's project as it stands now, not as it stood when the ferret asked (`undefined` for an Unfiled ferret). */
  private async liveProject(save: Pending): Promise<CopySaveProject | undefined> {
    return save.project === undefined ? undefined : await this.deps.projectOf(save.ferret).catch(() => undefined);
  }

  private standing(save: Pending): string {
    const place = save.account.isNew ? `the new account ${save.account.label}` : save.account.label;
    switch (save.state) {
      case 'pending':
        return `The owner has not answered yet (${save.id}): sealed:${save.name} is waiting to be saved as ${save.field} on ${place}.`;
      case 'saved':
        return `saved as ${save.field} on ${place}`;
      case 'declined':
        return `The owner declined: sealed:${save.name} was not saved.`;
      case 'expired':
        return 'The owner did not answer in time: nothing was saved. Ask again if it is still needed.';
      case 'changed':
        return `The account changed before the owner saved: nothing was written. Ask again.`;
      case 'gone':
        return `sealed:${save.name} is gone: nothing was saved. Capture it again.`;
    }
  }

  /** The saves still waiting, oldest first, each as the card draws it. */
  async list(): Promise<readonly CopySaveView[]> {
    this.sweep();
    const waiting = [...this.pending.values()].filter(each => each.state === 'pending');
    const listing = await this.deps.directory.list();
    return await Promise.all(
      waiting.map(async each => await this.view(each, listing.accounts, await this.liveProject(each))),
    );
  }

  async find(id: string): Promise<CopySaveView | undefined> {
    this.sweep();
    const save = this.pending.get(id);
    if (save === undefined) return undefined;
    return await this.shown(save);
  }

  private async choosable(account: AccountSummary, project: CopySaveProject | undefined): Promise<boolean> {
    try {
      await this.eligible(account.id, [account], project);
      return true;
    } catch {
      return false;
    }
  }

  private async view(
    save: Pending,
    accounts: readonly AccountSummary[],
    project: CopySaveProject | undefined,
  ): Promise<CopySaveView> {
    const choosable = new Set<AccountId>();
    for (const each of accounts) if (await this.choosable(each, project)) choosable.add(each.id);
    const current = save.account.isNew ? undefined : accounts.find(each => each.id === save.account.id);
    const replaces = current?.extras?.some(each => foldedLabel(each.label) === foldedLabel(save.field)) === true;
    return {
      id: save.id,
      ferret: save.ferret,
      handle: save.name,
      state: save.state,
      ...(save.host === undefined ? {} : { from: save.host }),
      length: save.length,
      account: {
        ...(save.account.isNew ? {} : { id: save.account.id }),
        label: current?.label ?? save.account.label,
        isNew: save.account.isNew,
      },
      field: { label: save.field, replaces },
      profile: project?.profile ?? save.project?.profile ?? DEFAULT_SIGN_IN_PROFILE,
      choices: {
        accounts: accounts
          .filter(each => choosable.has(each.id))
          .map(each => ({
            id: each.id,
            label: each.label,
            fields: (each.extras ?? []).map(extra => extra.label),
            revision: each.updatedAt,
          })),
        canCreate: save.host !== undefined,
      },
      raisedAt: save.raisedAt,
      expiresAt: save.expiresAt,
    };
  }

  /** One decision at a time: the first answer reserves the save before anything awaits, and every other card gets its outcome. */
  private decide(save: Pending, work: () => Promise<CopySaveView>): Promise<CopySaveView> {
    if (save.deciding !== undefined) return save.deciding;
    const run: Promise<CopySaveView> = work().finally(() => {
      if (save.deciding === run) save.deciding = undefined;
    });
    save.deciding = run;
    return run;
  }

  /** The owner's Save. Answers the save as it now stands; a refusal is a sentence and writes nothing. */
  save(id: string, choice: SaveCopyRequest = {}): Promise<CopySaveView> {
    this.sweep();
    const save = this.pending.get(id);
    if (save === undefined) return Promise.reject(new SecureCopyError('not_found', 'there is no such save waiting.'));
    // A write in flight, or one already answered, keeps its answer: a later Save reports it, never overrides it.
    if (save.state !== 'pending') return save.deciding ?? this.shown(save);
    return this.decide(save, () => this.write(save, choice));
  }

  private async write(save: Pending, choice: SaveCopyRequest): Promise<CopySaveView> {
    const dest = await this.applyChoice(save, choice);
    try {
      // After every refusal check above, the value is opened here and only here; `open` is bound to this capture.
      await this.deps.directory.transact(async draft => {
        const value = this.deps.copies.open(save.ferret, save.name, save.capturedAt);
        if (value === undefined) throw new SaveStopped('gone');
        const taken = new Set(Object.keys(draft.accounts));
        if (dest.account.isNew) {
          // A name the owner typed gets its handle now, free in this very turn; the ferret's own was drawn earlier.
          let handle = dest.account.id;
          if (taken.has(handle))
            if (dest.renamed) handle = freshAccountHandle(dest.account.label, taken);
            else throw new SaveStopped('changed');
          const place = { kind: 'site' as const, domains: save.host === undefined ? [] : [save.host], match: [] };
          const record = await this.deps.directory.applyAccount(draft, handle, {
            label: dest.account.label,
            kind: 'api-key',
            extras: [{ label: dest.field, value, sealed: true }],
          });
          if (save.host !== undefined)
            draft.signIns[this.deps.directory.freshSignInId(draft)] = {
              account: record.key,
              place,
              createdAt: draft.at,
              updatedAt: draft.at,
            } as never;
          return;
        }
        // Inside the turn, against what the owner saw: a refusal here leaves the ask pending so the card can be redrawn.
        await this.allowed(dest.account.id, await this.liveProject(save));
        const existing = Object.hasOwn(draft.accounts, dest.account.id) ? draft.accounts[dest.account.id] : undefined;
        if (existing === undefined || existing.updatedAt !== dest.drawnAt)
          throw new SecureCopyError('conflict', STALE_WORDS);
        const held = existing.extras ?? [];
        const match = held.find(each => foldedLabel(each.label) === foldedLabel(dest.field));
        const keep = held
          .filter(each => each !== match)
          .map(each => ({ id: each.id, label: each.label, sealed: each.seal !== undefined }));
        await this.deps.directory.applyAccount(draft, dest.account.id, {
          extras: [
            ...keep,
            { ...(match === undefined ? {} : { id: match.id }), label: dest.field, value, sealed: true },
          ],
        });
      });
    } catch (error) {
      if (error instanceof SaveStopped) {
        save.state = error.state;
        await this.finish(save, error.state);
        throw new SecureCopyError('conflict', this.standing(save));
      }
      throw error;
    }
    this.deps.copies.used(save.ferret, save.name);
    save.state = 'saved';
    await this.finish(save, 'saved');
    return await this.shown(save);
  }

  /**
   * What the owner changed on the card, checked as the ferret's own ask was: the account must be one of the project's
   * (never one set to Use automatically), `'new'` needs the host the copy came from. The ferret's `account` is only the
   * first suggestion. Nothing here reads or writes a value.
   */
  private async applyChoice(save: Pending, choice: SaveCopyRequest): Promise<Destination> {
    const field = choice.field?.trim();
    if (choice.field !== undefined && field === '') throw new SecureCopyError('bad_request', 'the field needs a name.');
    if (choice.account === undefined && choice.name !== undefined && !save.account.isNew)
      throw new SecureCopyError('bad_request', 'a name is for a new account: pick New account first.');
    const listing = await this.deps.directory.list();
    // The project's accounts as they stand now, not as they stood when the ferret asked.
    const project = await this.liveProject(save);
    let account = save.account;
    let drawnAt = save.drawnAt;
    let renamed = save.renamed === true;
    if (choice.account === 'new') {
      if (save.host === undefined)
        throw new SecureCopyError(
          'bad_request',
          'a new account is named by the site the copy came from, and this copy has none.',
        );
      const label = (choice.name ?? save.host).trim();
      if (label === '') throw new SecureCopyError('bad_request', 'the new account needs a name.');
      account = {
        id: freshAccountHandle(label, new Set(listing.accounts.map(each => each.id))),
        label,
        isNew: true,
      };
      drawnAt = undefined;
      renamed = true;
    } else if (choice.account !== undefined || !account.isNew) {
      const target = choice.account ?? account.id;
      if (choice.name !== undefined)
        throw new SecureCopyError('bad_request', 'a name is for a new account: leave it out with an account.');
      // An existing destination is saved only as the owner saw it: the account named back, with the revision drawn.
      if (choice.account !== target || choice.seen === undefined)
        throw new SecureCopyError(
          'bad_request',
          'an account is saved onto only as the request showed it: name the account and the revision it showed.',
        );
      const found = await this.eligible(target, listing.accounts, project);
      if (choice.seen !== found.updatedAt) throw new SecureCopyError('conflict', STALE_WORDS);
      account = { id: found.id, label: found.label, isNew: false };
      drawnAt = choice.seen;
      renamed = false;
    } else if (choice.name !== undefined) {
      const label = choice.name.trim();
      if (label === '') throw new SecureCopyError('bad_request', 'the new account needs a name.');
      account = { ...account, label };
      renamed = true;
    }
    const dest: Destination = { account, field: field ?? save.field, drawnAt, renamed };
    save.account = account;
    save.field = dest.field;
    save.drawnAt = drawnAt;
    save.renamed = renamed;
    return dest;
  }

  /** The owner's Decline: nothing is written. */
  decline(id: string): Promise<CopySaveView> {
    this.sweep();
    const save = this.pending.get(id);
    if (save === undefined) return Promise.reject(new SecureCopyError('not_found', 'there is no such save waiting.'));
    // A write already in flight keeps its answer: a Decline from a second card reports it, never overrides it.
    if (save.state !== 'pending') return save.deciding ?? this.shown(save);
    return this.decide(save, async () => {
      save.state = 'declined';
      await this.finish(save, 'declined');
      return this.shown(save);
    });
  }

  private async shown(save: Pending): Promise<CopySaveView> {
    return await this.view(save, (await this.deps.directory.list()).accounts, await this.liveProject(save));
  }

  /** A ferret that ended takes its waiting saves with it. */
  async ferretEnded(ferret: string): Promise<void> {
    for (const save of [...this.pending.values()])
      if (save.ferret === ferret && save.state === 'pending') {
        save.state = 'gone';
        await this.finish(save, 'gone');
      }
  }

  private sweep(): void {
    const now = Date.parse(this.deps.clock.now());
    for (const save of this.pending.values())
      if (save.state === 'pending' && Date.parse(save.expiresAt) <= now) {
        save.state = 'expired';
        void this.finish(save, 'expired').catch(() => undefined);
      }
  }

  private async finish(save: Pending, state: Exclude<CopyState, 'pending'>): Promise<void> {
    if (save.ask !== undefined)
      await this.deps.asks.close(
        save.ask,
        state === 'saved' || state === 'declined' ? 'withdrawn' : state === 'expired' ? 'expired' : 'source-gone',
        CLOSING_WORDS[state],
      );
  }

  /**
   * The ferret's ask, in the security log: account id, field label and the source host only. The owner's Save is recorded
   * by its own route (`secrets.changed`), so a save is never logged twice.
   */
  private async record(event: 'requested', save: Pending, outcome: 'succeeded'): Promise<void> {
    const detail: AuditDetail = {
      save: event,
      account: save.account.id,
      field: save.field,
      ...(save.host === undefined ? {} : { from: save.host }),
    };
    await this.deps.audit
      .record({
        event: 'secrets.changed',
        actor: { kind: 'host' },
        cause: 'daemon',
        subject: save.account.id,
        outcome,
        detail,
      })
      .catch(() => undefined);
  }
}

class SaveStopped extends Error {
  constructor(readonly state: 'changed' | 'gone') {
    super(state);
  }
}
