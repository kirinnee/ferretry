/**
 * THE WHOLE QUESTION, in plain lines, for what Ferretry puts on the owner's agenda for a ferret that works by itself.
 *
 * A refused agenda add, topic, item or whole agenda carries more than a title and a reason: the choices, the form's fields, the steps and the
 * rounds ARE the question. Ferretry's item is plain words (one box to answer in), so each of them becomes a line ("Choices: A / B") and nothing
 * the ferret wrote is left out. Whether the lines fit is the caller's to say, loudly ({@link passWords}): this never cuts.
 */

type Bag = Readonly<Record<string, unknown>>;

const isBag = (value: unknown): value is Bag => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The labels of a list of options (`{label}` or bare words), in order. */
const labelsOf = (options: unknown): readonly string[] =>
  list(options).flatMap(option => {
    const label = typeof option === 'string' ? text(option) : isBag(option) ? text(option.label) : undefined;
    return label === undefined ? [] : [label];
  });

const choices = (options: unknown): readonly string[] => {
  const labels = labelsOf(options);
  return labels.length === 0 ? [] : [`Choices: ${labels.join(' / ')}`];
};

/** A form's fields: each one's words and, when it has them, its options. */
const fieldLines = (fields: unknown): readonly string[] =>
  list(fields).flatMap(field => {
    if (!isBag(field)) return [];
    const label = text(field.label) ?? text(field.name) ?? text(field.id);
    if (label === undefined) return [];
    const options = labelsOf(field.options);
    return [`Field: ${label}${options.length === 0 ? '' : ` (${options.join(' / ')})`}`];
  });

/** What one round of an agenda asks: its choices and the words around them. */
const roundLines = (round: unknown, index: number): readonly string[] => {
  if (!isBag(round)) return [];
  const action = isBag(round.action) ? round.action : undefined;
  const head = `Round ${String(index + 1)}`;
  return [
    ...[text(action?.why), text(round.after)].flatMap(part => (part === undefined ? [] : [`${head}: ${part}`])),
    ...choices(action?.options).map(line => `${head} ${line.charAt(0).toLowerCase()}${line.slice(1)}`),
    ...fieldLines(action?.fields).map(line => `${head} ${line.charAt(0).toLowerCase()}${line.slice(1)}`),
  ];
};

const joined = (lines: readonly (string | undefined)[]): string =>
  lines.filter((line): line is string => line !== undefined && line !== '').join('\n');

/** The words of a refused `agenda add`: the subject and reason, what to do about it, and every choice or field it offers. */
export const wordsOfAdd = (request: Bag): string => {
  const ask = isBag(request.ask) ? request.ask : undefined;
  return joined([
    text(request.subject),
    text(request.why),
    text(request.howToResolve),
    text(request.context),
    ...choices(ask?.options),
    ...fieldLines(request.fields),
  ]);
};

/** The words of a refused item (`POST /v1/agendas {item}`): what it is, what it needs, its steps. */
export const wordsOfItem = (item: Bag): string =>
  joined([
    text(item.title),
    text(item.about),
    text(item.where),
    text(item.need),
    ...list(item.steps).flatMap(step => {
      const words = isBag(step) ? text(step.text) : text(step);
      return words === undefined ? [] : [`Step: ${words}`];
    }),
    text(item.after),
  ]);

/** The words of a refused topic: its title and premise, and the tabs it would open. */
export const wordsOfTopic = (topic: Bag): string =>
  joined([
    text(topic.title),
    text(topic.premise),
    ...list(topic.tabs).flatMap(tab => (isBag(tab) ? [text(tab.title), text(tab.body)] : [])),
  ]);

/** The words of a refused whole agenda: its title, premise, where things stand, and every round with its choices. */
export const wordsOfAgenda = (agenda: Bag): string =>
  joined([
    text(agenda.title),
    text(agenda.premise),
    text(agenda.whereWeAre),
    ...list(agenda.rounds).flatMap(roundLines),
  ]);
