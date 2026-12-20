import {
  keyOfRow,
  limitsFileName,
  secretLabel,
  type SecretLimitsResult,
  type SecretLimitsView,
  type SecretList,
  type SecretSummary,
} from '../../contract/index.ts';

/** The sentence that has to be true, printed where a person will read it before trusting the store. */
const SECRET_HONESTY =
  'Agents can USE these without holding one — the value goes into the child ferretry spawns, never into the agent. It is not a defence against an agent deliberately trying to leak a secret it may use.';

function age(updatedAt: string, createdAt: string): string {
  return updatedAt === createdAt ? `set ${updatedAt}` : `changed ${updatedAt}`;
}

/** "project <id>  " or "ferret <id> (kept)  " before the age; the machine's secrets say nothing. */
function layer(secret: SecretSummary): string {
  if (secret.scope === undefined) return '';
  return `${secret.scope} ${secret.scopeId ?? ''}${secret.kept === true ? ' (kept)' : ''}  `;
}

/** "  — hides the machine value": the wider values this one stands in front of. */
function hidden(secret: SecretSummary): string {
  if (secret.hides === undefined || secret.hides.length === 0) return '';
  return `  — hides the ${secret.hides.join(' and ')} value`;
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
      : list.secrets
          .map(
            secret => `  ${secret.name}  ${layer(secret)}${age(secret.updatedAt, secret.createdAt)}${hidden(secret)}`,
          )
          .join('\n'),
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
  const key = keyOfRow(limits);
  const label = secretLabel(key);
  const lines = [
    `${label} may be sent to: ${list(limits.hosts)}`,
    `${label} may be given to programs: ${list(limits.programs)}`,
  ];
  if (limits.unreadable === true)
    lines.push(
      `The limits file for ${label} cannot be read, so ${label} is refused until it is fixed (config/vault-limits/${limitsFileName(key)}.yaml).`,
    );
  if (limits.suggestedHosts.length > 0)
    lines.push(
      `Suggested host: ${limits.suggestedHosts.join(', ')} (set it with --host; nothing is applied unless you do).`,
    );
  if ((limits.held ?? []).length > 0) lines.push(heldSentence(key, limits.held ?? []));
  return lines.join('\n');
}

function heldSentence(key: string, held: readonly string[]): string {
  return `Waiting for the owner (the tighter limits above stay in effect): ${held.join('; ')}. Confirm with \`fy config confirm vault-limits/${limitsFileName(key)}.yaml\` or in Settings › Secrets.`;
}

/** What setting limits did: the limits now in effect, and a widening that is held. */
export function renderLimitsResult(result: SecretLimitsResult): string {
  const key = keyOfRow(result);
  const lines = [`${secretLabel(key)} may now be sent to: ${list(result.hosts)}; programs: ${list(result.programs)}`];
  if (result.held.length > 0) lines.push(heldSentence(key, result.held));
  return lines.join('\n');
}
