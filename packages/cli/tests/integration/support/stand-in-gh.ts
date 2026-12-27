/** The stand-in `gh`: what it is started with goes to the stand-in GitHub, and that one's answer is what it prints. The token is not looked at. */
const [url, ...argv] = process.argv.slice(2);
const answer = await fetch(`${url ?? ''}/stand-in/gh`, { method: 'POST', body: JSON.stringify({ argv }) });
const { code, out, err } = (await answer.json()) as { code: number; out: string; err: string };
process.stdout.write(out);
process.stderr.write(err);
process.exit(code);
