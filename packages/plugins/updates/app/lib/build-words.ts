/** How a person is told of one public version of the test build: its number, and when it came out on their own clock. */
import { viewerMoment } from '@ferretry/app';

/** What the computer, or this app, says of one version; both parts can be missing. */
export interface SaidBuild {
  readonly number?: string | undefined;
  readonly at?: string | undefined;
}

/** "Came out Dec 31, 11:55 PM PST.", or nothing where nobody said when. */
export const cameOut = (build: SaidBuild | undefined): string | undefined =>
  build?.at === undefined ? undefined : `Came out ${viewerMoment(build.at)}.`;

/** "Ferretry 69.13": the public number, and the release number where there is none. */
export const buildName = (version: string, build: SaidBuild | undefined): string => `Ferretry ${build?.number ?? version}`;
