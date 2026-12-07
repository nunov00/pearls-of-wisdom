import assert from 'node:assert/strict';
import test from 'node:test';
import { dailyAction, rollingStart } from '../scripts/rolling-cycle.mjs';

test('select, carry review, make a day-ten decision, or keep an unresolved deployment', () => {
  const state = { cycle: 'rolling-2026-12-09', stage: 'pending' };
  assert.equal(dailyAction(null, '2026-12-09'), 'select');
  assert.equal(dailyAction(state, '2026-12-12'), 'pending');
  assert.equal(dailyAction(state, '2026-12-18'), 'decide-finish-or-park');
  assert.equal(dailyAction({...state, stage: 'deployment'}, '2026-12-19'), 'verify-live');
});

test('handover requires one preceding terminal weekly outcome', () => {
  const marker = { type: 'rolling-activation', firstDay: '2026-12-08', commentId: 2 };
  const closed = { type: 'outcome', key: '2026-12-01/outcome', outcome: 'published', commentId: 1 };
  assert.equal(rollingStart([]), null);
  assert.throws(() => rollingStart([marker]));
  assert.equal(rollingStart([closed, marker]), marker.firstDay);
  assert.throws(() => rollingStart([closed, marker, marker]));
});

test('a release record dates a rolling article without changing reviewed bytes', async () => {
  const { publicationDate } = await import('../scripts/publication-date.mjs');
  const article = { publishedAt: null };
  const record = { cycle: 'rolling-2026-12-09', publishedAt: '2026-12-13' };
  assert.equal(publicationDate(article, record), '2026-12-13');
  assert.equal(article.publishedAt, null);
  assert.throws(() => publicationDate(article, { ...record, publishedAt: '2026-12-08' }));
  assert.equal(publicationDate({ publishedAt: '2026-11-06' }, {}), '2026-11-06');
});
