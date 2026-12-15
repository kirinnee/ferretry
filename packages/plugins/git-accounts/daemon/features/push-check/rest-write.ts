/** Known writes whose effects stay inside the repository named by the endpoint. No repository administration. */
const WRITES: Readonly<Record<string, readonly RegExp[]>> = {
  POST: [
    /^pulls$/u,
    /^pulls\/[0-9]+\/(?:reviews|comments|requested_reviewers)$/u,
    /^pulls\/[0-9]+\/comments\/[0-9]+\/replies$/u,
    /^pulls\/[0-9]+\/reviews\/[0-9]+\/events$/u,
    /^issues$/u,
    /^issues\/[0-9]+\/(?:comments|labels|assignees)$/u,
    /^actions\/runs\/[0-9]+\/(?:rerun|rerun-failed-jobs|cancel)$/u,
    /^actions\/jobs\/[0-9]+\/rerun$/u,
    /^check-runs\/[0-9]+\/rerequest$/u,
    /^statuses\/[A-Za-z0-9_-]+$/u,
  ],
  PATCH: [/^(?:pulls|issues)\/[0-9]+$/u, /^(?:pulls|issues)\/comments\/[0-9]+$/u],
  PUT: [
    /^pulls\/[0-9]+\/merge$/u,
    /^pulls\/[0-9]+\/reviews\/[0-9]+(?:\/dismissals)?$/u,
    /^issues\/[0-9]+\/(?:labels|lock)$/u,
  ],
  DELETE: [
    /^(?:pulls|issues)\/comments\/[0-9]+$/u,
    /^pulls\/[0-9]+\/reviews\/[0-9]+$/u,
    /^pulls\/[0-9]+\/requested_reviewers$/u,
    /^issues\/[0-9]+\/(?:labels|assignees|lock)$/u,
    /^issues\/[0-9]+\/labels\/[^/?%]+$/u,
  ],
};

export const projectRestWrite = (method: string, endpoint: string): boolean =>
  Object.hasOwn(WRITES, method) && WRITES[method]?.some(pattern => pattern.test(endpoint)) === true;
