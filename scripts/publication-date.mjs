import { rollingSelection, validDay } from './rolling-cycle.mjs';

// A rolling publication is dated in its final release record. Its reviewed YAML
// retains null, so a delayed deployment need not change the editorial bytes.
export function publicationDate(article, record) {
  if (typeof record?.cycle !== 'string' || !record.cycle.startsWith('rolling-')) return article.publishedAt;
  if (article.publishedAt !== null || !validDay(record.publishedAt) ||
      record.publishedAt < rollingSelection(record.cycle)) throw new Error('Invalid rolling publication date');
  if (article.revisedAt && article.revisedAt < record.publishedAt) throw new Error('Revision precedes publication');
  return record.publishedAt;
}
