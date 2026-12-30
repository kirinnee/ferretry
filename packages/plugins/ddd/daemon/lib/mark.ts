import type { Result } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import { CONTEXT_LIMITS, type Crossing, type Mark, type ProjectContext } from '../../contract/index.ts';
import { CONTEXTS_FILE } from './places.ts';

const key = (name: string): string => name.trim().toLowerCase();
const listed = (names: readonly string[]): string => names.join(', ');

/** What a ferret says a thing stands in: names as it typed them. */
export interface MarkRequest {
  readonly contexts: readonly string[];
  readonly crossings: readonly Crossing[];
}

/** The mark a request makes with the contexts a project has, or the sentence that says what is wrong with it. */
export function markOf(known: readonly ProjectContext[], request: MarkRequest): Result<Mark, string> {
  const named = (name: string): Result<ProjectContext, string> => {
    const context = known.find(each => key(each.name) === key(name));
    return context === undefined
      ? err(`${CONTEXTS_FILE} has no context "${name}". It has: ${listed(known.map(each => each.name))}.`)
      : ok(context);
  };
  const contexts: ProjectContext[] = [];
  for (const name of request.contexts) {
    const context = named(name);
    if (!context.ok) return context;
    if (!contexts.includes(context.value)) contexts.push(context.value);
  }
  if (contexts.length === 0) return err('name the context it stands in');
  if (contexts.length > CONTEXT_LIMITS.perThing)
    return err(`one thing stands in at most ${CONTEXT_LIMITS.perThing} contexts: cut it in pieces`);
  const crossings: Crossing[] = [];
  for (const { context: name, why } of request.crossings) {
    const context = named(name);
    if (!context.ok) return context;
    if (contexts.includes(context.value)) return err(`${context.value.name} is its own context, not a crossing`);
    if (!crossings.some(each => each.context === context.value.name))
      // The two Unicode line ends would make two rows of one: the plan takes no such line.
      crossings.push({ context: context.value.name, why: why.replace(/[\p{Zl}\p{Zp}]+/gu, ' ').trim() });
  }
  return ok({ contexts, crossings });
}
