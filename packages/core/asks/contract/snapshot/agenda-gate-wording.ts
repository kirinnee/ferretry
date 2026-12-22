/**
 * WHAT A TASK ASK SAYS, FROM ITS LANE'S WORKFLOW (docs/agenda.md § One ask, docs/board.md § Tasks show progress).
 *
 * The agenda item is the ONLY place a gated task is answered, so it speaks for the lane in its own words: a lane the
 * owner TRIES things in says "try it" and answers Good (one tap) or words (what is wrong); a lane the owner APPROVES
 * says what is approved and answers the lane's option or words (what to change first). Both ends read the wording
 * here, from the gate alone — never from a lane's name — so a workflow's style is the lane's stage, nothing else.
 *
 * Pure and total. Nothing here moves a task: the labels it picks are the ones the daemon already answers.
 */

/**
 * The product the guide is written by: its release repository (`<owner>/<product>`, from the caller's own single
 * source) and the name said in prose. Only a PR of THAT repository is shipped in it, and only then does updating it
 * install the change; a task on another project's board names that project's repository and release instead.
 */
export interface GuideProduct {
  readonly repository: string;
  readonly name: string;
}
