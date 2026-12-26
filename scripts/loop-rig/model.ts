/** A made-up model on loopback: it plays every seat of the loop from the words the seat was given, and logs what it was asked. */
import { appendFileSync } from 'node:fs';
const port = Number(process.argv[2]);
const LOG = process.env.RIG_LOG ?? '/tmp/model.jsonl';
type Block = { text: string } | { tool: string; input: unknown };
const sse = (event: string, data: object): string => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
const flat = (c: unknown): string =>
  typeof c === 'string' ? c : ((c as any[]) ?? []).map(b => (b.type === 'text' ? b.text : b.type === 'tool_result' ? `[result] ${typeof b.content === 'string' ? b.content : flat(b.content)}` : '')).join('\n');
/** `three-fails`: three rounds really fail, then the design is new. `three-stops`: the same, and the checkpointer stops the loop. */
const STORY = process.env.RIG_STORY ?? '';
const PAGE = 'The greeting takes the name of who reads it.';
const playStory = (words: string, task: string, round: number, sha: string): string | undefined => {
  if (STORY === 'way-back') {
    const go = /wait for the file (\S+) and run it/u.exec(words)?.[1];
    if (go !== undefined) return `for i in $(seq 500); do [ -f ${go} ] && break; sleep 1; done; sh ${go}`;
    const finish = LOG.replace(/[^/]+$/u, 'finish');
    if (/Build the WHOLE piece/u.test(words))
      return round === 1
        ? "printf 'half done in round 1\\n' > half-1.txt; sleep 110; echo still at it"
        : `printf 'half done in round ${round}\\n' > half-${round}.txt; for i in $(seq 560); do [ -f ${finish} ] && break; sleep 1; done; rm half-${round}.txt; printf 'hello reader\\n' > greeting.txt; git add -A; git commit -qm 'greet the reader'; fy signal done "built round ${round}"`;
    if (/Do NOT edit files or push|The reviewers read commit/u.test(words)) return undefined;
    return 'echo waiting for work';
  }
  if (STORY === 'owner-stops' || STORY === 'lead-ended') {
    const go = /wait for the file (\S+) and run it/u.exec(words)?.[1];
    if (go !== undefined) return `for i in $(seq 90); do [ -f ${go} ] && break; sleep 1; done; sh ${go}`;
    // With the lead gone the second round really builds, is reviewed and passes (the ordinary play).
    if (STORY === 'lead-ended' && round > 1 && /Build the WHOLE piece|Do NOT edit files or push/u.test(words)) return undefined;
    if (STORY === 'lead-ended' && /The reviewers read commit/u.test(words)) return undefined;
    if (/Build the WHOLE piece/u.test(words))
      return `mkdir -p deep; printf 'half done in round ${round}\\n' > half-${round}.txt; printf 'deep ${round}\\n' > deep/new.txt; printf 'hello\\n' > greeting.txt; git add greeting.txt; sleep 110; echo still at it`;
    return 'echo waiting for work';
  }
  if (/Build the WHOLE piece/u.test(words))
    return `ls; printf '${words.includes(PAGE) ? 'hello reader' : `hello, try ${round}`}\\n' > greeting.txt; git add -A; git commit -qm 'greet, round ${round}'; fy signal done "built round ${round}"`;
  if (/Do NOT edit files or push/u.test(words)) {
    const issue = /add `--issue <id>`: (issue-[0-9]+)/u.exec(words)?.[1];
    return `if git show ${sha}:greeting.txt | grep -q reader; then fy round verdict ${task} --ready --sha ${sha}; else fy round finding ${task} --sha ${sha} --lens rules --severity high --text "the greeting names nobody" --evidence "test:greeting.test names the reader" --at greeting.txt:1${issue === undefined ? '' : ` --issue ${issue}`}; fy round verdict ${task} --blocked --sha ${sha}; fi; fy signal done reviewed`;
  }
  if (/Answer ONE question about the GOALS/u.test(words))
    return STORY === 'three-stops'
      ? `fy round checkpoint ${task} --answer not-worth-it --why "a better greeting changes nothing for anybody"; fy signal done not-worth-it`
      : `fy round checkpoint ${task} --answer go-on --why "one word is missing, no more"; fy signal done go-on`;
  if (/is the APPROACH wrong/u.test(words)) return `p=$(mktemp); echo '${PAGE}' > $p; fy round redesign ${task} --new $p --why "every build greets nobody in particular"; fy signal done new`;
  return undefined;
};
/** What each seat does, as one command. `seen`: how many times this conversation was given a task. */
const play = (words: string, seen: number): string => {
  const task = /\b(F[0-9]+)\b/u.exec(words)?.[1] ?? 'F1';
  const round = Number(/round ([0-9]+)/iu.exec(words)?.[1] ?? 1);
  const sha = /read commit ([0-9a-f]{40})/iu.exec(words)?.[1] ?? '';
  if (STORY !== '') {
    const said = playStory(words, task, round, sha);
    if (said !== undefined) return said;
  }
  if (/the program ran its checks on it: they are RED/u.test(words))
    return `printf 'hello\\n' > greeting.txt; git add -A; git commit -qm 'say hello'; fy signal done "sent back in conversation turn ${seen}: greeting fixed"`;
  if (/Build the WHOLE piece/u.test(words))
    return round === 1
      ? `ls; printf 'good day\\n' > greeting.txt; git add -A; git commit -qm 'a first greeting'; fy signal done "built round ${round}"`
      : `ls; sleep 45; printf 'hello reader\\n' > greeting.txt; git add -A; git commit -qm 'greet the reader'; fy signal done "built round ${round}"`;
  if (/The reviewers read commit/u.test(words)) {
    const found = [...new Set([...words.matchAll(/^> (fnd-[0-9]+) \(issue/gmu)].map(m => m[1]))];
    const old = [...new Set([...(words.split('EARLIER NEEDS')[1]?.split('Each finding gets')[0] ?? '').matchAll(/(fnd-[0-9]+)/gu)].map(m => m[1]))];
    const answer = { sha, places: found.filter(f => !old.includes(f)).map(finding => ({ place: 'need', finding, why: 'nobody feels greeted', mustHold: 'the greeting names the reader' })), earlier: old.map(finding => ({ finding, gone: true, how: 'the greeting names the reader now' })), keep: ['the file ends with a new line'] };
    return `f=$(mktemp); cat > $f <<'JSON'\n${JSON.stringify(answer)}\nJSON\nfy round weigh ${task} --file $f && fy signal done weighed`;
  }
  if (/Do NOT edit files or push/u.test(words))
    return round === 1
      ? `git show --stat ${sha} | head -5; fy round finding ${task} --sha ${sha} --lens rules --severity high --text "the greeting has no name" --evidence "test:greeting.test names the reader" --at greeting.txt:1; fy round verdict ${task} --blocked --sha ${sha}; fy signal done blocked`
      : `git show --stat ${sha} | head -5; fy round verdict ${task} --ready --sha ${sha}; fy signal done ready`;
  if (/Answer ONE question about the GOALS/u.test(words)) return `fy round checkpoint ${task} --answer go-on --why "it can be done"; fy signal done go-on`;
  if (/is the APPROACH wrong/u.test(words)) return `fy round redesign ${task} --keep --why "the way is right"; fy signal done keep`;
  return STORY === 'old-run' ? (/start one reviewer/u.test(words) ? "fy new --mode interactive --runtime rig-review --name 'Old Reviewer' --allow-scratch --json 'Say hello, then wait for work.'" : 'echo waiting for work') : `echo nothing to play; fy signal done "nothing to play"`;
};
Bun.serve({
  hostname: '127.0.0.1',
  port,
  idleTimeout: 120,
  fetch: async request => {
    const raw = await request.text();
    if (new URL(request.url).pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 1 });
    const body = JSON.parse(raw || '{}');
    const msgs: any[] = body.messages ?? [];
    const main = Array.isArray(body.tools) && body.tools.some((t: any) => t.name === 'Bash');
    const asks = msgs.filter(m => m.role === 'user' && /turns\/turn-[0-9]+\.md/u.test(flat(m.content)) && !flat(m.content).startsWith('[result]'));
    const lastAsk = msgs.lastIndexOf(asks.at(-1));
    const file = [...flat(asks.at(-1)?.content).matchAll(/(\/[^\s"']+\/turns\/turn-[0-9]+\.md)/gu)].at(-1)?.[1];
    const results = msgs.slice(lastAsk + 1).filter(m => m.role === 'user' && Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result'));
    let blocks: Block[];
    let note = 'side';
    let seat = '';
    if (!main || file === undefined) blocks = [{ text: 'OK' }];
    else if (results.length === 0) { note = `reads ${file}`; blocks = [{ tool: 'Bash', input: { command: `cat ${file}`, description: 'read the task' } }]; }
    else if (results.length === 1) {
      // Brought back after a restart, the ferret is given a note, not a task: it goes on with the task it was given first.
      const said = flat(results[0].content);
      const firstAsk = msgs.indexOf(asks[0]);
      const first = flat(msgs.slice(firstAsk + 1).find((m: any) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result'))?.content ?? '');
      const own = play(said, asks.length);
      const command = own.startsWith('echo nothing') && asks.length > 1 ? play(first, asks.length) : own;
      seat = /You are the (.+?) of round ([0-9]+)/u.exec(said)?.slice(1).toReversed().join(' ') ?? '';
      note = `plays: ${command.slice(0, 160)}`;
      blocks = [{ tool: 'Bash', input: { command, description: 'do the work', timeout: 600000 } }];
    } else { note = `answer: ${flat(results.at(-1).content).slice(0, 900)}`; blocks = [{ text: 'Done.' }]; }
    appendFileSync(LOG, `${JSON.stringify({ t: new Date().toISOString(), who: file?.split('/').at(-3) ?? '', main, n: msgs.length, asks: asks.length, seat, note, last: main ? flat(msgs.at(-1)?.content).slice(0, 900) : '' })}\n`);
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } };
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      start(c) {
        const put = (e: string, d: object): void => c.enqueue(enc.encode(sse(e, d)));
        put('message_start', { message });
        let tool = false;
        for (const [index, b] of blocks.entries()) {
          if ('text' in b) {
            put('content_block_start', { index, content_block: { type: 'text', text: '' } });
            put('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
          } else {
            tool = true;
            put('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${index}`, name: b.tool, input: {} } });
            put('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
          }
          put('content_block_stop', { index });
        }
        put('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 40 } });
        put('message_stop', {});
        c.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  },
});
console.log(`model on ${port}`);
