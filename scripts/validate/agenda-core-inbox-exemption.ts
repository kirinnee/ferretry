import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the one browser scene of the Agenda's Inbox also draws CORE's Inbox page (the page the owner sees with the
 * Agenda off) so one visual step can measure that its Requests group stands on the same lines as the Agenda's, which no fake can show: the
 * proof is the two real pages side by side. Core never imports the Agenda, and production code of the Agenda never imports core's page.
 *
 * EXACTLY ONE EDGE: that scene's import of core Asks' `requests-rows.tsx`. Nothing else of Asks and no other file of the Agenda.
 */
const SCENE = 'tests/integration/app/fixtures/places-scene.tsx';
const ROWS = 'app/features/asks/requests-rows.tsx';

export function agendaCoreInboxExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-agenda' &&
    edge.from === resolve(edge.fromPkg.dir, SCENE) &&
    edge.toPkg?.name === '@ferretry/core-asks' &&
    edge.toArea === 'app' &&
    resolve(dirname(edge.from), edge.specifier) === resolve(edge.toPkg.dir, ROWS)
  );
}
