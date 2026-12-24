import { it } from 'bun:test';
import { NodeDataChannelEngine } from '../../../daemon/adapters/webrtc/node-datachannel-engine.ts';
import { clock } from '../../support/io.ts';

it('rounds: the real self-test six times in one process', async () => {
  const reds: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const engine = new NodeDataChannelEngine({ clock });
    const report = await engine.selfTest();
    engine.release();
    if (report.kind !== 'ready') reds.push(`ROUND-RED ${i}: ${report.reason}`);
  }
  if (reds.length > 0) throw new Error(reds.join('\n'));
});
