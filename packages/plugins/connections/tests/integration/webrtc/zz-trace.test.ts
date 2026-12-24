import { it } from 'bun:test';
import nodeDataChannel from 'node-datachannel';
import { NodeDataChannelEngine } from '../../../daemon/adapters/webrtc/node-datachannel-engine.ts';
import { clock } from '../../support/io.ts';

it('trace: selftest x6 with the library log on', async () => {
  nodeDataChannel.initLogger('Verbose');
  const lines: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const engine = new NodeDataChannelEngine({ clock });
    const report = await engine.selfTest();
    engine.release();
    if (report.kind !== 'ready') {
      lines.push(`TRACE-RED round ${i}: ${JSON.stringify(report)}`);
      break;
    }
  }
  if (lines.length > 0) throw new Error(lines.join('\n'));
});
