/** Inserted in the child host, after its approved half loads. It never runs inside the daemon. */
export const CHILD_HOOKS = String.raw`
const activeJobs = new Set();
async function answerHook(message) {
  let call;
  try { call = JSON.parse(message.body); } catch { return { status: 400 }; }
  const group = call.kind === 'command' ? half.commands : call.kind === 'tool' ? half.tools : call.kind === 'job' ? half.jobs : undefined;
  const handler = group && Object.hasOwn(group, call.name) ? group[call.name] : undefined;
  if (typeof handler !== 'function') return { status: 404 };
  const job = call.kind === 'job';
  if (job && activeJobs.has(call.name)) return { status: 409 };
  if (job) activeJobs.add(call.name);
  try {
    const result = await handler(call.kind === 'command' ? { args: call.args, options: call.options } : call.kind === 'tool' ? call.input : undefined);
    return { json: result === undefined ? null : result };
  } finally { if (job) activeJobs.delete(call.name); }
}
`;
