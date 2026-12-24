import type { StatePort } from '@ferretry/kernel/contract';
import {
  AsksRulesFile,
  type Rule,
  type RuleAction,
  RULE_MAX_CHARACTERS,
  RULES_ENDED_KEPT,
  RULES_IN_FORCE_MAX,
  type RulesDone,
  type RulesFile,
  type RulesRead,
} from '../../../contract/rules.ts';
import { ownerSaidIt } from './source.ts';
import { changedByOwnerText, ferretChangedNotice, removedByOwnerText, type RuleNotices } from './notices.ts';

/** A refusal with its sentence and the HTTP status it answers with. */
export class RuleRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 503,
  ) {
    super(message);
  }
}

/** Who acts: the ferret on its own rules, or the owner (who may read and drop, and change a rule's words). */
export type RuleActor = 'ferret' | 'owner';

/** The same words again, spaces and capitals ignored. */
const normal = (words: string): string => words.toLowerCase().replaceAll(/\s+/gu, ' ').trim();

/** Control, line and paragraph separators, bidi and zero-width characters: words are data, never a second line or a heading. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** The sentence for words that hold a key or secret: the rule says what to do, never the value. */
const SECRET_REFUSAL =
  'a rule cannot hold a key or secret: say what to do and name the secret, never its value (the vault holds the value)';

const TOO_LONG = `a rule is one sentence, ${String(RULE_MAX_CHARACTERS)} characters at most: the owner's own words, only the part that is the rule`;

const inForceOf = (file: RulesFile): Rule[] => file.rules.filter(rule => rule.endedAt === undefined);

/** One ferret's rules in `state/asks/rules/<ferret>.json`: pure rules over the kernel's atomic state port. */
export class RulesService {
  constructor(
    private readonly deps: {
      readonly state: Pick<StatePort, 'read' | 'update'>;
      readonly now: () => string;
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
    if (!read.ok) return { inForce: [], damaged: read.error.sentence };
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
      const words = action.words.trim().replaceAll(/\s+/gu, ' ');
      if (words === '') throw new RuleRefusal('a rule needs its words', 400);
      if (words.length > RULE_MAX_CHARACTERS) throw new RuleRefusal(TOO_LONG, 400);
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
        if (action.action === 'add') {
          const words = action.words.trim().replaceAll(/\s+/gu, ' ');
          const twin = inForce.find(rule => normal(rule.words) === normal(words));
          if (twin !== undefined) {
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
        const words = action.words.trim().replaceAll(/\s+/gu, ' ');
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
      const change = action === 'add' ? 'added' : action === 'drop' ? 'dropped' : 'replaced';
      const words = ferretChangedNotice(ferret, change, rule, before);
      // One notice per change, never bundled: bundling would swallow the old and new words of a replaced rule behind a harmless one.
      await notices.toOwner({ ferret, ...words, key: `${ferret}:${action}:${rule.id}:${rule.endedAt ?? rule.at}` });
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
