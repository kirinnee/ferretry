import type { StatePort } from '@ferretry/kernel/contract';
import {
  AsksRulesFile,
  type Rule,
  type RuleAction,
  RULE_MAX_CHARACTERS,
  RULE_TOO_LONG_CODE,
  RULES_ENDED_KEPT,
  RULES_IN_FORCE_MAX,
  type RulesDone,
  type RulesFile,
  type RulesRead,
} from '../../../contract/rules.ts';
import type { OwnerReach } from '../../../contract/v2/index.ts';
import { ownerSaidIt } from './source.ts';
import { changedByOwnerText, ferretChangedNotice, removedByOwnerText, type RuleNotices } from './notices.ts';

/** A refusal with its sentence and the HTTP status it answers with. */
export class RuleRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 429 | 503,
    /** A code of its own for a refusal a screen words itself (the page chooses by the code, never by the sentence). Absent: the route's general one. */
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Who acts: the ferret on its own rules, or the owner (who may read and drop, and change a rule's words). */
export type RuleActor = 'ferret' | 'owner';

/** The same words again, spaces and capitals ignored. */
const normal = (words: string): string => words.toLowerCase().replaceAll(/\s+/gu, ' ').trim();

/**
 * Words are data, never a second line or a heading: no control, format, private-use or unassigned character, no line or paragraph
 * separator, nothing that renders as nothing (the empty braille cell, Hangul fillers, every default-ignorable one) and no blank but the plain space.
 */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u3164\uFFA0]|(?!\u0020)\p{Zs}/u;

/** The most changes a ferret makes to its rules in an hour: a ferret in a loop must not push the ended rules out of the record. */
const FERRET_CHANGES_PER_HOUR = 20;

/** The words as stored: one line, single spaces, and no `"` (a `"` inside the words would end the quote they are shown in). */
const cleaned = (words: string): string => words.trim().replaceAll(/\s+/gu, ' ').replaceAll('"', "'");

/** The sentence for words that hold a key or secret: the rule says what to do, never the value. */
const SECRET_REFUSAL =
  'a rule cannot hold a key or secret: say what to do and name the secret, never its value (the vault holds the value)';

const UNREADABLE_FILE =
  'the rules file could not be read (it is damaged, or newer than this program) and was left as it is';

const TOO_LONG = `a rule is one sentence, ${String(RULE_MAX_CHARACTERS)} characters at most: the owner's own words, only the part that is the rule`;

const inForceOf = (file: RulesFile): Rule[] => file.rules.filter(rule => rule.endedAt === undefined);

/** One ferret's rules in `state/asks/rules/<ferret>.json`: pure rules over the kernel's atomic state port. */
export class RulesService {
  constructor(
    private readonly deps: {
      readonly state: Pick<StatePort, 'read' | 'update' | 'version'>;
      readonly now: () => string;
      /** Who is told when a rule changes. Absent: nobody (a bare rig). A failed notice never undoes the change. */
      readonly notices?: RuleNotices;
      readonly warn?: (message: string) => void;
      /** Whether the words hold a value the vault keeps secret (the kernel's redaction masks it). Absent: nothing is refused for it. */
      readonly holdsSecret?: (words: string) => Promise<boolean>;
      /** What the owner said to a ferret (Conversation's, read late). Absent, or throwing: no rule is confirmed. */
      readonly ownerSaid?: () => ((ferret: string) => Promise<readonly string[]>) | undefined;
      /**
       * May this ferret reach the owner itself (the one rule of the sub-ferret door)? A ferret that works by itself never makes Ferretry write to
       * the owner about its OWN notes. Absent, or throwing, or a ferret that cannot be read: the notice goes out as ever (one too many hides nothing).
       */
      readonly ownerReach?: (ferret: string) => Promise<OwnerReach>;
    },
  ) {}

  async read(ferret: string, all: boolean): Promise<RulesRead> {
    const read = await this.deps.state.read(AsksRulesFile, ferret);
    if (!read.ok) return { inForce: [], damaged: read.error.sentence };
    // The real state port answers a damaged or newer file (`narrower`) with NO value and no error: a file that is there but gives nothing is said.
    if (read.value === undefined && (await this.fileIsThere(ferret))) return { inForce: [], damaged: UNREADABLE_FILE };
    const file = read.value ?? { last: 0, rules: [] };
    return {
      inForce: inForceOf(file),
      ...(all ? { ended: file.rules.filter(rule => rule.endedAt !== undefined) } : {}),
    };
  }

  async act(ferret: string, by: RuleActor, action: RuleAction): Promise<RulesDone> {
    if (action.action === 'add' && by === 'owner')
      throw new RuleRefusal('a rule is added by the ferret that was given it, not from here', 403);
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
        const inForce = inForceOf(file);
        const at = this.deps.now();
        // Checked after the plain refusals (unknown id, a full list, the owner's rule): they say more.
        const tooMany = (): boolean => {
          if (by !== 'ferret' || changesInTheLastHour(file, at) < FERRET_CHANGES_PER_HOUR) return false;
          outcome.refusal = new RuleRefusal(
            `a ferret may change its rules ${String(FERRET_CHANGES_PER_HOUR)} times an hour: wait, or ask the owner on the agenda`,
            429,
          );
          return true;
        };
        if (action.action === 'add') {
          const words = cleaned(action.words);
          const twin = inForce.find(rule => normal(rule.words) === normal(words));
          if (twin !== undefined) {
            // The same words again, now in the owner's own message: the note is raised to the owner's word (same id, nothing new).
            if (twin.source === 'ferret-note' && twin.writtenBy === 'ferret' && source === 'owner-message') {
              const raised: Rule = { ...twin, source: 'owner-message' };
              const next: RulesFile = { ...file, rules: file.rules.map(rule => (rule.id === twin.id ? raised : rule)) };
              outcome.done = { rule: raised, same: true, inForce: inForceOf(next) };
              return next;
            }
            outcome.done = { rule: twin, same: true, inForce };
            return current ?? file;
          }
          if (inForce.length >= RULES_IN_FORCE_MAX) {
            outcome.refusal = new RuleRefusal(
              `${String(RULES_IN_FORCE_MAX)} rules are in force: replace or drop one first`,
              409,
            );
            return current ?? file;
          }
          if (tooMany()) return current ?? file;
          const rule: Rule = {
            id: `R${String(file.last + 1)}`,
            words,
            at,
            writtenBy: by,
            source: source ?? 'ferret-note',
          };
          const next = keep({ last: file.last + 1, rules: [...file.rules, rule] });
          outcome.done = { rule, inForce: inForceOf(next) };
          return next;
        }
        const target = inForce.find(rule => rule.id === action.id);
        if (target === undefined) {
          outcome.refusal = new RuleRefusal(`${action.id} is not in force`, 404);
          return current ?? file;
        }
        if (by === 'ferret' && target.writtenBy === 'owner') {
          outcome.refusal = new RuleRefusal(
            `${target.id} was set by the owner: a ferret does not change it; ask on the agenda`,
            403,
          );
          return current ?? file;
        }
        if (
          by === 'ferret' &&
          action.action === 'replace' &&
          target.source === 'owner-message' &&
          source !== 'owner-message'
        ) {
          outcome.refusal = new RuleRefusal(
            `${target.id} stands in the owner's own words: replace it only with their newer words, or add yours as your own note`,
            409,
          );
          return current ?? file;
        }
        if (tooMany()) return current ?? file;
        outcome.before = target;
        const ended = { endedAt: at, endedBy: by } as const;
        if (action.action === 'drop') {
          const next = keep({
            ...file,
            rules: file.rules.map(rule =>
              rule.id === target.id ? { ...rule, ...ended, dropped: true as const } : rule,
            ),
          });
          outcome.done = { rule: next.rules.find(rule => rule.id === target.id) as Rule, inForce: inForceOf(next) };
          return next;
        }
        const words = cleaned(action.words);
        const fresh: Rule = {
          id: `R${String(file.last + 1)}`,
          words,
          at,
          writtenBy: by,
          source: source ?? 'ferret-note',
        };
        const next = keep({
          last: file.last + 1,
          rules: [
            ...file.rules.map(rule => (rule.id === target.id ? { ...rule, ...ended, replacedBy: fresh.id } : rule)),
            fresh,
          ],
        });
        outcome.done = { rule: fresh, inForce: inForceOf(next) };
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
   * A ferret that works by itself does not reach the owner, and a note it writes for itself is not the owner's business: no notice, the change
   * stands and is seen on the ferret's page and in its rules' history. KEPT: a rule in the OWNER's own words (the rule or the one it replaces,
   * source owner-message or written by the owner) being dropped or replaced is Ferretry telling the owner about HIS words; an add is never told. A ferret that cannot
   * be read, or a rule that throws: not kept back.
   */
  private async keptFromOwner(
    ferret: string,
    action: RuleAction['action'],
    rule: Rule,
    before: Rule | undefined,
  ): Promise<boolean> {
    const reach = this.deps.ownerReach;
    if (reach === undefined) return false;
    const ownersWords = (each: Rule | undefined): boolean =>
      each !== undefined && (each.source === 'owner-message' || each.writtenBy === 'owner');
    // An ADD is never told (its first message counts as the owner's words, so the source cannot tell a note from a rule he gave); a replace or
    // a drop of a rule in his own words is.
    if (action !== 'add' && (ownersWords(rule) || ownersWords(before))) return false;
    try {
      const answer = await reach(ferret);
      return !answer.allowed && answer.unreadable !== true;
    } catch (error) {
      this.deps.warn?.(`who ${ferret} may reach could not be read (${String(error)}); the notice goes out`);
      return false;
    }
  }

  /**
   * The ferret is told of the owner's change at once (held until it comes back when it is not running, once); the owner gets one quiet notice
   * of a ferret's change. The change is already written: a notice that fails is said to the log and the answer is still the change.
   */
  private async told(
    ferret: string,
    by: RuleActor,
    action: RuleAction['action'],
    done: RulesDone,
    before: Rule | undefined,
  ): Promise<void> {
    const { notices } = this.deps;
    if (notices === undefined || done.same === true || done.rule === undefined) return;
    const rule = done.rule;
    try {
      if (by === 'owner') {
        if (before === undefined) return;
        const text = action === 'drop' ? removedByOwnerText(before) : changedByOwnerText(before, rule);
        await notices.toFerret(ferret, text, `rule:${ferret}:${before.id}:${action}:${rule.endedAt ?? rule.at}`);
        return;
      }
      if (await this.keptFromOwner(ferret, action, rule, before)) return;
      const change = action === 'add' ? 'added' : action === 'drop' ? 'dropped' : 'replaced';
      const words = ferretChangedNotice(ferret, change, rule, before);
      // One notice per change, never bundled: bundling would swallow the old and new words of a replaced rule behind a harmless one.
      await notices.toOwner({ ferret, ...words, key: `${ferret}:${action}:${rule.id}:${rule.endedAt ?? rule.at}` });
    } catch (error) {
      this.deps.warn?.(`a rule notice could not be delivered (${String(error)}); the change stands`);
    }
  }
}

/** How many changes the ferret itself made in the hour before `now`: rules it wrote (an add or a replace) and rules it dropped. */
function changesInTheLastHour(file: RulesFile, now: string): number {
  const since = Date.parse(now) - 3_600_000;
  if (Number.isNaN(since)) return 0;
  const recent = (stamp: string | undefined): boolean => stamp !== undefined && Date.parse(stamp) >= since;
  // Two counts, not one filter: a rule the ferret wrote and then dropped is two changes.
  const written = file.rules.filter(rule => rule.writtenBy === 'ferret' && recent(rule.at)).length;
  const dropped = file.rules.filter(
    rule => rule.dropped === true && rule.endedBy === 'ferret' && recent(rule.endedAt),
  ).length;
  return written + dropped;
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
