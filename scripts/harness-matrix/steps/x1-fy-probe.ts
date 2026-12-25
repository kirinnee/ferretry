/**
 * A DIAGNOSTIC step, never in the table: in one ferret's own shell, which `fy` it finds, that file's sha256, whether `FY_SESSION_ID`
 * is set there (its length only), what the bare `fy status --subtree` says, and what ANOTHER build's `fy` (HM_OTHER_FY, by its full
 * path) says in that same shell. It tells the program and its surroundings apart.
 */
import { type Facts, type StepDef, answeredNonce, lastSeen, newNonce, startFerret, waitFor } from '../ctx.ts';

export const x1: StepDef = {
  id: 'x1',
  name: 'Probe: which fy, its hash, the session variable',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const other = process.env.HM_OTHER_FY ?? '';
    const nonce = newNonce();
    const prompt = [
      nonce,
      'RUN: F=$(command -v fy); echo "fy=$F"; sha256sum "$(readlink -f "$F")" | cut -c1-16',
      'RUN: echo "session-id-length=${#FY_SESSION_ID} token-length=${#FY_SESSION_TOKEN} mode=$FY_SESSION_MODE"',
      'RUN: fy status --subtree; echo "bare-status-rc=$?"',
      ...(other === ''
        ? []
        : [
            `RUN: sha256sum "$(readlink -f ${other})" | cut -c1-16; ${other} status --subtree; echo "other-status-rc=$?"`,
          ]),
    ].join('\n');
    const s = await startFerret(ctx, { name: 'Probe', prompt });
    const finished = s.id !== '' && (await waitFor('answered', () => answeredNonce(ctx, s.id, nonce), 120_000, 300));
    const results = (lastSeen(ctx, s.id)?.results ?? []).map(r => r.text.replace(/\s+/gu, ' ').trim().slice(0, 500));
    return { finished, other, results };
  },
};
