import type { StatePort } from '@ferretry/kernel/contract';
import {
  AsksRulesFile,
  type Rule,
  type RuleAction,
  RULE_MAX_CHARACTERS,
  RULE_MOVED_CODE,
  RULE_TOO_LONG_CODE,
  RULES_ENDED_KEPT,
  RULES_IN_FORCE_MAX,
  type RulesDone,
  type RulesFile,
  type RulesRead,
} from '../../../contract/rules.ts';
import { KeyedQueue } from '../keyed-queue.ts';
import type { RuleAgenda } from './agenda.ts';
import { ownerSaidIt } from './source.ts';
import {
  approvedByOwnerText,
  changedByOwnerText,
  ferretChangedNotice,
  removedByOwnerText,
  type RuleNotices,
} from './notices.ts';

/** A refusal with its sentence and the HTTP status it answers with. */
export class RuleRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 503,
    /** A code of its own for a refusal a screen words itself (the page chooses by the code, never by the sentence). Absent: the route's general one. */
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Who acts: the ferret on its own rules, or the owner (who may read, approve and drop, and change a rule's words). */
export type RuleActor = 'ferret' | 'owner';

/** The same words again, spaces and capitals ignored. */
const normal = (words: string): string => words.toLowerCase().replaceAll(/\s+/gu, ' ').trim();

/**
 * Words are data, never a second line or a heading: no control, format, private-use or unassigned character, no line or paragraph
 * separator, nothing that renders as nothing (the empty braille cell, Hangul fillers, every default-ignorable one) and no blank but the plain space.
 */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u3164\uFFA0]|(?!\u0020)\p{Zs}/u;

/** The words as stored: one line, single spaces, and no `"` (a `"` inside the words would end the quote they are shown in). */
const cleaned = (words: string): string => words.trim().replaceAll(/\s+/gu, ' ').replaceAll('"', "'");

/** The sentence for words that hold a key or secret: the rule says what to do, never the value. */
const SECRET_REFUSAL =
  'a rule cannot hold a key or secret: say what to do and name the secret, never its value (the vault holds the value)';

const UNREADABLE_FILE =
  'the rules file could not be read (it is damaged, or newer than this program) and was left as it is';

const TOO_LONG = `a rule is one plain line, ${String(RULE_MAX_CHARACTERS)} characters at most: the owner's own words, only the part that is the rule`;

const full = (): RuleRefusal =>
  new RuleRefusal(`${String(RULES_IN_FORCE_MAX)} rules are kept already: drop one first`, 409);

/** Every rule that did not end: in force, or waiting for the owner's yes. */
const standing = (file: RulesFile): Rule[] => file.rules.filter(rule => rule.endedAt === undefined);

/** The two lists, never one: what the owner said yes to, and what waits for it. */
const listsOf = (file: RulesFile): { readonly inForce: Rule[]; readonly waiting: Rule[] } => ({
  inForce: standing(file).filter(rule => rule.approvedAt !== undefined),
  waiting: standing(file).filter(rule => rule.approvedAt === undefined),
});

/** Ends the rules `gone` names, each by the rule that took over from it. */
const ending = (rules: readonly Rule[], gone: ReadonlyMap<string, string>, at: string, by: RuleActor): Rule[] =>
  rules.map(rule => {
    const next = gone.get(rule.id);
    return next === undefined || rule.endedAt !== undefined
      ? rule
      : { ...rule, endedAt: at, endedBy: by, replacedBy: next };
  });

/**
 * The owner's yes: every named rule holds from now on, and the one it was written to take over from ends. All of them or none: a rule that ended
 * since the owner saw the list is not what they said yes to, and neither is a list without it. One that holds already is left as it is.
 */
function approving(file: RulesFile, ids: readonly string[], at: string): { next: RulesFile; fresh: Rule[] } | string {
  const wanted = standing(file).filter(rule => ids.includes(rule.id));
  const missing = ids.find(id => !wanted.some(rule => rule.id === id));
  if (missing !== undefined) return missing;
  const waiting = wanted.filter(rule => rule.approvedAt === undefined);
  const gone = new Map(
    waiting.flatMap(rule => (rule.replaces === undefined ? [] : [[rule.replaces, rule.id] as const])),
  );
  const rules = ending(file.rules, gone, at, 'owner').map(rule =>
    waiting.some(each => each.id === rule.id) ? { ...rule, approvedAt: at } : rule,
  );
  return { next: keep({ ...file, rules }), fresh: rules.filter(rule => waiting.some(each => each.id === rule.id)) };
}

/** One ferret's rules in `state/asks/rules/<ferret>.json`: pure rules over the kernel's atomic state port. */
export class RulesService {
  readonly #changes = new KeyedQueue();
  constructor(
    private readonly deps: {
      readonly state: Pick<StatePort, 'read' | 'update' | 'version'>;
      readonly now: () => string;
      /** The optional item this ferret itself chose. No dependency on the Agenda plugin. */
      readonly agenda?: RuleAgenda;
      readonly changed?: () => void;
      /** Who is told when a rule changes. Absent: nobody (a bare rig). A failed notice never undoes the change. */
      readonly notices?: RuleNotices;
      readonly warn?: (message: string) => void;
      /** Whether the words hold a value the vault keeps secret (the kernel's redaction masks it). Absent: nothing is refused for it. */
      readonly holdsSecret?: (words: string) => Promise<boolean>;
      /** What the owner said to a ferret (Conversation's, read late). Absent, or throwing: no rule is confirmed. */
      readonly ownerSaid?: () => ((ferret: string) => Promise<readonly string[]>) | undefined;
    },
  ) {}

  async read(ferret: string, all: boolean): Promise<RulesRead> {
    const read = await this.deps.state.read(AsksRulesFile, ferret);
    if (!read.ok) return { inForce: [], waiting: [], damaged: read.error.sentence };
    // The real state port answers a damaged or newer file (`narrower`) with NO value and no error: a file that is there but gives nothing is said.
    if (read.value === undefined && (await this.fileIsThere(ferret)))
      return { inForce: [], waiting: [], damaged: UNREADABLE_FILE };
    const file = read.value ?? { last: 0, rules: [] };
    return {
      ...listsOf(file),
      ...((await this.shownOn(ferret, file.agendaItem)) ? { agendaItem: file.agendaItem } : {}),
      ...(all ? { ended: file.rules.filter(rule => rule.endedAt !== undefined) } : {}),
    };
  }

  async act(ferret: string, by: RuleActor, action: RuleAction): Promise<RulesDone> {
    return await this.#changes.run(ferret, async () => {
      const done =
        action.action === 'on' ? await this.link(ferret, by, action.item) : await this.apply(ferret, by, action);
      if (action.action !== 'on')
        await this.settled(
          ferret,
          done,
          by === 'owner' && (action.action === 'approve' || action.action === 'replace') ? 'approved' : 'withdrawn',
        );
      this.deps.changed?.();
      const read = await this.read(ferret, false);
      return { ...done, ...(read.agendaItem === undefined ? {} : { agendaItem: read.agendaItem }) };
    });
  }

  private async apply(
    ferret: string,
    by: RuleActor,
    action: Exclude<RuleAction, { action: 'on' }>,
  ): Promise<RulesDone> {
    if (action.action === 'add' && by === 'owner')
      throw new RuleRefusal('a rule is added by the ferret that was given it, not from here', 403);
    if (action.action === 'approve') return await this.approve(ferret, by, action.ids);
    if (action.action !== 'drop') {
      if (HIDDEN.test(action.words))
        throw new RuleRefusal('a rule is one plain line: no line break, control or invisible character', 400);
      const words = cleaned(action.words);
      if (words === '') throw new RuleRefusal('a rule needs its words', 400);
      if (words.length > RULE_MAX_CHARACTERS) throw new RuleRefusal(TOO_LONG, 400, RULE_TOO_LONG_CODE);
    }
    if (action.action !== 'drop' && (await this.holdsSecret(action.words))) throw new RuleRefusal(SECRET_REFUSAL, 400);
    // Where the words come from, decided here and never by the ferret: the owner's own device is the owner's words; a ferret's words are
    // the owner's only when they stand in a message the owner sent it. A read that is not there or fails confirms nothing.
    const source = action.action === 'drop' ? undefined : await this.sourceOf(ferret, by, action.words);
    // An object, not two `let`s: the closure below assigns them, and a `let` would be narrowed to `undefined` after the await.
    const outcome: { done?: RulesDone; refusal?: RuleRefusal; before?: Rule } = {};
    const updated = await this.deps.state.update(
      AsksRulesFile,
      current => {
        const file: RulesFile = current ?? { last: 0, rules: [] };
        const now = standing(file);
        const at = this.deps.now();
        // The owner's own words are their yes; what a ferret writes waits for it.
        const yes = by === 'owner' ? { approvedAt: at } : {};
        if (action.action === 'add') {
          const words = cleaned(action.words);
          const twin = now.find(rule => normal(rule.words) === normal(words));
          if (twin !== undefined) {
            // The same words again, now in the owner's own message: the note says so from now on (same id, nothing new, and no yes).
            if (twin.source === 'ferret-note' && twin.writtenBy === 'ferret' && source === 'owner-message') {
              const raised: Rule = { ...twin, source: 'owner-message' };
              const next: RulesFile = { ...file, rules: file.rules.map(rule => (rule.id === twin.id ? raised : rule)) };
              outcome.done = { rule: raised, same: true, ...listsOf(next) };
              return next;
            }
            outcome.done = { rule: twin, same: true, ...listsOf(file) };
            return current ?? file;
          }
          if (now.length >= RULES_IN_FORCE_MAX) {
            outcome.refusal = full();
            return current ?? file;
          }
          const rule: Rule = {
            id: `R${String(file.last + 1)}`,
            words,
            at,
            writtenBy: by,
            source: source ?? 'ferret-note',
            ...yes,
          };
          const next = keep({ ...file, last: file.last + 1, rules: [...file.rules, rule] });
          outcome.done = { rule, ...listsOf(next) };
          return next;
        }
        const target = now.find(rule => rule.id === action.id);
        if (target === undefined) {
          outcome.refusal = new RuleRefusal(`there is no rule ${action.id} now`, 404);
          return current ?? file;
        }
        if (by === 'ferret' && action.action === 'drop' && target.writtenBy === 'owner') {
          outcome.refusal = new RuleRefusal(
            `${target.id} was set by the owner: a ferret does not drop it; ask on the agenda`,
            403,
          );
          return current ?? file;
        }
        outcome.before = target;
        const ended = { endedAt: at, endedBy: by } as const;
        if (action.action === 'drop') {
          const next = keep({
            ...file,
            rules: file.rules.map(rule =>
              rule.id === target.id ? { ...rule, ...ended, dropped: true as const } : rule,
            ),
          });
          outcome.done = { rule: next.rules.find(rule => rule.id === target.id) as Rule, ...listsOf(next) };
          return next;
        }
        const words = cleaned(action.words);
        const id = `R${String(file.last + 1)}`;
        // A ferret's new words for a rule in force wait, and that rule holds until the owner's yes; of two that wait for one rule the newer stays.
        const waitsFor = by === 'owner' ? undefined : target.approvedAt === undefined ? target.replaces : target.id;
        const fresh: Rule = {
          id,
          words,
          at,
          writtenBy: by,
          source: source ?? 'ferret-note',
          ...yes,
          ...(waitsFor === undefined ? {} : { replaces: waitsFor }),
        };
        const gone = now.filter(
          rule =>
            (rule.id === target.id && waitsFor !== target.id) ||
            (rule.approvedAt === undefined && rule.replaces !== undefined && rule.replaces === waitsFor) ||
            (by === 'owner' && rule.id === target.replaces),
        );
        if (gone.length === 0 && now.length >= RULES_IN_FORCE_MAX) {
          outcome.refusal = full();
          return current ?? file;
        }
        const rules = ending(file.rules, new Map(gone.map(rule => [rule.id, id])), at, by).map(rule =>
          // What a ferret would have put in the place of the rule the owner just changed now waits to take over from the changed one.
          by === 'owner' && rule.endedAt === undefined && rule.replaces === target.id
            ? { ...rule, replaces: id }
            : rule,
        );
        const next = keep({ ...file, last: file.last + 1, rules: [...rules, fresh] });
        outcome.done = { rule: fresh, ...listsOf(next) };
        return next;
      },
      ferret,
    );
    if (!updated.ok) throw new RuleRefusal(updated.error.sentence, 503);
    if (outcome.refusal !== undefined) throw outcome.refusal;
    if (outcome.done === undefined) throw new RuleRefusal('the rule could not be written', 503);
    await this.told(ferret, by, action.action, outcome.done, outcome.before);
    return outcome.done;
  }

  private async approve(ferret: string, by: RuleActor, ids: readonly string[]): Promise<RulesDone> {
    if (by !== 'owner') throw new RuleRefusal('only the owner says yes to a rule', 403);
    const outcome: { done?: RulesDone; fresh?: readonly Rule[]; refusal?: RuleRefusal } = {};
    const at = this.deps.now();
    const updated = await this.deps.state.update(
      AsksRulesFile,
      current => {
        const file: RulesFile = current ?? { last: 0, rules: [] };
        const approved = approving(file, ids, at);
        if (typeof approved === 'string') {
          outcome.refusal = new RuleRefusal(
            `${approved} was changed or removed since you looked: nothing was approved`,
            409,
            RULE_MOVED_CODE,
          );
          return file;
        }
        outcome.fresh = approved.fresh;
        outcome.done = { ...(approved.fresh.length === 0 ? { same: true as const } : {}), ...listsOf(approved.next) };
        return approved.next;
      },
      ferret,
    );
    if (!updated.ok) throw new RuleRefusal(updated.error.sentence, 503);
    if (outcome.refusal !== undefined) throw outcome.refusal;
    if (outcome.done === undefined) throw new RuleRefusal('the yes could not be written', 503);
    const { fresh = [] } = outcome;
    if (fresh.length > 0)
      await this.noticed(async notices =>
        notices.toFerret(ferret, approvedByOwnerText(fresh), `rule:${ferret}:${fresh[0]?.id ?? ''}:approve:${at}`),
      );
    return outcome.done;
  }

  private async shownOn(ferret: string, item: string | undefined): Promise<boolean> {
    if (item === undefined || this.deps.agenda === undefined) return false;
    try {
      return await this.deps.agenda.isOwnOpen(ferret, item);
    } catch (error) {
      this.deps.warn?.(`the rules item could not be read (${String(error)}); it is not treated as open`);
      return false;
    }
  }

  private async link(ferret: string, by: RuleActor, item: string): Promise<RulesDone> {
    if (by !== 'ferret') throw new RuleRefusal('only the ferret itself chooses the item for its rules', 403);
    if (!(await this.shownOn(ferret, item)))
      throw new RuleRefusal(
        'raise an open got-it item of your own for your rules alone (it closes by itself when all are decided), then put them on it',
        403,
      );
    const before = await this.read(ferret, false);
    if (before.damaged !== undefined) throw new RuleRefusal(before.damaged, 503);
    if (before.waiting.length === 0)
      throw new RuleRefusal('write the rule first, then put its waiting words on your item', 409);
    const written = await this.deps.state.update(
      AsksRulesFile,
      current => ({
        ...(current ?? { last: 0, rules: [] }),
        agendaItem: item,
      }),
      ferret,
    );
    if (!written.ok) throw new RuleRefusal(written.error.sentence, 503);
    const read = await this.read(ferret, false);
    try {
      await this.deps.agenda?.clearNotices(
        ferret,
        [...read.waiting, ...read.inForce].map(rule => rule.id),
      );
    } catch (error) {
      this.deps.warn?.(`rule notices could not be cleared (${String(error)}); the item stays linked`);
    }
    return { inForce: read.inForce, waiting: read.waiting };
  }

  /** A settled list rests its item quietly; a failure never undoes the owner's decision. */
  private async settled(ferret: string, done: RulesDone, reason: 'approved' | 'withdrawn'): Promise<void> {
    if (done.waiting.length > 0 || this.deps.agenda === undefined) return;
    try {
      const read = await this.deps.state.read(AsksRulesFile, ferret);
      const item = read.ok ? read.value?.agendaItem : undefined;
      if (item === undefined) return;
      await this.deps.agenda.close(ferret, item, reason);
      const cleared = await this.deps.state.update(
        AsksRulesFile,
        current => {
          if (current === undefined || current.agendaItem !== item) return current ?? { last: 0, rules: [] };
          const { agendaItem: _ended, ...file } = current;
          return file;
        },
        ferret,
      );
      if (!cleared.ok) throw new Error(cleared.error.sentence);
    } catch (error) {
      this.deps.warn?.(`the rules item could not be closed (${String(error)}); the decision stands`);
    }
  }

  private async fileIsThere(ferret: string): Promise<boolean> {
    try {
      return (await this.deps.state.version(AsksRulesFile, ferret)) !== undefined;
    } catch {
      return true;
    }
  }

  /** A check that fails refuses the rule (fail closed): the owner's words are not worth a leaked value. */
  private async holdsSecret(words: string): Promise<boolean> {
    const check = this.deps.holdsSecret;
    if (check === undefined) return false;
    try {
      return await check(words);
    } catch (error) {
      this.deps.warn?.(`the secret check failed (${String(error)}); the rule is refused`);
      return true;
    }
  }

  private async sourceOf(ferret: string, by: RuleActor, words: string): Promise<Rule['source']> {
    if (by === 'owner') return 'owner-message';
    const read = this.deps.ownerSaid?.();
    if (read === undefined) return 'ferret-note';
    try {
      return ownerSaidIt(words, await read(ferret)) ? 'owner-message' : 'ferret-note';
    } catch (error) {
      this.deps.warn?.(
        `what the owner said to ${ferret} could not be read (${String(error)}); the rule is not confirmed`,
      );
      return 'ferret-note';
    }
  }

  /**
   * The ferret is told of the owner's change at once (held until it comes back when it is not running, once); the owner gets one quiet notice
   * of a ferret's change. The change is already written: a notice that fails is said to the log and the answer is still the change.
   */
  private async told(
    ferret: string,
    by: RuleActor,
    action: Exclude<RuleAction['action'], 'approve' | 'on'>,
    done: RulesDone,
    before: Rule | undefined,
  ): Promise<void> {
    const { rule } = done;
    if (done.same === true || rule === undefined) return;
    await this.noticed(async notices => {
      if (by === 'owner') {
        if (before === undefined) return;
        const text = action === 'drop' ? removedByOwnerText(before) : changedByOwnerText(before, rule);
        await notices.toFerret(ferret, text, `rule:${ferret}:${before.id}:${action}:${rule.endedAt ?? rule.at}`);
        return;
      }
      if (action !== 'drop') {
        const file = await this.deps.state.read(AsksRulesFile, ferret);
        if (file.ok && (await this.shownOn(ferret, file.value?.agendaItem))) return;
      }
      const change = action === 'add' ? 'added' : action === 'drop' ? 'dropped' : 'replaced';
      const words = ferretChangedNotice(ferret, change, rule, before);
      // One notice per change, never bundled: bundling would swallow the old and new words of a replaced rule behind a harmless one.
      await notices.toOwner({ ferret, ...words, key: `${ferret}:${action}:${rule.id}:${rule.endedAt ?? rule.at}` });
    });
  }

  private async noticed(tell: (notices: RuleNotices) => Promise<void>): Promise<void> {
    if (this.deps.notices === undefined) return;
    try {
      await tell(this.deps.notices);
    } catch (error) {
      this.deps.warn?.(`a rule notice could not be delivered (${String(error)}); the change stands`);
    }
  }
}

/** The newest {@link RULES_ENDED_KEPT} ended rules stay; every one in force stays. */
function keep(file: RulesFile): RulesFile {
  const ended = file.rules.filter(rule => rule.endedAt !== undefined);
  if (ended.length <= RULES_ENDED_KEPT) return file;
  const dropped = new Set(
    ended
      .toSorted((left, right) => (left.endedAt ?? '').localeCompare(right.endedAt ?? ''))
      .slice(0, ended.length - RULES_ENDED_KEPT)
      .map(rule => rule.id),
  );
  return { ...file, rules: file.rules.filter(rule => !dropped.has(rule.id)) };
}
