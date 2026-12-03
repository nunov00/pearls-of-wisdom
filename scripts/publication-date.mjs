import { rollingSelection, validDay } from './rolling-cycle.mjs';

// A rolling publication is dated in its final release record. Its reviewed YAML
// retains null, so a delayed deployment need not change the editorial bytes.
export function publicationDate(article, record) {
  if (record?.cycle === undefined) return article.publishedAt;
  if (article.publishedAt !== null || !validDay(record.publishedAt) ||
      record.publishedAt < rollingSelection(record.cycle)) throw new Error('Invalid rolling publication date');
  return record.publishedAt;
}
