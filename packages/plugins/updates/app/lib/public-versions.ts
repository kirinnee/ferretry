/**
 * THE PUBLIC VERSIONS OF THE TEST BUILD, newest first: `config/public-versions.txt`, stamped in by the app's build. Every test build is
 * `5.0.0`, so a person tells two of them apart by this number and by when each came out. The first line is the build that carries the
 * file: its time is the build's own stamp, for the file is written before that version is out. A release carries no list.
 */
import { BUILD_TIME } from '@ferretry/kernel/contract';

declare const __FY_PUBLIC_VERSIONS__: string | undefined;

export interface PublicVersion {
  readonly number: string;
  /** When it came out (ISO 8601); absent when nothing says it. */
  readonly at?: string;
  readonly title: string;
}

/** `<number> | <time, or - while it is not out> | <title>`, one a line. */
const LINE = /^(\d+\.\d+) \| (\S+) \| (\S.*)$/u;

/** `stamp`: the unix time, in seconds, of the build that carries the text; 0 for a build with none. */
export const parsePublicVersions = (text: string, stamp: number): readonly PublicVersion[] =>
  text.split('\n').flatMap((line, index) => {
    const [, number, time, title] = LINE.exec(line.trim()) ?? [];
    if (number === undefined || time === undefined || title === undefined) return [];
    const at = index === 0 && stamp > 0 ? stamp * 1000 : Date.parse(time);
    return [{ number, title, ...(Number.isNaN(at) ? {} : { at: new Date(at).toISOString() }) }];
  });

/** The versions this build knows of: its own first. None in a release and in a run from source. */
export const bundledPublicVersions = (): readonly PublicVersion[] =>
  typeof __FY_PUBLIC_VERSIONS__ === 'string' ? parsePublicVersions(__FY_PUBLIC_VERSIONS__, BUILD_TIME) : [];

/** The numbers this device has not seen in "What's new". One that saw only a release's notes has seen none of them. */
export function newPublicVersions(
  versions: readonly PublicVersion[],
  lastViewed: string | null,
): ReadonlySet<string> {
  if (lastViewed === null) return new Set();
  const seen = versions.findIndex(version => version.number === lastViewed);
  return new Set((seen === -1 ? versions : versions.slice(0, seen)).map(version => version.number));
}
