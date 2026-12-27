import { ApiError, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import { type FerretId, isBackground } from '../../contract/index.ts';
import { callerFerret } from './caller.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * `GET /v1/instructions/:part` (`fy instructions --text <part>`): the text of ONE part of the instructions as THIS computer has it now, for a ferret
 * that was started without it (a mode was off) and has just been told the mode is on. A ferret reads its own role's entries only, and only the
 * variant for a part that is ON; nothing here is a secret and nothing changes.
 */
const PARTS: Readonly<Record<string, string>> = { agenda: 'agenda', work: 'board', topics: 'topics' };

function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry } = f;
  return {
    routes: {
      'GET /v1/instructions/:part': async call => {
        const part = decodeParameter(call.params.get('part') ?? '') ?? '';
        const plugin = PARTS[part];
        if (plugin === undefined)
          throw new ApiError(404, `no part "${part}": ${Object.keys(PARTS).join(', ')}`, 'not-found');
        const own = callerFerret(call);
        const ferret = own === undefined ? undefined : registry.get(own as FerretId);
        const role = ferret?.role ?? 'lead';
        const background = ferret !== undefined && isBackground(ferret);
        const text = kernel.snapshot
          .current()
          .instructions.filter(
            entry =>
              String(entry.plugin) === plugin &&
              entry.when.withoutPlugin === undefined &&
              (entry.when.background === undefined || entry.when.background === background) &&
              (entry.when.role === undefined || entry.when.role === 'any' || entry.when.role === role),
          )
          .map(entry => entry.text.trim())
          .join('\n\n');
        if (text === '')
          throw new ApiError(404, `this computer has no instructions for ${part} right now`, 'not-found');
        return jsonResponse({ part, text });
      },
    },
  };
}

export default { id: 'instructions-part', register } satisfies FerretsFeature;
