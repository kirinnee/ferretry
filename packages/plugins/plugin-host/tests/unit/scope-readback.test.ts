import { expect, test } from 'bun:test';
import { ScopeReadback } from '../../daemon/lib/scope-readback.ts';

const target = {
  unit: 'plugin-test.scope',
  cgroup: '0::/user.slice/plugin-test.scope\n',
  executable: '/bin/bun',
  child: '/host/child.mjs',
  memoryMiB: 128,
};
function fixture() {
  let members = '10\n11\n12\n13\n';
  let current = target.cgroup;
  let memory = '134217728';
  let swap = '0';
  let command = '/bin/bun\0--no-install\0run\0/host/child.mjs\0/entry.js\0--limits-scope\0';
  let reads = 0;
  const gate = new ScopeReadback({
    procFile: async (pid, file) => {
      if (pid === 10) throw new Error('wrapper exited');
      if (file === 'cgroup') return current;
      return pid === 13 ? command : '/bin/bwrap\0';
    },
    cgroupFile: async (path, file) => {
      expect(path).toBe('/user.slice/plugin-test.scope');
      if (file === 'memory.max') return memory;
      if (file === 'memory.swap.max') return swap;
      reads += 1;
      return members;
    },
  });
  return {
    gate,
    memory: (value: string) => {
      memory = value;
    },
    swap: (value: string) => {
      swap = value;
    },
    current: (value: string) => {
      current = value;
    },
    command: (value: string) => {
      command = value;
    },
    members: (value: string) => {
      members = value;
    },
    reads: () => reads,
  };
}

test('reads the actual waiting child, exact memory/swap caps and stable membership before allowing import', async () => {
  const f = fixture();
  expect(await f.gate.check(target)).toEqual({
    pid: 13,
    path: '/user.slice/plugin-test.scope',
    memoryMax: '134217728',
    swapMax: '0',
  });
  expect(f.reads()).toBe(2);
});

test('root controllers or a scope name alone are never evidence of an effective cap', async () => {
  const f = fixture();
  for (const cgroup of ['', '0::/wrong.scope', '1:memory:/user.slice/plugin-test.scope'])
    await expect(f.gate.check({ ...target, cgroup })).rejects.toThrow('expected user scope');
  for (const memory of ['max', '134217729', '134217727']) {
    f.memory(memory);
    await expect(f.gate.check(target)).rejects.toThrow('not effective');
  }
  f.memory('134217728');
  f.swap('max');
  await expect(f.gate.check(target)).rejects.toThrow('not effective');
});

test('refuses any additional membership record, even when the process reports exactly the same text', async () => {
  const f = fixture();
  for (const cgroup of [
    target.cgroup + target.cgroup,
    target.cgroup + '1:cpu:/other.scope\n',
    '1:cpu:/other.scope\n' + target.cgroup,
    target.cgroup + '\n',
    target.cgroup + 'extra text\n',
  ]) {
    f.current(cgroup);
    await expect(f.gate.check({ ...target, cgroup })).rejects.toThrow('expected user scope');
  }
});

test('refuses a scope containing two processes matching the waiting child', async () => {
  const gate = new ScopeReadback({
    procFile: async (_pid, file) =>
      file === 'cmdline' ? '/bin/bun\0/host/child.mjs\0--limits-scope\0' : target.cgroup,
    cgroupFile: async (_path, file) =>
      file === 'memory.max' ? '134217728' : file === 'memory.swap.max' ? '0' : '13\n14\n',
  });
  await expect(gate.check(target)).rejects.toThrow('more than one waiting limited child');
});

test('refuses missing, malformed, departed or moved children', async () => {
  const f = fixture();
  f.members('bad\n0\n-1\n9007199254740992\n');
  await expect(f.gate.check(target)).rejects.toThrow('not found');
  f.members('13');
  f.command('/bin/bun\0/another-host\0--limits-scope\0');
  await expect(f.gate.check(target)).rejects.toThrow('not found');
  f.command('/bin/bun\0/host/child.mjs\0--limits-scope\0');
  f.current('0::/other.scope');
  await expect(f.gate.check(target)).rejects.toThrow('changed scope');
  let reads = 0;
  const departed = new ScopeReadback({
    procFile: async (_pid, file) =>
      file === 'cmdline' ? '/bin/bun\0/host/child.mjs\0--limits-scope\0' : target.cgroup,
    cgroupFile: async (_path, file) => {
      if (file === 'memory.max') return '134217728';
      if (file === 'memory.swap.max') return '0';
      reads += 1;
      return reads === 1 ? '13' : '';
    },
  });
  await expect(departed.check(target)).rejects.toThrow('changed scope');
});
