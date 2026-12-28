/** The words `fy round` prints: the answer first, short lines, ids a reviewer can copy back. */
import {
  type DesignAnswer,
  type Finding,
  type FindingsAnswer,
  isSmallNote,
  type RoundsAnswer,
  type Ruling,
  type VerdictAnswer,
} from '@ferretry/plugin-loops/contract';

export const renderFindings = (answer: FindingsAnswer): string =>
  `${[
    `${String(answer.findings.length)} finding${answer.findings.length === 1 ? '' : 's'} recorded on ${answer.task} round ${String(answer.round)}`,
    ...answer.findings.map(finding => `  ${finding.id}  issue ${finding.issue}`),
  ].join('\n')}\n`;

export const renderRuling = (ruling: Ruling): string =>
  `ruled on issue ${ruling.finding.issue} in round ${String(ruling.round)}: it does not block. It re-opens only with new proof.\n`;

export const renderDesign = (answer: DesignAnswer): string =>
  `${answer.decision} recorded for ${answer.task} round ${String(answer.round)}: invariant: ${answer.invariant}\n`;

export const renderVerdict = (answer: VerdictAnswer): string =>
  `${answer.verdict.verdict} on ${answer.verdict.sha} recorded for ${answer.task} round ${String(answer.round)}\n`;

/** The findings written down and not fixed because they are small (weighed low): listed apart so the lead can have them repaired in one go. */
const smallNotes = (findings: readonly Finding[]): readonly string[] => {
  // Every round's findings (the same issue once, the latest wording), and none whose issue also has a finding that is not small.
  const blocking = new Set(findings.filter(finding => !isSmallNote(finding)).map(finding => finding.issue));
  const byIssue = new Map<string, Finding>();
  for (const finding of findings.filter(isSmallNote))
    if (!blocking.has(finding.issue)) byIssue.set(finding.issue, finding);
  const small = [...byIssue.values()];
  return small.length === 0
    ? []
    : [`Small notes, not fixed (${String(small.length)})`, ...small.map(note => `  ${note.id}  ${note.text}`)];
};

/** `earlier`: the findings of the run's other rounds (oldest first), so the small notes of the whole run are listed, not only this round's. */
export const renderRound = (answer: RoundsAnswer, earlier: readonly Finding[] = []): string => {
  const round = answer.round;
  if (round === null) return `${answer.task} has no round yet\n`;
  const lines = [
    `${answer.task} round ${String(round.n)} of ${String(answer.rounds.length)}  ${round.state}${round.missed ? '  (missed)' : ''}`,
    `head     ${round.headSha ?? 'not set yet'}`,
    ...(answer.placed === undefined ? [] : [`where    ${answer.placed}`]),
    `roles    ${round.roles.length === 0 ? 'none' : round.roles.map(role => `${role.role} ${role.ferret}`).join(', ')}`,
    `verdicts ${round.verdicts.length === 0 ? 'none' : round.verdicts.map(v => `${v.reviewer} ${v.verdict}@${v.sha.slice(0, 8)}`).join(', ')}`,
    `issues   ${answer.issues.length === 0 ? 'none' : answer.issues.map(issue => `${issue.id} (round ${String(issue.firstRound)})`).join(', ')}`,
    `rulings  ${answer.rulings.length === 0 ? 'none' : answer.rulings.map(r => `${r.finding.issue} by ${r.ruledBy}`).join(', ')}`,
    round.findings.length === 0 ? 'findings none' : 'findings',
    ...round.findings.map(finding => {
      const place =
        finding.file === undefined
          ? ''
          : ` ${finding.file}${finding.line === undefined ? '' : `:${String(finding.line)}`}`;
      return `  ${finding.id}  ${finding.issue}  ${finding.severity} ${finding.lens}${place}  by ${finding.reviewer}\n    ${finding.text}`;
    }),
    ...smallNotes([...earlier, ...round.findings]),
  ];
  return `${lines.join('\n')}\n`;
};
