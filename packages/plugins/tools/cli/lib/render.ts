import {
  expiryWords,
  type ToolAddAnswer,
  type ToolHeldAnswer,
  type ToolInstallRow,
  type ToolListAnswer,
  type ToolNeedAnswer,
  type ToolPackageSummary,
  type ToolRemoveAnswer,
  type ToolSearchAnswer,
  type ToolShowAnswer,
  type ToolUseAnswer,
  type ToolMovedAnswer,
  type ToolUpdatesAnswer,
  approvalMark,
  buildWords,
  revisionOf,
  type ToolApproval,
} from '../../contract/index.ts';

const SIGN_IN_WORDS = { needed: 'sign-in needed', ok: 'signed in', skipped: 'sign-in skipped' } as const;

const rowLine = (row: ToolInstallRow): string =>
  `  ${row.label}  ${row.project.name}${row.default ? '  (default)' : ''}  ${SIGN_IN_WORDS[row.signIn]}  ${expiryWords(row.expiry)}${row.selfMaintaining ? ', renews itself' : ''}`;

export function renderList(answer: ToolListAnswer): string {
  if (answer.packages.length === 0)
    return 'No tools added. Add one: fy tool add <package folder> --project <project> --as <name>\n';
  const lines = [`Tools (${String(answer.packages.length)})`];
  for (const pkg of answer.packages)
    lines.push(
      `  ${pkg.name}  ${String(pkg.installs)} install${pkg.installs === 1 ? '' : 's'}  ${pkg.flake.ref}${pkg.pending ? '  (waits for the owner)' : ''}`,
    );
  lines.push('', answer.installs.length === 0 ? 'No installs.' : `Installs (${String(answer.installs.length)})`);
  for (const row of answer.installs) lines.push(rowLine(row));
  return `${lines.join('\n')}\n`;
}

function packageLines(pkg: ToolPackageSummary): string[] {
  return [
    `${pkg.title ?? pkg.name} (${pkg.name})${pkg.pending ? '  (waits for the owner)' : ''}`,
    ...(pkg.describe === undefined ? [] : [`  ${pkg.describe}`]),
    `  flake      ${pkg.flake.ref}  (locked ${pkg.flake.lock})`,
    `  skill      ${String(pkg.skillFiles)} file${pkg.skillFiles === 1 ? '' : 's'}`,
    `  sign-in    ${pkg.setup.kind}${pkg.setup.describe === undefined ? '' : `: ${pkg.setup.describe}`}`,
    `  expiry     ${expiryWords(pkg.expiry)}${pkg.selfMaintaining ? ', the tool renews itself' : ''}`,
    ...(pkg.timeLeft === undefined ? [] : [`  time left  ${pkg.timeLeft.command.join(' ')}`]),
    ...(pkg.secrets.length === 0
      ? ['  secrets    none']
      : [
          '  secrets',
          ...pkg.secrets.map(secret => `    ${secret.name}${secret.required ? '' : ' (optional)'}  ${secret.describe}`),
        ]),
  ];
}

export function renderShow(answer: ToolShowAnswer): string {
  const lines = packageLines(answer.package);
  lines.push('', answer.installs.length === 0 ? 'No installs here.' : 'Installs');
  for (const row of answer.installs) {
    lines.push(rowLine(row));
    for (const secret of row.secrets) lines.push(`      ${secret.slot} -> ${secret.reference}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderAdd(answer: ToolAddAnswer): string {
  const row = answer.install;
  const lines = [
    `Installed ${row.label} in ${row.project.name}${row.default ? ' (it is the default for this tool)' : ''}.`,
  ];
  if (row.secrets.length > 0) {
    lines.push('Its secrets point at these names in the secret store; set each value with `fy secret set <NAME>`:');
    for (const secret of row.secrets) lines.push(`  ${secret.slot} -> ${secret.reference}`);
  }
  if (row.signIn === 'needed')
    lines.push('Sign-in: needed. It waits on the sign-in list until you sign in (or skip it with --skip-sign-in).');
  return `${lines.join('\n')}\n`;
}

/** The writer kept the change for the owner: it is neither done nor refused. */
export const renderHeld = (answer: ToolHeldAnswer): string => `${answer.sentence}\n`;

export function renderRemove(answer: ToolRemoveAnswer): string {
  const lines = [`Removed ${answer.tool} · ${answer.install} from ${answer.project.name}.`];
  if (answer.defaultNow !== undefined) lines.push(`The default for ${answer.tool} is now ${answer.defaultNow}.`);
  if (answer.packageRemoved) lines.push(`That was the last install, so ${answer.tool} and its skill were removed.`);
  return `${lines.join('\n')}\n`;
}

export const renderUse = (answer: ToolUseAnswer): string =>
  `Ferrets of ${answer.project.name} now use ${answer.tool} · ${answer.install} by default.\n`;

/** What a ferret reads once its need was taken: the tool is there already, or the owner was asked (and what happens when they allow it). */
export function renderNeed(answer: Exclude<ToolNeedAnswer, { readonly refused: string }>): string {
  if ('installed' in answer)
    return `${answer.tool} is already installed in ${answer.project.name}: use it with \`fy tool run ${answer.tool} -- …\`.\n`;
  return `${answer.repeat ? `The owner is already asked (^${answer.ask})` : `Asked the owner (^${answer.ask})`}. Nothing is installed until they allow it. When they do, use it at once with \`fy tool run <tool> -- …\`; it is on your path from your next start.\n`;
}

/** What the search found, one entry per line: the name to use, its version and licence, then what it is for. */
export function renderSearch(answer: Extract<ToolSearchAnswer, { readonly pin: string }>): string {
  const list = `Nix list ${answer.pin.slice(0, 7)}, ${answer.from === 'fetched' ? 'just read' : 'kept on this machine'}`;
  if (answer.results.length === 0) return `Nothing in the Nix package list matches that (${list}).\n`;
  const shown = answer.total > answer.results.length ? `, the best ${String(answer.results.length)} shown` : '';
  const lines = [`${String(answer.total)} match${answer.total === 1 ? '' : 'es'}${shown} (${list})`];
  for (const entry of answer.results)
    lines.push(
      `  ${entry.attr}${entry.version === undefined ? '' : `  ${entry.version}`}${entry.license === undefined ? '' : `  [${entry.license}]`}`,
      ...(entry.description === undefined ? [] : [`      ${entry.description}`]),
    );
  return `${lines.join('\n')}\n`;
}

/** What an update would change, per project, and the exact command that makes it. */
/** Both programs of one update, whole, and the command that approves exactly them. */
const offerLines = (tool: string, project: string, approval: ToolApproval): readonly string[] => {
  const [oldAt, oldHash] = buildWords(approval.from);
  const [newAt, newHash] = buildWords(approval.to);
  return [
    `  now: ${oldAt}`,
    `       ${oldHash}`,
    `  new: ${newAt}`,
    `       ${newHash}`,
    `  update: fy tool update ${tool} --project '${project}' --to ${revisionOf(approval.to.ref) ?? ''} --seen ${approvalMark(approval)}`,
    `  a ferret asks instead: fy tool need ${tool} --update --why "<reason>"`,
  ];
};

export function renderUpdates(
  tool: string,
  answer: ToolUpdatesAnswer,
  offers: ReadonlyMap<string, ToolApproval | string>,
): string {
  const lines: string[] = [];
  for (const row of answer.rows) {
    const now = row.version ?? 'version unknown';
    lines.push(`${tool} in ${row.project.name}: ${row.next === undefined ? now : `${now} → ${row.next.version}`}`);
    const meanwhile =
      row.runs === undefined
        ? 'nothing built before can run'
        : `${row.runs.version ?? 'the version before'} runs meanwhile`;
    if (row.build?.state === 'building') lines.push(`  still building; ${meanwhile}`);
    if (row.build?.state === 'failed') lines.push(`  did not build (${meanwhile}): ${row.build.sentence}`);
    const offer = row.next === undefined ? undefined : offers.get(row.project.id);
    if (typeof offer === 'string') lines.push(`  cannot be updated now: ${offer}`);
    else if (offer !== undefined) lines.push(...offerLines(tool, row.project.name, offer));
    else if (answer.unavailable === undefined) lines.push('  nothing newer in the Nix list');
    if (row.undo !== undefined)
      lines.push(
        `  undo (back to ${row.undo.version ?? 'the version before'}): fy tool undo ${tool} --project '${row.project.name}'`,
      );
  }
  if (lines.length === 0)
    lines.push(
      `${tool} cannot be updated here: update is only for an installed tool built from one package of nixpkgs`,
    );
  if (answer.unavailable !== undefined) lines.push(answer.unavailable);
  return `${lines.join('\n')}\n`;
}

export const renderUpdated = (answer: ToolMovedAnswer): string =>
  `${answer.tool} in ${answer.project.name} is set to ${answer.version ?? 'the new version'}${answer.from === undefined ? '' : ` (was ${answer.from})`}. It builds in the background; until then the version built before runs. Go back with \`fy tool undo ${answer.tool}\`.\n`;

export const renderUndo = (answer: ToolMovedAnswer): string =>
  `${answer.tool} in ${answer.project.name} is back to ${answer.version ?? 'the version before'}.\n`;
