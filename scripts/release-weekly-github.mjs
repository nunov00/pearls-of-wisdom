import { rollingStart, rollingSelection, rollingStatus } from './rolling-cycle.mjs';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { digest, validateRelease } from './release-policy.mjs';
import { readWeeklyLedger } from './release-weekly-ledger.mjs';
import { validateWeeklyRelease } from './release-weekly-policy.mjs';

const ledgerIssue = 58;
const checkName = 'Weekly release evidence';
const recordPaths = ['editorial/publications.json', 'editorial/reviews.json'];
const sha = /^[a-f0-9]{40}$/;

export async function checkWeeklyPullRequest({ github, context, core, trustedBase, instant = new Date() }) {
  const { owner, repo } = context.repo;
  const repoArgs = { owner, repo };
  if (context.eventName === 'issue_comment' && context.payload.issue.number === ledgerIssue &&
      !context.payload.issue.pull_request) {
    const open = await github.paginate(github.rest.pulls.list, { ...repoArgs, state: 'open', base: 'main' });
    // Re-evaluate ordinary branches too, so deletion of their last request
    // cannot hide a previously bound release PR from the invalidation run.
    for (const pr of open) await checkPullRequest(github, core, repoArgs, trustedBase, pr.number, instant, context.eventName);
    return;
  }
  const number = context.payload.pull_request?.number ?? context.payload.issue?.number ?? Number(context.payload.inputs?.pull_request);
  await checkPullRequest(github, core, repoArgs, trustedBase, number, instant, context.eventName);
}

async function checkPullRequest(github, core, repoArgs, trustedBase, number, instant, contextEvent) {
  const { owner, repo } = repoArgs;
  const { data: pr } = await github.rest.pulls.get({ ...repoArgs, pull_number: number });
  if (pr.state !== 'open' || pr.base.ref !== 'main' || pr.head.repo?.full_name !== owner + '/' + repo) return;

  const head = pr.head.sha;
  const externalId = 'pearls-weekly:' + number + ':' + head;
  async function publish(conclusion, summary) {
    const checks = await github.paginate(github.rest.checks.listForRef, {
      ...repoArgs, ref: head, check_name: checkName, filter: 'all',
    });
    const existing = checks.find((check) => check.app?.slug === 'github-actions' && check.external_id === externalId);
    const result = { ...repoArgs, status: 'completed', conclusion, output: { title: checkName, summary } };
    if (existing) await github.rest.checks.update({ ...result, check_run_id: existing.id });
    else await github.rest.checks.create({ ...result, name: checkName, head_sha: head, external_id: externalId });
  }

  async function readFile(path, ref) {
    const { data } = await github.rest.repos.getContent({ ...repoArgs, path, ref });
    if (data.type !== 'file') throw new Error('Expected a Git file at ' + path);
    if (data.encoding === 'base64' && data.content) return Buffer.from(data.content, 'base64');
    const blob = await github.rest.git.getBlob({ ...repoArgs, file_sha: data.sha });
    if (blob.data.encoding !== 'base64') throw new Error('Cannot read exact Git bytes');
    return Buffer.from(blob.data.content, 'base64');
  }
  const readJson = async (path, ref) => JSON.parse((await readFile(path, ref)).toString('utf8'));
  const readRecords = async (ref) => {
    const [publications, reviews] = await Promise.all(recordPaths.map((path) => readJson(path, ref)));
    return { publications, reviews };
  };

  async function changedPaths(base) {
    const { data } = await github.rest.repos.compareCommitsWithBasehead({ ...repoArgs, basehead: base + '...' + head });
    if (data.status !== 'ahead' || !Array.isArray(data.files) || data.files.length >= 300 ||
        data.files.some((file) => file.previous_filename)) throw new Error('Cannot verify complete forward-only diff');
    return data.files.map(({ filename }) => filename);
  }

  async function readCatalogue() {
    const directory = await github.rest.repos.getContent({ ...repoArgs, path: 'src/content/articles', ref: head });
    if (!Array.isArray(directory.data)) throw new Error('Article directory unavailable');
    const articles = [];
    const bytesById = Object.create(null);
    for (const { path } of directory.data.filter(({ name }) => name.endsWith('.yaml'))) {
      const source = await readFile(path, head);
      const article = parse(source.toString('utf8'));
      if (Object.hasOwn(bytesById, article.id)) throw new Error('Duplicate article identity');
      articles.push(article);
      bytesById[article.id] = source;
    }
    return { articles, bytesById, directory };
  }

  async function checkManualRelease() {
    const comments = await github.paginate(github.rest.issues.listComments, { ...repoArgs, issue_number: number });
    if (!comments.some((comment) => comment.user?.login === owner && comment.created_at &&
        comment.created_at === comment.updated_at &&
        comment.body?.split(/\r?\n/).includes('Manual release verified · commit ' + head))) {
      throw new Error('Manual release verification required on the current head');
    }

    const records = await readRecords(head);
    const { articles, bytesById } = await readCatalogue();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich',
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
    validateRelease({ ...records, articles, bytesById, today });
    const baseRecords = await readRecords(trustedBase);
    for (const publication of records.publications.filter(({ state }) => state === 'published')) {
      const review = records.reviews.find(({ id }) => id === publication.reviewId);
      const oldPublication = baseRecords.publications.find(({ articleId }) => articleId === publication.articleId);
      const oldReview = baseRecords.reviews.find(({ id }) => id === oldPublication?.reviewId);
      if (isDeepStrictEqual(publication, oldPublication) && isDeepStrictEqual(review, oldReview)) continue;
      const article = articles.find(({ id }) => id === publication.articleId);
      const imagePaths = [article.mainImage?.src, article.mainImage?.shareSrc];
      if (imagePaths.some((path) => !/^\/figures\/[a-z0-9-]+\.(webp|png|jpg)$/.test(path ?? ''))) {
        throw new Error('Invalid manual release image path');
      }
      for (const path of new Set(imagePaths)) {
        const gitPath = 'public' + path;
        if (review.illustrationSha256?.[gitPath] !== digest(await readFile(gitPath, head))) {
          throw new Error('Manual release image changed after review');
        }
      }
    }
  }

  let summary;
  try {
    const files = await github.paginate(github.rest.pulls.listFiles, { ...repoArgs, pull_number: number, per_page: 100 });
    if (!Array.isArray(files) || files.length >= 3000 || files.length !== pr.changed_files) {
      throw new Error('Cannot verify complete PR file list');
    }
    const rollingBranch = pr.head.ref.startsWith('rolling-article/');
    const weeklyBranch = rollingBranch || pr.head.ref.startsWith('weekly-article/');
    const recordChange = files.some(({ filename, previous_filename }) =>
      recordPaths.includes(filename) || recordPaths.includes(previous_filename));
    if (!weeklyBranch && !recordChange) {
      await publish('success', 'No weekly branch or release-record changes');
      return;
    }

    const comments = await github.paginate(github.rest.issues.listComments, { ...repoArgs, issue_number: ledgerIssue });
    const entries = readWeeklyLedger(comments, owner);
    const requests = entries.filter((entry) => entry.type === 'review-request' && entry.pr === number);
    if (!weeklyBranch && !requests.length) {
      if (!sha.test(trustedBase) || pr.base.sha !== trustedBase) throw new Error('Trusted base moved');
      await checkManualRelease();
      summary = 'Verified manual release records and current-head confirmation';
    } else {
      if (!sha.test(trustedBase) || pr.base.sha !== trustedBase) throw new Error('Trusted base moved');
      const request = requests.at(-1);
      const candidate = request?.candidate;
      if (!candidate || typeof candidate.head !== 'string' || !sha.test(candidate.head) ||
          !candidate.paths || Object.keys(candidate.paths).length !== 3 ||
          !/^src\/content\/articles\/[a-z0-9-]+\.yaml$/.test(candidate.paths.article) ||
          !/^public\/figures\/[a-z0-9-]+\.(png|jpg|webp)$/.test(candidate.paths.cover) ||
          !/^public\/figures\/[a-z0-9-]+\.(png|jpg)$/.test(candidate.paths.shareCover)) {
        throw new Error('Missing or invalid weekly review request');
      }
      if (rollingBranch || candidate.cycle?.startsWith('rolling-')) {
        const firstDay = rollingStart(entries);
        const selected = rollingSelection(candidate.cycle);
        const now = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(instant);
        const active = firstDay && rollingStatus(entries, firstDay, now).open;
        if (active?.length !== 1 || active[0].cycle !== candidate.cycle) {
          throw new Error('Candidate must be the only active rolling selection');
        }
        if (!firstDay || selected < firstDay || selected > now ||
            pr.head.ref !== 'rolling-article/' + selected + '/' + candidate.articleId) {
          throw new Error('Rolling release does not match its activation, branch or dispatch date');
        }
      }
      const receipts = entries.filter((entry) => entry.type === 'receipt' && entry.pr === number &&
        entry.requestId === request.commentId && entry.commentId > request.commentId);
      if (receipts.length !== 2 || receipts.some(({ runId }) => typeof runId !== 'string' || !runId.trim()) ||
          receipts[0].runId === receipts[1].runId) throw new Error('Two distinct recorded provider runs required');

      const approval = new RegExp('^APPROVED · reviewer: Claude \\(Anthropic\\) · author: Codex \\(OpenAI\\) · commit ' + head + '\\s*$', 'm');
      const prComments = await github.paginate(github.rest.issues.listComments, { ...repoArgs, issue_number: number });
      if (!prComments.some((comment) => comment.user?.login === owner && comment.created_at &&
          comment.created_at === comment.updated_at && approval.test(comment.body ?? ''))) {
        throw new Error('Claude exact-head technical approval required');
      }

      const allowed = new Set([...recordPaths, ...Object.values(candidate.paths)]);
      if ((await changedPaths(trustedBase)).some((path) => !allowed.has(path))) throw new Error('Unexpected weekly PR changes');
      const afterReview = await changedPaths(candidate.head);
      const bytes = Object.fromEntries(await Promise.all(Object.entries(candidate.paths).map(async ([asset, path]) =>
        [asset, await readFile(path, head)])));
      const records = await readRecords(head);
      const baseRecords = await readRecords(trustedBase);
      const { articles, bytesById, directory } = await readCatalogue();
      const articlePath = directory.data.find(({ path }) =>
        path === candidate.paths.article && bytesById[candidate.articleId]?.equals(bytes.article))?.path;
      // This validates the intended date before release. Monday must verify the
      // actual Zurich date, cycle uniqueness and a fresh successful run.
      const date = rollingBranch ? records.publications.at(-1)?.publishedAt : candidate.publishedAt;
      if (rollingBranch && contextEvent === 'workflow_dispatch' &&
          date !== new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(instant)) {
        throw new Error('Rolling release must be dispatched on its publication date');
      }
      const releaseSlot = { stage: 'release', cycle: candidate.cycle, date };
      validateWeeklyRelease({ candidate: { ...candidate, publishedAt: date }, releaseSlot, bytes, receipts }, {
        ...records, articles, bytesById,
      }, articlePath, baseRecords, afterReview);
      summary = 'Verified exact-head editorial evidence and final release records';
    }
    await publish('success', summary);
  } catch (error) {
    await publish('failure', 'Weekly release verification failed. See the workflow run.');
    core.setFailed(error.message);
  }
}
