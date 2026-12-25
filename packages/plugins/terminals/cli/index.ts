import { endpointsClient, implementCli } from '@ferretry/kernel/manifest';
import { TerminalsEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { ambientTmuxEnvironment, BunTmuxAttachProcess, ExactTmuxAttacher } from './adapters/attach/tmux-attacher.ts';
import { TerminalToolsClient } from './lib/agent-tools/client.ts';
import { TerminalVerbs } from './lib/agent-tools/controller.ts';
import { UsageError, Words } from './lib/args.ts';
import { AttachController } from './lib/attach/controller.ts';
import { RealJobProcess, RealJobSignals, RealJobTimers } from './adapters/jobs/process-ports.ts';
import { RealProcStart } from './adapters/end-outside/proc-start.ts';
import { EndOutsideVerb } from './lib/end-outside/controller.ts';
import { JobVerbs } from './lib/jobs/controller.ts';
import { TerminalSlotsController } from './lib/terminal-slots/controller.ts';

/**
 * The Terminals `fy` half (§2.3): the `terminal …` verbs and `attach` (today's `registerTerminalCommands`, the
 * terminal-slot commands and `fy attach`). Composition only: every verb is a controller over the plugin's client.
 */
export default implementCli(manifest, {
  build: ({ client, io, env }) => {
    const api = endpointsClient(TerminalsEndpoints, client);
    const jobs = new JobVerbs(api, io, {
      self: new RealJobProcess(),
      signals: new RealJobSignals(),
      timers: new RealJobTimers(),
      sessionId: env?.FY_SESSION_ID,
    });
    const endOutside = new EndOutsideVerb(api, io, { procs: new RealProcStart(), sessionId: env?.FY_SESSION_ID });
    const verbs = new TerminalVerbs(new TerminalToolsClient(api, client), io);
    const slots = new TerminalSlotsController(api, io);
    const attach = new AttachController(
      api,
      new ExactTmuxAttacher(new BunTmuxAttachProcess(), ambientTmuxEnvironment(), message => io.err(`${message}\n`)),
      io,
    );
    return {
      verbs: {
        'terminal list': async invocation => await verbs.list(invocation),
        'terminal open': async invocation => await verbs.open(invocation),
        'terminal send': async invocation => await verbs.send(invocation),
        'terminal read': async invocation => await verbs.read(invocation),
        'terminal wait': async invocation => await verbs.wait(invocation),
        'terminal close': async invocation => {
          const words = new Words(invocation);
          const allFinished = words.on('all-finished');
          if (!allFinished) return await verbs.close(invocation);
          if (words.args.length > 0) {
            io.err(`${new UsageError('close one terminal by name, or pass --all-finished (not both)').message}\n`);
            return 2;
          }
          return await slots.closeFinished({ json: words.on('json') });
        },
        'terminal end-outside': async invocation => await endOutside.endOutside(invocation),
        'terminal slots': async invocation => await slots.slots({ json: new Words(invocation).on('json') }),
        'terminal ask': async invocation => await verbs.ask(invocation),
        'terminal takeover': async invocation => await verbs.takeover(invocation),
        'terminal handback': async invocation => await verbs.handback(invocation),
        'terminal handover': async invocation => await verbs.handover(invocation),
        'terminal control': async invocation => await verbs.control(invocation),
        attach: async invocation => await attach.attach(invocation),
        'job run': async invocation => await jobs.run(invocation),
        'job attach': async invocation => await jobs.attach(invocation),
        'job logs': async invocation => await jobs.logs(invocation),
        'job wait': async invocation => await jobs.wait(invocation),
        'job stop': async invocation => await jobs.stopJob(invocation),
        'job ls': async invocation => await jobs.ls(invocation),
      },
    };
  },
});
