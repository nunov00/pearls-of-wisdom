import { rollingStart, lastWeeklyCycle, rollingIncident, rollingStatus } from './rolling-cycle.mjs';
import { readWeeklyLedger } from './release-weekly-ledger.mjs';
import { weeklyReservationKey } from './release-weekly-policy.mjs';

const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const closedOutcomes = ['published', 'deferred', 'blocked'];
const pauseLabel = 'publication-paused';

export async function checkWeeklyClosure({ github, repo, instant = new Date(), dryRun = false }) {
  const parts = Object.fromEntries(clock.formatToParts(instant).map(({ type, value }) => [type, value]));
  const date = new Date(parts.year + '-' + parts.month + '-' + parts.day + 'T00:00:00Z');
  const today = date.toISOString().slice(0, 10);
  if (parts.hour + ':' + parts.minute < '07:30') return 'outside watchdog window';
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...repo, issue_number: 58, per_page: 100,
  });
  const entries = readWeeklyLedger(comments, repo.owner);
  const activation = entries.filter(({ type }) => type === 'activation').at(-1);
  const firstDay = rollingStart(entries);
  let reason;
  let marker;
  if (firstDay && today >= firstDay) {
    try {
      reason = rollingIncident(rollingStatus(entries, firstDay, today), today);
    } catch (error) {
      reason = error.message;
    }
    if (!reason) return 'rolling ledger healthy';
    marker = '<!-- pearls-rolling-watchdog:' + reason + ' -->';
  } else {
    if (date.getUTCDay() !== 2) return 'outside watchdog window';
    if (!activation) return 'production inactive';
    weeklyReservationKey({ cycle: activation.firstCycle, stage: 'select', reviewSlot: 0 });
    date.setUTCDate(date.getUTCDate() - 7);
    const prior = date.toISOString().slice(0, 10);
    const cycle = prior > lastWeeklyCycle ? lastWeeklyCycle : prior;
    if (cycle < activation.firstCycle) return 'no prior production cycle';
    const key = weeklyReservationKey({ cycle, stage: 'outcome', reviewSlot: 0 });
    const outcomes = entries.filter(e => e.type === 'outcome' && e.key === key && e.commentId > activation.commentId);
    if (outcomes.length === 1 && closedOutcomes.includes(outcomes[0].outcome)) return 'cycle closed';
    reason = 'missing or ambiguous closure for ' + cycle;
    marker = '<!-- pearls-weekly-watchdog:' + cycle + ' -->';
  }
  const issues = await github.paginate(github.rest.issues.listForRepo, { ...repo, state: 'all', per_page: 100 });
  const incident = issues.find((issue) => !issue.pull_request && issue.body?.includes(marker));
  if (incident) return 'incident already recorded in #' + incident.number;
  if (dryRun) return 'would report ' + reason;

  try {
    await github.rest.issues.getLabel({ ...repo, name: pauseLabel });
  } catch (error) {
    if (error.status !== 404) throw error;
    await github.rest.issues.createLabel({ ...repo, name: pauseLabel, color: 'b60205',
      description: 'Pause automated publication' });
  }
  const { data } = await github.rest.issues.create({
    ...repo,
    title: 'Pearls production needs reconciliation',
    body: marker + '\n\nLedger #58: ' + reason + '. Reconcile the article and deployment before clearing the pause.',
    labels: [pauseLabel],
    assignees: [repo.owner],
  });
  if (!data.labels?.some(({ name }) => name === pauseLabel) ||
      !data.assignees?.some(({ login }) => login === repo.owner)) {
    throw new Error('Incident #' + data.number + ' needs its pause label or owner assignment verified');
  }
  return 'incident created in #' + data.number;
}
