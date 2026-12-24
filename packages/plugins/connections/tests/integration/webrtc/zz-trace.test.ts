import { it } from 'bun:test';
import { initLogger } from 'node-datachannel';
import { NodeDataChannelEngine } from '../../../daemon/adapters/webrtc/node-datachannel-engine.ts';
import { clock } from '../../support/io.ts';

it('trace: selftest x6 with the library log on', async () => {
  let log: string[] = [];
  const t0 = performance.now();
  for (let i = 0; i < 6; i += 1) {
    log = [];
    initLogger('Verbose', (level: string, message: string) => {
      if (!message.includes('juice:')) log.push(`${(performance.now() - t0).toFixed(1)} ${level} ${message}`);
    });
    const engine = new NodeDataChannelEngine({ clock });
    const report = await engine.selfTest();
    if (report.kind !== 'ready') {
      await new Promise(resolve => setTimeout(resolve, 400));
      console.log(`TRACE-RED round ${i}: ${JSON.stringify(report)}`);
      console.log(log.slice(-160).join('\n'));
      engine.release();
      throw new Error('TRACE-RED');
    }
    log.push(`${(performance.now() - t0).toFixed(1)} JS selftest ready, releasing`);
    engine.release();
  }
});
