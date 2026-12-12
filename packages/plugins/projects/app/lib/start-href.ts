import { daemonHomeHref } from '@ferretry/app';

/**
 * Where "Start a ferret here" goes: Ferrets' New ferret screen (`/d/<daemon>/new`) with this folder in its Folder field
 * (`?folder=`) and, when the project names one, its runtime (`&agent=`). Both are only PREFILLS: the page's start still goes
 * through the daemon's own fence and grants, so a folder named here is never trusted just because it was named here, and a
 * runtime that cannot start is ignored by the picker. Projects' hub imports this too.
 */
export const startFerretHref = (daemon: string, folder: string, agent?: string): string =>
  `${daemonHomeHref(daemon)}/new?folder=${encodeURIComponent(folder)}${
    agent === undefined || agent === '' ? '' : `&agent=${encodeURIComponent(agent)}`
  }`;
