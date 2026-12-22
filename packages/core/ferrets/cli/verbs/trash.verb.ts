import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { TrashPathsAnswerSchema } from '../../contract/trash.ts';
import { defineVerbs } from './context.ts';

export default defineVerbs(({ client, environment, verb }) => ({
  'rm <paths...>': verb(async (invocation, _presenter, io) => {
    const answer = TrashPathsAnswerSchema.parse(
      await client.call('POST /v1/worktrees/trash', {
        body: { paths: invocation.args.map(path => resolve(environment.cwd ?? '.', path)) },
        headers: { 'x-fy-request-id': randomUUID() },
      }),
    );
    if (invocation.options['json'] === true) io.report(JSON.stringify(answer, null, 2));
    else {
      for (const moved of answer.moved) io.report(`${moved.path} → ${moved.trash}`);
      for (const refused of answer.refused) io.error(`Refused ${refused.path}: ${refused.reason}`);
      for (const uncertain of answer.uncertain ?? []) io.error(`Unconfirmed ${uncertain.path}: ${uncertain.reason}`);
    }
    if (answer.refused.length > 0 || (answer.uncertain?.length ?? 0) > 0) io.setExitCode(1);
  }),
}));
