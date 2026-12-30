import fs from 'node:fs';
import path from 'node:path';
import { appendGithubOutput, cleanRepoSlug, mapWithConcurrency, resolveLatestRelease, writeFileAtomic } from './github-utils.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');

const matrixPath = path.resolve('pipeline/build-matrix.json');
const statePath = path.resolve('pipeline/state.json');

const matrix = JSON.parse(fs.readFileSync(matrixPath, 'utf8'));
const prevState = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
  : { repos: {}, lastCheckedAt: null };

// Collect all unique tracked repos (official CLIs, patch bundles, companions, community bundles in matrix)
const repoMap = new Map();
for (const tr of matrix.trackedRepos || []) {
  const slug = cleanRepoSlug(tr.repo);
  if (slug) repoMap.set(slug, { id: tr.id, label: tr.label, repo: slug, kind: tr.kind });
}
for (const app of matrix.apps || []) {
  if (app.stockSource?.type === 'github-release' && app.stockSource.repo) {
    const slug = cleanRepoSlug(app.stockSource.repo);
    if (!repoMap.has(slug)) {
      repoMap.set(slug, { id: app.id, label: app.name, repo: slug, kind: 'companion' });
    }
  }
  for (const variant of app.variants || []) {
    if (!variant.enabled) continue;
    for (const stage of variant.stages || []) {
      for (const b of stage.bundles || []) {
        const slug = cleanRepoSlug(b);
        if (/^[^/]+\/[^/]+$/.test(slug) && !repoMap.has(slug)) {
          repoMap.set(slug, { id: slug, label: slug, repo: slug, kind: 'bundle' });
        }
      }
    }
  }
}

const nextRepos = { ...(prevState.repos || {}) };
const changed = [];

const repoItems = Array.from(repoMap.values());
console.log(`Checking ${repoItems.length} patcher & companion repositories in parallel (6 workers)...`);
const checkedResults = await mapWithConcurrency(repoItems, 6, async (item) => {
  const rel = await resolveLatestRelease(item.repo);
  return { item, rel };
});
for (const { item, rel } of checkedResults) {
  if (!rel) {
    console.log(`  [skip] ${item.label} (${item.repo}) — unreachable or no release`);
    continue;
  }
  const prevTag = prevState.repos?.[item.repo]?.tag || null;
  const isChanged = prevTag !== rel.tag;
  nextRepos[item.repo] = {
    label: item.label,
    kind: item.kind,
    tag: rel.tag,
    releaseUrl: rel.releaseUrl,
    publishedAt: rel.publishedAt,
    updatedAt: isChanged ? new Date().toISOString() : prevState.repos?.[item.repo]?.updatedAt || new Date().toISOString(),
  };

  if (isChanged) {
    changed.push({ repo: item.repo, label: item.label, from: prevTag, to: rel.tag });
    console.log(`  [UPDATE] ${item.label}: ${prevTag || 'none'} -> ${rel.tag}`);
  } else {
    console.log(`  [ok]     ${item.label}: ${rel.tag}`);
  }
}

const hasUpdates = changed.length > 0;
const summary = hasUpdates
  ? changed.map((c) => `${c.label} ${c.from || 'new'} → ${c.to}`).join('; ')
  : 'All tracked patchers and companions are up to date.';

if (!dryRun) {
  const nextState = {
    lastCheckedAt: new Date().toISOString(),
    repos: nextRepos,
    lastChanges: changed,
  };
  writeFileAtomic(statePath, JSON.stringify(nextState, null, 2) + '\n');
}

appendGithubOutput('has_updates', hasUpdates ? 'true' : 'false');
appendGithubOutput('changed_patchers', JSON.stringify(changed.map((c) => c.repo)));
appendGithubOutput('summary', summary);

console.log(`\nSummary: ${summary}`);
console.log(`Dry run: ${dryRun ? 'yes (state.json unchanged)' : 'no (state.json updated)'}`);
