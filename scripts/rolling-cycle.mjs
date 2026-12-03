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

export function rollingStatus(entries, firstDay, today) {
  const cycles = new Map();
  let lastActivity = firstDay;
  for (const entry of entries) {
    if (!entry.key?.startsWith('rolling-')) continue;
    const [cycle, action, day] = entry.key.split('/');
    const selected = rollingSelection(cycle);
    if (selected < firstDay || selected > today) throw new Error('Invalid selection ' + cycle);
    if (entry.type === 'start' && action === 'codex') {
      if (!validDay(day) || day < selected || day > today) throw new Error('Invalid activity for ' + cycle);
      if (!cycles.has(cycle)) cycles.set(cycle, { cycle, selected, lastDay: day });
      const state = cycles.get(cycle);
      if (state.closed) throw new Error('Activity after closure for ' + cycle);
      if (day > state.lastDay) state.lastDay = day;
      if (day > lastActivity) lastActivity = day;
    }
    if (entry.type === 'outcome' || entry.type === 'finish-decision') {
      const state = cycles.get(cycle);
      if (!state || state.closed) throw new Error('Unmatched or duplicate decision for ' + cycle);
      if (entry.type === 'outcome') {
        if (entry.key !== cycle + '/outcome' || !['deferred', 'published'].includes(entry.outcome)) {
          throw new Error('Invalid terminal outcome for ' + cycle);
        }
        state.closed = true;
      } else {
        if (entry.key !== cycle + '/finish' || !validDay(entry.date) || entry.date < selected ||
            entry.date > today || !entry.nextStep?.trim()) throw new Error('Invalid finish decision for ' + cycle);
        state.finishDate = entry.date;
      }
    }
  }
  return { open: [...cycles.values()].filter(state => !state.closed), lastActivity };
}

export function rollingIncident({ open, lastActivity }, today) {
  if (open.length > 1) return 'Overlapping selections ' + open.map(s => s.cycle).join(', ');
  const age = day => (Date.parse(today) - Date.parse(day)) / 86400000;
  if (age(lastActivity) > 2) return 'No Codex activity since ' + lastActivity;
  const current = open[0];
  if (current && age(current.selected) >= 14 && (!current.finishDate || age(current.finishDate) > 2)) {
    return 'Missing current finish decision for ' + current.cycle;
  }
  return null;
}
