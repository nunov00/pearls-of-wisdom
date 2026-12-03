export const lastWeeklyCycle = '2026-12-01';

export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// A verified final weekly outcome precedes the two-provider handover.
export function rollingStart(entries) {
  const markers = entries.filter(e => e.type === 'rolling-activation');
  if (!markers.length) return null;
  const marker = markers[0];
  const outcomes = entries.filter(e => e.type === 'outcome' && e.key === lastWeeklyCycle + '/outcome');
  if (markers.length !== 1 || outcomes.length !== 1 || !['published','deferred','blocked'].includes(outcomes[0].outcome) ||
      outcomes[0].commentId >= marker.commentId || !validDay(marker.firstDay) || marker.firstDay <= '2026-12-07') {
    throw new Error('Invalid rolling handover');
  }
  return marker.firstDay;
}

export function rollingSelection(cycle) {
  if (typeof cycle !== 'string' || !cycle.startsWith('rolling-') || !validDay(cycle.slice(8))) {
    throw new Error('Invalid rolling selection date');
  }
  return cycle.slice(8);
}

// Select the next action from reconciled GitHub evidence for one active article.
// 'pending' means the existing immutable request is still with the reviewer.
export function dailyAction(state, today) {
  if (!validDay(today)) throw new Error('Invalid dispatch date');
  if (!state) return 'select';
  const start = rollingSelection(state.cycle);
  if (start > today) throw new Error('Selection is in the future');
  if (state.stage === 'deployment') return 'verify-live';
  if (state.stage === 'approved') return 'release';
  if (state.stage === 'technical') return 'prepare-or-reconcile-technical-review';
  if (!['topic', 'draft', 'revise', 'pending'].includes(state.stage)) throw new Error('Unknown article state');
  const age = (Date.parse(today) - Date.parse(start)) / 86400000 + 1;
  if (age >= 10 && !state.finishDecision) return 'decide-finish-or-park';
  return state.stage;
}
