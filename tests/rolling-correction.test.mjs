import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { articleSchema } from '../src/lib/schema.ts';
import { eligible } from '../src/lib/catalogue.ts';
import { digest, validateRelease } from '../scripts/release-policy.mjs';

test('a reviewed correction keeps the rolling publication date across schema, catalogue and release validation', () => {
  const article = parse(fs.readFileSync('src/content/articles/protect-your-email.yaml', 'utf8'));
  article.publishedAt = null;
  article.revisedAt = '2026-12-15';
  article.revisionHistory.push({ date: article.revisedAt, reason: 'Clarified recommendation' });
  const checked = articleSchema.parse(article);
  const bytes = Buffer.from(JSON.stringify(checked));
  const publication = {articleId: article.id, state:'published', cycle:'rolling-2026-12-09',
    publishedAt:'2026-12-12', reviewId:'revision'};
  const review = {id:'revision', articleId:article.id, decision:'ready', author:'Codex', reviewer:'Claude',
    reviewedCommit:'a'.repeat(40), articleSha256:digest(bytes), correctionRounds:1, findings:[]};
  const validate = () => validateRelease({articles:[checked], publications:[publication], reviews:[review],
    bytesById:{[article.id]:bytes}, today:'2026-12-16'});
  assert.equal(eligible(checked, [publication], '2026-12-16'), true);
  assert.equal(validate(), true);
  publication.publishedAt = '2026-12-16';
  assert.throws(validate, /Revision precedes publication/);
});
