/** THROWAWAY. A program of its own that asks the daemon every half second and writes down how long each answer took. */
const [url, token, seconds] = process.argv.slice(2) as [string, string, string];
const waits: number[] = []; const slow: string[] = []; let failed = 0; const end = Date.now() + Number(seconds) * 1000; const open: Promise<void>[] = [];
while (Date.now() < end && !(await Bun.file('/tmp/ask-stop').exists())) {
  const at = Date.now();
  open.push(fetch(`${url}/v1/ferrets`, { headers: { authorization: `Bearer ${token}`, 'x-ferretry-client': 'cli' }, signal: AbortSignal.timeout(60_000) }).then(async r => { await r.text(); if (!r.ok) failed += 1; const ms = Date.now() - at; waits.push(ms); if (ms > 250) slow.push(`${new Date(at).toISOString().slice(11, 19)} ${ms}`); }, () => { failed += 1; }));
  await Bun.sleep(Math.max(0, 500 - (Date.now() - at)));
}
await Promise.all(open); waits.sort((a, b) => a - b);
console.log(`ASKED ${open.length} times, answered ${waits.length}, failed ${failed}; middle ${waits[waits.length >> 1]} ms, 99 of 100 under ${waits[Math.floor(waits.length * 0.99)]} ms, LONGEST ${waits.at(-1)} ms; over 250 ms: ${slow.join(', ') || 'none'}`);
