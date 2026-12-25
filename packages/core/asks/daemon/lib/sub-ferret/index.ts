import type { OwnerReach } from '../../../contract/v2/api.ts';

/**
 * WHAT A SUB-FERRET MAY NOT DO (docs/pack-mode.md § Sub-ferret limits).
 *
 * A **sub-ferret** is a session another session started (`config.parent`); a **lead** has none. Leads raise
 * the owner's agenda items and move the board's cards; a sub-ferret reports to its lead with `fy send` and
 * only adds notes and PR/branch links to its own card. The daemon refuses the rest by the caller's session
 * identity, so a weaker model cannot talk its way past it, and every refusal says whom to tell instead.
 *
 * Pure except for the {@link SubFerretDirectory} it reads: the agenda service, the board service and the
 * lane route each ask the same question here, so the three cannot disagree about who is a sub-ferret.
 */

/** The two facts the limits rest on. */
export interface SubFerretDirectory {
  /** The session that started this one (`config.parent`); `undefined` for a lead or an unknown session. */
  leadOf(sessionId: string): Promise<string | undefined>;
  /** What `fy send` takes to reach a session: its callsign when it has one, else its id. */
  addressOf(sessionId: string): Promise<string>;
  /**
   * Whether this session's lineage could be read at all. Optional: absent, a lineage that cannot be read is taken as a
   * lead (the board's rule). A directory that says `false` makes {@link subFerretRefusal} REFUSE, because an agenda
   * raise from a ferret that cannot be placed must not land on the owner's agenda (docs/pack-mode.md).
   */
  readable?(sessionId: string): Promise<boolean>;
  /**
   * The lineage read ONCE: whether it could be read and, when it could, who started the session. Optional. Given, it
   * is the only read {@link subFerretRefusal} makes, so "readable" and "the lead" cannot disagree between two lookups
   * (a provider that answered the first and went away before the second would otherwise read as a lead). A rejection
   * or `{ readable: false }` refuses.
   */
  lineage?(sessionId: string): Promise<Lineage>;
  /**
   * One ferret's record as the owner-reach rule reads it: its mode, and whether it still runs (unknown reads as live).
   * `undefined` for a ferret that cannot be read. Optional: absent, nobody can be read, so {@link ownerReachOf} refuses.
   */
  session?(
    sessionId: string,
  ): Promise<{ readonly mode: string; readonly live?: boolean; readonly birth?: string } | undefined>;
}

/** One read of a session's lineage: unreadable, or readable with the session that started it (absent for a lead). */
export type Lineage = { readonly readable: false } | { readonly readable: true; readonly lead: string | undefined };

/** No session is a sub-ferret: every caller is a lead. The default for a service built without a directory. */
export const NO_SUB_FERRETS: SubFerretDirectory = {
  leadOf: async () => undefined,
  addressOf: async sessionId => sessionId,
  // Every caller is the owner's own ferret: nobody works by itself.
  session: async () => ({ mode: 'interactive', birth: 'person' }),
};

/** What a sub-ferret may still do on the board: its own card, and every card in its own subtree. */
const SUB_FERRET_MAY_ON_BOARD =
  'note on, set the status and How to test of, and link a PR or branch to your own task, and drop or reassign tasks in your own subtree';

/** What a sub-ferret may still do on the agenda: read it and report to its lead. */
export const SUB_FERRET_MAY_ON_AGENDA = 'read the agenda and report to your lead';

/**
 * The sentence a refused sub-ferret reads: what it may not do, what it MAY do instead, and the command that reaches
 * who can do the rest. It speaks to the caller, never of "sub-ferrets" at large: a sub-ferret that leads a subtree of
 * its own is told what its subtree allows.
 */
const subFerretRefusalMessage = (doing: string, may: string, leadAddress: string, claim?: string): string =>
  `You are a sub-ferret, so you can't ${doing}. You may ${may}. ${
    claim === undefined
      ? `For anything else ask your lead: fy send ${leadAddress} "…"`
      : `Your lead holds this task: claim it first: ${claim}`
  }`;

/**
 * The refusal for `sessionId` doing `doing`, or `null` when it is a lead (or nobody the daemon knows has
 * started it). A directory that cannot answer refuses nothing: the limit narrows a ferret that is known to
 * be a sub-ferret, it never locks out one it cannot place. `claim` is the command that takes a card its lead holds
 * (`fy task claim F12`): given, the refusal sends the caller there instead of to its lead.
 */
export const subFerretRefusal = async (
  directory: SubFerretDirectory,
  sessionId: string,
  doing: string,
  may: string = SUB_FERRET_MAY_ON_BOARD,
  claim?: string,
): Promise<string | null> => {
  const unreadable = `You can't ${doing} just now: who started you cannot be read, so the daemon cannot tell whether you are a lead. Try again shortly, or ask the owner.`;
  let lead: string | undefined;
  if (directory.lineage !== undefined) {
    const read = await directory.lineage(sessionId).catch(() => ({ readable: false }) as const);
    if (!read.readable) return unreadable;
    lead = read.lead;
  } else if (directory.readable !== undefined) {
    if (!(await directory.readable(sessionId).catch(() => false))) return unreadable;
    // Readable a moment ago is not readable now: the read that decides is itself fail-closed.
    const found = await directory.leadOf(sessionId).then(
      value => ({ value }),
      () => undefined,
    );
    if (found === undefined) return unreadable;
    lead = found.value;
  } else {
    lead = await directory.leadOf(sessionId).catch(() => undefined);
  }
  if (lead === undefined) return null;
  // The ferret is told to reach the nearest ferret above it that is STILL RUNNING: `fy send` to one that has stopped starts it again, and costs money.
  const reach = await ownerReachOf(directory, sessionId).catch(() => undefined);
  if (reach !== undefined && !reach.allowed && reach.unreadable !== true && reach.lead !== undefined)
    return subFerretRefusalMessage(doing, may, reach.lead, claim);
  const address = await directory.addressOf(lead).catch(() => lead);
  return subFerretRefusalMessage(doing, may, address, claim);
};

/** Deepest lead chain the owner-reach rule follows to find a live interactive ferret above; a longer one is not searched further. */
const REACH_DEPTH = 16;

/** The one sentence a ferret that works by itself reads when it asks the owner (the ferret's lead is named when it has one). */
const worksByItself = (lead: string | undefined): string =>
  lead === undefined
    ? "You work by yourself, so you do not ask the owner. Ferretry has put your question on the owner's agenda; you will be told the answer."
    : `You work by yourself, so you do not ask the owner. Tell your lead, with the whole question: fy send ${lead} "…"`;

/** What a ferret that works by itself, with nobody above it, reads when it tries to hand the owner a result (a got-it) as if it were a question. */
const RESULT_SENTENCE =
  'You work by yourself, so you do not send the owner results: finish with fy signal done and your result; it stands on your page.';

/**
 * THE WHOLE DOOR a ferret's own ask, topic, item or agenda goes through: what it reads, or `null` to go on. A ferret that works by itself with
 * NOBODY LIVE above it has its question passed on by Ferretry (never "ask your lead", whom it cannot reach); every other sub-ferret is
 * refused as ever (naming the nearest ferret above it that still runs), and then the owner-reach rule has its say ({@link ownerDoorRefusal}).
 */
export const ownerDoor = async (
  directory: SubFerretDirectory,
  ferret: string,
  doing: string,
  may: string,
  question: { readonly words: string; readonly notice?: boolean; readonly result?: boolean },
  hold: ((ferret: string, question: string) => Promise<unknown>) | undefined,
): Promise<string | null> => {
  const reach = await ownerReachOf(directory, ferret).catch(() => undefined);
  const alone = reach !== undefined && !reach.allowed && reach.unreadable !== true && reach.lead === undefined;
  if (!alone) {
    const refused = await subFerretRefusal(directory, ferret, doing, may);
    if (refused !== null) return refused;
  }
  return await ownerDoorRefusal(directory, ferret, question, hold);
};

/**
 * THE DOOR OF A FERRET'S OWN ASK: what to do when a ferret that works by itself reaches for the owner. `null` lets it through (the owner's own
 * ferret, an owner or a daemon part). Else the sentence the ferret reads. With NO live ferret above it (and a ferret that could be read), Ferretry
 * itself puts the ferret's whole `question` on the owner's agenda through `hold` (the ONE item per ferret), and the sentence says so; a hold that
 * is refused (no room beside the question that already waits) gives its own sentence instead. A `notice` is not a question: it is refused and
 * nothing is raised for it (a ferret that works by itself sends no notices).
 */
export const ownerDoorRefusal = async (
  directory: SubFerretDirectory,
  ferret: string,
  question: { readonly words: string; readonly notice?: boolean; readonly result?: boolean },
  hold: ((ferret: string, question: string) => Promise<unknown>) | undefined,
): Promise<string | null> => {
  const reach = await ownerReachOf(directory, ferret);
  if (reach.allowed) return null;
  if (question.notice === true)
    return 'You work by yourself, so you do not send the owner notices. Put the result in your final reply: whoever started you reads it.';
  if (reach.lead !== undefined || reach.unreadable === true || hold === undefined) return reach.sentence;
  // A RESULT is no question: nobody above to tell, so nothing is passed on and the ferret is told where its result goes.
  if (question.result === true) return RESULT_SENTENCE;
  try {
    await hold(ferret, question.words);
  } catch (error) {
    return `You work by yourself, so you do not ask the owner, and Ferretry could not put your question on the agenda: ${error instanceof Error ? error.message : 'try again shortly'}`;
  }
  return reach.sentence;
};

/**
 * Whether the ferret is the owner's own: mode `interactive`, AND, when a ferret started it (birth `agent`), the ferret that started it is the
 * owner's own too, up the chain. An interactive helper that an autonomous ferret opened is a second way round the rule, so it is refused like
 * the one that opened it. A birth that is not recorded reads as a person's (an owner's ferret is never locked out by a missing field); a lead
 * that cannot be read, a cycle or a chain that is too deep is a doubt, and a doubt refuses.
 */
const ownersOwn = async (
  directory: SubFerretDirectory,
  ferret: string,
  first: { readonly mode: string; readonly birth?: string } | undefined,
): Promise<boolean> => {
  const seen = new Set<string>([ferret]);
  let current = ferret;
  let session = first;
  for (let depth = 0; depth < REACH_DEPTH; depth += 1) {
    if (session?.mode !== 'interactive') return false;
    if (session.birth !== 'agent') return true;
    const lead = await directory.leadOf(current).catch(() => undefined);
    if (lead === undefined || seen.has(lead)) return false;
    seen.add(lead);
    current = lead;
    session = await directory.session?.(lead).catch(() => undefined);
  }
  return false;
};

/**
 * MAY THIS FERRET REACH THE OWNER ITSELF ({@link OwnerReach}): ONE rule, asked by every door that is a ferret's own ask. Only a ferret whose
 * mode is `interactive` is allowed; `auto` (a lead or none), a mode that is missing and a ferret that cannot be read are refused, because the
 * owner's own ferret locked out for a moment is a retry and an autonomous one let through is a message the owner never wanted. Pure but for the
 * reads of the {@link SubFerretDirectory}; a read that fails is a refusal, never an allowance.
 */
export const ownerReachOf = async (directory: SubFerretDirectory, ferret: string): Promise<OwnerReach> => {
  const own = await directory.session?.(ferret).catch(() => undefined);
  if (await ownersOwn(directory, ferret, own)) return { allowed: true };
  // One walk up the lead chain gives both answers: the NEAREST ferret above that still runs (the one the sentence sends the question to: a
  // stopped lead would be started again by a message, which costs money, so it is passed over) and whether a live INTERACTIVE one is above.
  // A ferret above that cannot be read is not known to run, so it is passed over too.
  let nearest: string | undefined;
  let nearestId: string | undefined;
  let interactiveAbove = false;
  const seen = new Set<string>([ferret]);
  let current: string | undefined = await directory.leadOf(ferret).catch(() => undefined);
  for (let depth = 0; current !== undefined && !seen.has(current) && depth < REACH_DEPTH; depth += 1) {
    seen.add(current);
    const above = await directory.session?.(current).catch(() => undefined);
    if (above !== undefined && above.live !== false) {
      if (nearestId === undefined) nearestId = current;
      nearest ??= current;
      if (above.mode === 'interactive') {
        interactiveAbove = true;
        break;
      }
    }
    current = await directory.leadOf(current).catch(() => undefined);
  }
  const lead = nearest === undefined ? undefined : await directory.addressOf(nearest).catch(() => nearest);
  return {
    allowed: false,
    sentence:
      own === undefined
        ? "You can't ask the owner just now: who you are cannot be read. Tell your lead instead, or try again shortly."
        : worksByItself(lead),
    ...(own === undefined ? { unreadable: true as const } : {}),
    ...(lead === undefined ? {} : { lead }),
    ...(nearestId === undefined ? {} : { leadId: nearestId }),
    interactiveAbove,
  };
};

/** Whether `sessionId` was started by another session. */
export const isSubFerret = async (directory: SubFerretDirectory, sessionId: string): Promise<boolean> =>
  (await directory.leadOf(sessionId).catch(() => undefined)) !== undefined;

/** Deepest lineage the ancestor walk follows; a longer chain is treated as not an ancestor. */
const MAX_LINEAGE_DEPTH = 16;

/**
 * Whether `ancestorId` started `sessionId`, directly or through a chain of leads. Fails closed: a directory
 * that cannot answer, a cycle, or a chain past {@link MAX_LINEAGE_DEPTH} is "no", because this widens authority.
 */
export const isAncestorOf = async (
  directory: SubFerretDirectory,
  ancestorId: string,
  sessionId: string,
): Promise<boolean> => {
  const seen = new Set<string>([sessionId]);
  let current = sessionId;
  for (let depth = 0; depth < MAX_LINEAGE_DEPTH; depth += 1) {
    let lead: string | undefined;
    try {
      lead = await directory.leadOf(current);
    } catch {
      return false;
    }
    if (lead === undefined || seen.has(lead)) return false;
    if (lead === ancestorId) return true;
    seen.add(lead);
    current = lead;
  }
  return false;
};
