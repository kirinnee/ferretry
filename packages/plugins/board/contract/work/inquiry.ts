/**
 * ONE TEMPLATE PER INQUIRY KIND, with the steps spelled out (`work-model.md` "Discovery").
 *
 * WHY so literal: a discovery is often run by a weaker model, and "investigate it" is where those models wander. Each
 * template names its steps in order, says what each step must produce, and says when to stop. The variant a kind folds
 * in (verification, measurement, research) is a short section INSIDE its parent, never a seventh template.
 */
import { INQUIRY_VARIANTS, type InquiryKind } from './discovery.ts';

interface InquiryStep {
  readonly name: string;
  readonly do: string;
}

interface InquiryDef {
  readonly title: string;
  readonly purpose: string;
  readonly steps: readonly InquiryStep[];
  /** How the folded variant changes the steps. Present exactly when the kind has a variant. */
  readonly variant: string | null;
}

const DEFS: Readonly<Record<InquiryKind, InquiryDef>> = {
  investigation: {
    title: 'Investigation',
    purpose: 'Find out why something is wrong. For a bug this IS the discovery phase.',
    steps: [
      {
        name: 'Reproduce',
        do: 'Make it fail on demand. Write the exact commands or input, and the wrong output you saw.',
      },
      { name: 'Isolate', do: 'Shrink it: remove inputs and code until the smallest case still fails.' },
      { name: 'Root cause', do: 'Name the line, rule or assumption that is wrong, and why it gives that output.' },
      {
        name: 'Confirm',
        do: 'Change only that one thing and show the failure goes away (or the cause was wrong; go back to Isolate).',
      },
      { name: 'Bound', do: 'Say how far it reaches: what else uses the same cause, and what is not affected.' },
    ],
    variant:
      'verification: when the question is "is this claim true?", Reproduce means run the claim as stated, skip Isolate, and end at Confirm with true, false, or cannot tell.',
  },
  survey: {
    title: 'Survey',
    purpose: 'Find out what exists: code, usage, data, numbers.',
    steps: [
      { name: 'Scope', do: 'List exactly where you will look (paths, tables, dashboards) and where you will not.' },
      {
        name: 'Collect',
        do: 'Read or query each place. Record what you found with its path or query so it can be checked.',
      },
      { name: 'Count', do: 'Give numbers, with how you got each one.' },
      { name: 'Summarize', do: 'State what exists in five lines or fewer, then what you could not see.' },
    ],
    variant:
      'measurement: for a number, add Method (the exact command), Runs (how many times), and Noise (the spread between runs) under Count, and report the number WITH its noise.',
  },
  scoping: {
    title: 'Scoping',
    purpose: 'Decide what the work is, with the owner, when the goal is not yet clear.',
    steps: [
      { name: 'In', do: "List what is in, in the owner's words." },
      { name: 'Out', do: 'List what is out, so nobody assumes it.' },
      { name: 'Smallest useful slice', do: 'Name the smallest piece that would still be worth having.' },
      { name: 'Open choices', do: 'List each choice the owner has to make, with the options and a recommendation.' },
    ],
    variant: null,
  },
  evaluation: {
    title: 'Evaluation',
    purpose: 'Compare options against criteria and recommend one.',
    steps: [
      { name: 'Criteria', do: 'Name what matters, ranked, before you look at any option.' },
      { name: 'Options', do: 'List the real options (at least two, at most five), each in one line.' },
      { name: 'Compare', do: 'Score every option against every criterion, with the evidence for each score.' },
      { name: 'Recommendation', do: 'Pick one, say why, and say what would change your mind.' },
    ],
    variant:
      'research: when the evidence is outside the repo, add Sources under Compare: every claim cites a link or a document, and anything you could not source is marked as a guess.',
  },
  spike: {
    title: 'Spike',
    purpose: 'Write throwaway code to learn exactly one thing. The code is deleted after.',
    steps: [
      { name: 'Question', do: 'Write the one thing you want to learn, as something the code can answer yes or no to.' },
      { name: 'Build', do: 'Write the least code that answers it, in a scratch place that is never merged.' },
      { name: 'Observe', do: 'Run it and record the output exactly.' },
      { name: 'Delete', do: 'Remove the code. Keep only the answer and what you saw.' },
    ],
    variant: null,
  },
  'risk-review': {
    title: 'Risk review',
    purpose: 'Find what can go wrong before the work starts.',
    steps: [
      { name: 'What can go wrong', do: 'List each failure, one line each, most harmful first.' },
      { name: 'Blast radius', do: 'For each, say who or what is hurt and how far it spreads.' },
      { name: 'Undo path', do: 'For each, say how to undo it, or write `no undo`.' },
      { name: 'Verdict', do: 'Say whether to go, go with changes (list them), or stop.' },
    ],
    variant: null,
  },
};

/** The step names of an inquiry kind, in order. */
export const inquirySteps = (kind: InquiryKind): readonly string[] => DEFS[kind].steps.map(step => step.name);

/** The Markdown a ferret fills in for one inquiry: the steps in order, each with what it must produce. */
export const inquiryTemplate = (kind: InquiryKind): string => {
  const def = DEFS[kind];
  const steps = def.steps.map((step, index) => `## ${step.name}\n\n<!-- Step ${index + 1}. ${step.do} -->\n`);
  const variant = def.variant === null ? [] : [`<!-- Variant, ${def.variant} -->\n`];
  const head = `# ${def.title}\n\n${def.purpose}\nFinish every step in order. Stop when the last step is written; do not start the work itself.\n`;
  return [head, ...variant, ...steps].join('\n');
};

/** The name of the variant a kind folds in, or `null`. */
export const inquiryVariant = (kind: InquiryKind): string | null => INQUIRY_VARIANTS[kind];
