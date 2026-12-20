import type { SecretLimitsResult, SecretLimitsView, SecretList } from '../../contract/index.ts';

/** The sentence that has to be true, printed where a person will read it before trusting the store. */
const SECRET_HONESTY =
  'Agents can USE these without holding one — the value goes into the child ferretry spawns, never into the agent. It is not a defence against an agent deliberately trying to leak a secret it may use.';

function age(updatedAt: string, createdAt: string): string {
  return updatedAt === createdAt ? `set ${updatedAt}` : `changed ${updatedAt}`;
}

/**
 * The listing. There is nothing here but names and instants, because that is all the daemon will say. A person cannot
 * read a value back — the listing is how they confirm one EXISTS and when it last moved.
 */
export function renderSecretList(list: SecretList): string {
  if (list.health === 'damaged')
    return [
      'This daemon cannot read its secret store.',
      list.diagnosis ?? 'no diagnosis was given',
      '',
      'It is NOT empty. Do not set these again until the store is readable, or you will write over entries that are still there.',
    ].join('\n');

  const lines: string[] = [];
  lines.push(
    list.secrets.length === 0
      ? 'No secrets on this daemon.'
      : list.secrets.map(secret => `  ${secret.name}  ${age(secret.updatedAt, secret.createdAt)}`).join('\n'),
  );

  const unresolved = list.references.filter(reference => !reference.resolved);
  if (unresolved.length > 0) {
    lines.push('', 'Configuration references a secret this daemon does not hold:');
    for (const reference of unresolved) lines.push(`  ${reference.name}  ← ${reference.origin}`);
    lines.push('Anything that uses one of these will be refused rather than run with a blank value.');
  }

  lines.push('', SECRET_HONESTY);
  return lines.join('\n');
}

const list = (entries: readonly string[]): string => (entries.length === 0 ? 'any' : entries.join(', '));

/** One secret's limits as a sentence a person reads: what it may go to, and what is waiting for them. */
export function renderSecretLimits(limits: SecretLimitsView): string {
  const lines = [
    `${limits.name} may be sent to: ${list(limits.hosts)}`,
    `${limits.name} may be given to programs: ${list(limits.programs)}`,
  ];
  if (limits.unreadable === true)
    lines.push(
      `The limits file for ${limits.name} cannot be read, so ${limits.name} is refused until it is fixed (config/vault-limits/${limits.name}.yaml).`,
    );
  if (limits.suggestedHosts.length > 0)
    lines.push(
      `Suggested host: ${limits.suggestedHosts.join(', ')} (set it with --host; nothing is applied unless you do).`,
    );
  if ((limits.held ?? []).length > 0) lines.push(heldSentence(limits.name, limits.held ?? []));
  return lines.join('\n');
}

function heldSentence(name: string, held: readonly string[]): string {
  return `Waiting for the owner (the tighter limits above stay in effect): ${held.join('; ')}. Confirm with \`fy config confirm vault-limits/${name}.yaml\` or in Settings › Secrets.`;
}

/** What setting limits did: the limits now in effect, and a widening that is held. */
export function renderLimitsResult(result: SecretLimitsResult): string {
  const lines = [`${result.name} may now be sent to: ${list(result.hosts)}; programs: ${list(result.programs)}`];
  if (result.held.length > 0) lines.push(heldSentence(result.name, result.held));
  return lines.join('\n');
}
