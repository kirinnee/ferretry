// THROWAWAY: writes the moments of a call's start into /tmp/rig-times, the same four words in every build.
const d = 'packages/plugins/voice/daemon/'; const T = (w: string): string => `require('node:fs').appendFileSync('/tmp/rig-times', Date.now() + ' ${w}\\n');`;
const put = async (f: string, ways: [string, string][]): Promise<void> => { const s = await Bun.file(d + f).text(); const hit = ways.filter(([a]) => s.split(a).length === 2); if (hit.length !== 1) throw new Error(f + ': ' + hit.length + ' places'); await Bun.write(d + f, s.replace(hit[0]![0], () => hit[0]![1])); };
await put('lib/room/room-keeper.ts', [['this.hearing.resolve();', T('answer') + ' this.hearing.resolve();']]);
await put('adapters/voice-host-client.ts', [['this.startedMs = this.parts.clock.nowMs();', 'this.startedMs = this.parts.clock.nowMs(); ' + T('number')]]);
await put('lib/stream/opus.ts', [['if (may !== undefined) await may();', T('codec-asks') + ' if (may !== undefined) await may(); ' + T('codec-goes')], ["const thread = typeof source === 'function' ? source() : source;", T('codec-asks') + ' ' + T('codec-goes') + " const thread = typeof source === 'function' ? source() : source;"]]);
const waits = (call: string): [string, string] => ['if (!hears(model)) await this.' + call + ';', 'if (!hears(model)) { const from30 = Date.now(); await this.' + call + "; require('node:fs').appendFileSync('/tmp/rig-times', Date.now() + ' waited-' + model + '-' + (Date.now() - from30) + '\\n'); }"];
await put('lib/room/room-keeper.ts', [waits('afterHearing()'), waits('waitForHearing(false)'), waits('hearingAnswered()')]);
console.log('INSTRUMENTED');
