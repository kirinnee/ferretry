/** What a computer's first page says of an update, in plain words: the line that needs the person, and the quiet fact. */
import { type DaemonUpdateView, isNoReleaseYet, knownLatestRelease, majorOfVersion } from '../../contract/index.ts';
import { behindSentence, updateOffer } from './behind.ts';
import { buildName, cameOut, type SaidBuild } from './build-words.ts';

/** The public versions a computer on the test build names: the one it runs, and the newest. */
export interface SaidBuilds {
  readonly runs?: SaidBuild | undefined;
  readonly newest?: SaidBuild | undefined;
}

export interface UpdatesNeed {
  readonly title: string;
  readonly why: string;
}

/** The old panel's rule for silence, kept: it spoke only for a daemon that is behind a release it knows. */
export function updatesNeed(view: DaemonUpdateView, builds: SaidBuilds = {}): UpdatesNeed | undefined {
  if (view.previewBehind === true) {
    const number = builds.newest?.number;
    const when = cameOut(builds.newest);
    return {
      title: number === undefined ? 'A newer version is there' : `A newer version is there: ${number}`,
      why: `${when === undefined ? '' : `${when} `}One press puts it in. Most ferrets go on running.`,
    };
  }
  const latest = knownLatestRelease(view.check);
  if (behindSentence(view) === undefined || latest === undefined) return undefined;
  const offer = updateOffer(view);
  const why =
    offer.kind === 'busy'
      ? offer.sentence
      : `This computer runs ${view.current}. ${
          offer.kind === 'steps' ? 'Updating takes a few steps you do yourself.' : 'It can update itself.'
        }`;
  return { title: `Update to ${latest.version} is ready`, why };
}

export interface UpdatesFact {
  readonly tone: 'ok' | 'warn';
  readonly words: string;
}

/** The quiet fact: the version running. While a line above says the update is ready, this says it in two words: an amber version alone explains nothing. */
export function updatesFact(view: DaemonUpdateView, builds: SaidBuilds = {}): UpdatesFact {
  const running = buildName(view.current, view.previewBehind === undefined ? undefined : builds.runs);
  if (updatesNeed(view) !== undefined) return { tone: 'warn', words: `${running}, update ready` };
  if (view.previewBehind === null) return { tone: 'ok', words: `${running}, not checked for updates yet` };
  if (view.previewBehind === false) return { tone: 'ok', words: `${running}, up to date` };
  if (view.check.state === 'never') return { tone: 'ok', words: `${running}, not checked for updates yet` };
  if (isNoReleaseYet(view))
    return { tone: 'ok', words: `${running}, no ${String(majorOfVersion(view.current))}.x release yet` };
  if (view.check.state === 'failed' && view.check.lastKnown === undefined)
    return { tone: 'warn', words: `${running}, could not check for updates` };
  return { tone: 'ok', words: `${running}, up to date` };
}
