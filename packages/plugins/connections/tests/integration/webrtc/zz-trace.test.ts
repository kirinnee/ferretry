import { it } from 'bun:test';
import { initLogger } from 'node-datachannel';
import { NodeDataChannelEngine } from '../../../daemon/adapters/webrtc/node-datachannel-engine.ts';
import { clock } from '../../support/io.ts';

it('trace: selftest x6 with the library log on', async () => {
  let log: string[] = [];
  initLogger('Verbose', (level: string, message: string) => void log.push(`${performance.now().toFixed(1)} ${level} ${message}`));
  for (let i = 0; i < 6; i += 1) {
    log = [];
    const engine = new NodeDataChannelEngine({ clock });
    const report = await engine.selfTest();
    engine.release();
    if (report.kind !== 'ready') {
      console.log(`TRACE-RED round ${i}: ${JSON.stringify(report)}`);
      console.log(log.slice(-150).join('\n'));
      throw new Error('TRACE-RED');
    }
  }
});
