/**
 * The phrase pairs of review 3397 round 3 (both verdicts) and this round's own fresh pairs, as `[reply line, heard turn, …]`.
 * Shared by the matcher's tests (`tests/unit/contract/echo.test.ts`) and the machine's send path
 * (`tests/unit/daemon/stream-session.test.ts`). Every line is invented.
 */
/** Sent whole: the person changed the reply. */
export const R3_PERSON: readonly (readonly [string, string])[] = [
  // A: a locked reply word passed over (a negation, a number) means the person changed it.
  [
    'Do not send the final invoice before the manager approves it.',
    'Do send the final invoice before the manager approves it.',
  ],
  ['Please never restart the server without telling the team.', 'Please restart the server without telling the team.'],
  ['The set point was 2.5 degrees yesterday morning.', 'The set point was 2 degrees yesterday morning.'],
  ['The value is forty. Two teams checked independently.', 'The value is 42.'],
  // B: a name is locked, at a sentence's start too, and the reply's names are read from its own text.
  ['Marco will supervise the review on Thursday.', 'Marcos will supervise the review on Thursday.'],
  ['Lily will pick up the forms at the front desk.', 'Lila will pick up the forms at the front desk.'],
  ['Ask Ana and Mia to sign the form.', 'Ask Ana, Anna and Mia to sign the form.'],
  ['We deploy to the Austria region tonight.', 'Australia region tonight'],
  ['Australia region is the target.', 'Austria region is the target.'],
  // B: a changed word that keeps its first letter is a different word wherever it sits, before a trailing "in" too.
  ['What room did you leave the charger in?', 'What room did you leave the chart in?'],
  ['Do you know which drawer the stapler is in?', 'Do you know which drawer the scanner is in?'],
  [
    'We can ship the batch to the western depot next Monday.',
    'We can skip the batch to the western depot next Monday.',
  ],
  ['Next I will rename the users table.', 'remove the users table'],
  ['Next I will rename the users table.', 'Remove the users table.'],
  ['I will deploy the cluster to the new region.', 'destroy the cluster'],
  ['I will reset the commit and try again.', 'revert the commit and try again'],
  ['Should I ship the release today?', 'skip the release today'],
  ['Pick the first option from the list.', 'pick the fifth option from the list'],
  ['Set the limit to the maximum value.', 'set the limit to the minimum value'],
  ['I will move the june release to next week.', 'move the july release to next week'],
  ['I can rerun the job now.', 'return the job now'],
  ['I will pull the branch and rebase it on main.', 'push the branch and rebase it on main'],
];
/** Kept alone (the third item): a cut or a sentence said apart from the echo. */
export const R3_CUT: readonly (readonly [string, string, string])[] = [
  // C: a stop phrase is one locked unit, matched only as itself; said apart it is the person's.
  ['The operator held on until the second bell rang.', 'The operator. Hold on. Until the second bell rang.', 'Hold on'],
  ['The crew shot up towards the ridge before dawn.', 'The crew. Shut up. Towards the ridge before dawn.', 'Shut up'],
  [
    'Sea otters are one of the smallest marine mammals.',
    'one of the smallest marine mammals. Tell me about whales instead.',
    'Tell me about whales instead.',
  ],
];
/** Dropped as echo. */
export const R3_ECHO: readonly (readonly [string, string])[] = [
  // A number is one value whichever way it is written.
  [
    'The opening shipment weighs one hundred twenty five pounds before wrapping.',
    'The opening shipment weighs 125 pounds before wrapping.',
  ],
  ['The bus holds sixty four people on a full trip.', 'The bus holds 64 people on a full trip.'],
  // D: misheard echo, the spelling normalised and sound-alikes strongly alike.
  ['Please cover the whole opening until the work is done.', 'Please cover the hole opening until the work is done.'],
  [
    'The favorite café serves fresh croissants every Saturday.',
    'the favorite cafe serves fresh croissants every saturday',
  ],
  ['The soup stays warm for an hour after serving.', 'The soup stays worm for an hour after serving.'],
  ['We walked along the old harbor at sunset.', 'We walked along the old harbour at sunset.'],
  ['The children watched the sea from the cliff.', 'The children watched the see from the cliff.'],
  ['They painted the lighthouse white last spring.', 'They painted the light house white last spring.'],
  ['Write it in the notebook on the desk.', 'Write it in the note book on the desk.'],
  ['The night was very cold and quiet.', 'The night was very very cold and quiet.'],
  ['They live all along the Pacific coast of North America.', 'pacific cost of north america'],
  ['They depend on dense fur to keep warm.', 'dense for to keep worm'],
  ['Bake the bread for forty five minutes.', 'the bred for 45 minutes'],
  ['Check whether the weather today is warm.', 'whether today is worm'],
  ['It was a long dark winter up north.', 'long dark winner'],
  ['The penguins huddle together for warmth.', 'pen guins huddle'],
];

// Fresh pairs of this round (none from a review): corrections that must be sent, cuts kept alone, echo that must drop.
export const FRESH_PERSON: readonly (readonly [string, string])[] = [
  ['Turn the volume down a little.', 'Turn the volume up a little.'],
  ['Book the flight for 7 pm.', 'Book the flight for 8 pm.'],
  ['The meeting is at ten thirty.', 'The meeting is at 11:30.'],
  ['Keep the staging cluster running tonight.', 'Stop the staging cluster tonight.'],
  ['Please email Priya the summary.', 'Please email Priyanka the summary.'],
  ['Add three replicas to the pool.', 'Add thirty replicas to the pool.'],
  ['Copy the files to the backup drive.', 'Copy the files to the boot drive.'],
  ['We should publish the draft today.', 'We should not publish the draft today.'],
  ['Lock the main branch for now.', 'Unlock the main branch for now.'],
  ['Set the alarm for six fifteen.', 'Set the alarm for six fifty.'],
  ['Send it to Kim and Lee.', 'Send it to Tim and Lee.'],
  ['Increase the timeout to two minutes.', 'Increase the timeout to 2.5 minutes.'],
  ['Restart the worker on node four.', 'Restart the worker on node fourteen.'],
  ['Rotate the keys before Friday.', 'Rotate the keys before Thursday.'],
  ['I will archive the reports tonight.', 'I will approve the reports tonight.'],
  ['Merge the pull request after the checks pass.', 'Move the pull request after the checks pass.'],
  ['Scale the workers up to ten.', 'Scale the workers down to ten.'],
  ['I will never share the token.', 'I will share the token.'],
  ['The total is one hundred and five dollars.', 'The total is 150 dollars.'],
];
export const FRESH_CUT: readonly (readonly [string, string, string])[] = [
  ['I can wait for the build to finish.', 'I can. Wait. For the build to finish.', 'Wait'],
  ['The team hung on for the final result.', 'The team. Hang on. For the final result.', 'Hang on'],
  ['Let the kettle cool for a while.', 'Let the kettle. Shut up. Cool for a while.', 'Shut up'],
];
export const FRESH_ECHO: readonly (readonly [string, string])[] = [
  ['The bakery opens at seven thirty every morning.', 'the bakery opens at 7 30 every morning'],
  ['The museum café closes early on Sundays.', 'the museum cafe closes early on sundays'],
  [
    'Strong thunderstorms will roll through the valley tonight.',
    'Strong thunder storms will roll through the valley tonight.',
  ],
  ['Visitors can borrow umbrellas at the entrance.', 'Visitors can borrow umbrella at the entrance.'],
  ['The colour of the sky changed quickly.', 'The color of the sky changed quickly.'],
  ['The trail climbs about three hundred meters.', 'the trail climbs about 300 meters'],
  ['The old mill grinds wheat by hand.', 'The old mill grinds wheat by hand. The old mill.'],
  ['Bring a warm jacket for the evening walk.', 'Bring a worm jacket for the evening walk.'],
  ['The river runs twenty five miles to the coast.', 'the river runs 25 miles to the coast'],
  ['Owls hunt mostly at night in the forest.', 'owls hunt mostly at night in the forest'],
  ['Do not send the invoice yet.', 'Do not send the invoice yet.'],
];
