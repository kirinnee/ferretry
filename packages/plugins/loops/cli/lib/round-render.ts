/** The words `fy round` prints: the answer first, short lines, ids a reviewer can copy back. */
import {
  type DesignAnswer,
  type Finding,
  type FindingsAnswer,
  isSmallNote,
  type RoundsAnswer,
  type Ruling,
  type VerdictAnswer,
} from '../../contract/index.ts';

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
  const small = findings.filter(isSmallNote);
  return small.length === 0
    ? []
    : [`Small notes, not fixed (${String(small.length)})`, ...small.map(note => `  ${note.id}  ${note.text}`)];
};

export const renderRound = (answer: RoundsAnswer): string => {
  const round = answer.round;
  if (round === null) return `${answer.task} has no round yet\n`;
  const lines = [
    `${answer.task} round ${String(round.n)} of ${String(answer.rounds.length)}  ${round.state}${round.missed ? '  (missed)' : ''}`,
    `head     ${round.headSha ?? 'not set yet'}`,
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
    ...smallNotes(round.findings),
  ];
  return `${lines.join('\n')}\n`;
};
