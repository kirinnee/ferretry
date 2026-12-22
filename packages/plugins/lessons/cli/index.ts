import { endpointsClient, implementCli } from '@ferretry/kernel/manifest';
import { LessonsEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { lessonVerbs } from './lib/verbs.ts';

/** `fy lesson …` (docs/lessons.md): every verb is a thin call on a lesson route; a refusal prints its sentence and exits 1. */
export default implementCli(manifest, {
  build: ({ client, io }) => ({ verbs: lessonVerbs(endpointsClient(LessonsEndpoints, client), io) }),
});
