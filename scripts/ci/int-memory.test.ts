import { expect, test } from 'bun:test';
import { parseSample, report } from './int-memory.ts';

const line = (time: string, groups: string) => `${time}\tavail_mb=100\toom_kill=0\ttop=bun:1MB\tgroups=${groups}`;

test('a sample line gives each group its tree and runner megabytes; a line with none gives nothing', () => {
  const sample = parseSample(line('10:00:00', 'shard-1:900/120,shard-2:3100/2000'));
  expect(sample?.trees.get('shard-2')).toBe(3100);
  expect(sample?.runners.get('shard-2')).toBe(2000);
  expect(parseSample('10:00:15\tavail_mb=1\toom_kill=0\ttop=x')).toBeUndefined();
  expect(parseSample(line('10:00:30', ''))).toBeUndefined();
});

test('a part is judged by the largest SUM of its groups in one sample, never the sum of their separate peaks', () => {
  const samples = [
    parseSample(line('10:00:00', 'shard-1:5000/4000,shard-2:100/50,shard-7:900/10')),
    parseSample(line('10:00:15', 'shard-1:100/50,shard-2:6000/5000,shard-7:1000/10')),
  ].filter(sample => sample !== undefined);
  const jobOf = new Map([
    ['shard-1', 'a'],
    ['shard-2', 'a'],
    ['shard-7', 'b'],
  ]);
  const { groups, parts } = report(samples, jobOf);
  expect(groups.get('shard-1')).toEqual({ tree: 5000, runner: 4000 });
  expect(groups.get('shard-2')).toEqual({ tree: 6000, runner: 5000 });
  expect(parts.get('a')).toEqual({ sum: 6100, at: '10:00:15' }); // 11,000 would be the sum of the peaks: they never overlapped
  expect(parts.get('b')).toEqual({ sum: 1000, at: '10:00:15' });
});

test('the job cgroup column is read when the log has it, and the largest sample wins', () => {
  const a = parseSample(`${line('10:00:00', 'shard-1:900/120')}\tcgroup_mb=7000`);
  const b = parseSample(`${line('10:00:15', 'shard-1:100/50')}\tcgroup_mb=9100`);
  expect(a?.cgroupMb).toBe(7000);
  expect(parseSample(line('10:00:30', 'shard-1:1/1'))?.cgroupMb).toBeUndefined();
  expect(report([a!, b!], new Map()).cgroup).toEqual({ mb: 9100, at: '10:00:15' });
});
