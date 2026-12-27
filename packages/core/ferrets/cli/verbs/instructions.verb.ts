import { instructionsReport, renderInstructionsReport } from '../../contract/instructions-report.ts';
import { on, text } from '../lib/verb-io.ts';
import { BINARY, defineVerbs } from './context.ts';

export default defineVerbs(({ client, env, verb }) => ({
  instructions: verb(async (invocation, presenter) => {
    const part = text(invocation, 'text');
    if (part !== undefined) {
      const answer = (await client.call('GET /v1/instructions/:part', { params: { part } })) as {
        readonly text: string;
      };
      presenter.lines([answer.text]);
      return;
    }
    const report = instructionsReport(env ?? {});
    if (on(invocation, 'json')) presenter.json(report);
    else presenter.lines([renderInstructionsReport(report, BINARY)]);
  }),
}));
