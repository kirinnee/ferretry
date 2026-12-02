import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { TranscriptFiles } from './adapters/transcripts.ts';
import { plainServers } from './lib/mcp.ts';
import { AcpRunner } from './runner.ts';

export default implementDaemon(manifest, {
  build({ kernel }) {
    const runner = new AcpRunner({
      spawn: kernel.spawn,
      clock: kernel.clock,
      redaction: kernel.redaction,
      log: kernel.log.child('acp'),
      transcripts: new TranscriptFiles(kernel.state),
      // This build has no way to open a `${secret:NAME}` for an agent (use, never read): a server that names one is refused.
      mcp: async (_ferret, servers) => plainServers(servers),
    });
    return { hooks: { 'runners:acp': runner }, provides: { acp: runner } };
  },
});
