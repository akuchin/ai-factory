#!/usr/bin/env node
// Remove old versions of the images in GitHub Container Registry.
//   clean-images.mjs <image>=<number of the newest sha-* builds to keep> ...
// It only prints the plan. With DELETE=true, it also deletes.
import { appendFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const BUILD_TAG = /^sha-[0-9a-f]{40}$/;
const GRACE_MS = 24 * 60 * 60 * 1000;
// GitHub refuses more than about 80 changes in a minute.
const DELETE_PAUSE_MS = 1000;

export async function plan(versions, keepBuilds, childrenOf, now = Date.now()) {
  const builds = versions
    .filter((v) => v.tags.some((t) => BUILD_TAG.test(t)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const newest = new Set(builds.slice(0, keepBuilds).map((v) => v.digest));
  // A push writes the parts of an image before its tag, so a new version can look unused.
  const isRecent = (v) => now - Date.parse(v.createdAt) < GRACE_MS;
  const isRoot = (v) => newest.has(v.digest) || v.tags.some((t) => !BUILD_TAG.test(t)) || isRecent(v);

  // The parts of an image (platforms, attestations) are versions with no tag. Without them, a pull fails.
  const keep = new Set();
  const queue = versions.filter(isRoot).map((v) => v.digest);
  while (queue.length > 0) {
    const batch = queue.splice(0, 8).filter((d) => !keep.has(d));
    for (const digest of batch) keep.add(digest);
    queue.push(...(await Promise.all(batch.map(childrenOf))).flat());
  }
  const remove = versions.filter((v) => !keep.has(v.digest));
  // Tagged first: a stop in the middle must not leave a tag with no parts.
  return remove.sort((a, b) => b.tags.length - a.tags.length);
}

async function request(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${options.method ?? 'GET'} ${url}: ${res.status} ${await res.text()}`);
  return res;
}

async function main(args) {
  const token = process.env.GITHUB_TOKEN;
  const [owner, repo] = process.env.GITHUB_REPOSITORY.toLowerCase().split('/');
  const doDelete = process.env.DELETE === 'true';
  const rules = args.map((arg) => {
    const [, image, count] = /^([a-z0-9-]+)=([1-9]\d*)$/.exec(arg) ?? [];
    if (!image) throw new Error(`Wrong argument: ${arg}`);
    return { image, count: Number(count) };
  });
  if (rules.length === 0) throw new Error('No images.');

  const api = 'https://api.github.com';
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' };
  const { type } = await (await request(`${api}/users/${owner}`, { headers })).json();
  const scope = type === 'Organization' ? 'orgs' : 'users';
  const summary = [`## ${doDelete ? 'Deleted' : 'Dry run: nothing is deleted'}`, ''];

  for (const { image, count } of rules) {
    const base = `${api}/${scope}/${owner}/packages/container/${encodeURIComponent(`${repo}/${image}`)}/versions`;
    const versions = [];
    for (let page = 1; ; page++) {
      const rows = await (await request(`${base}?per_page=100&page=${page}`, { headers })).json();
      versions.push(
        ...rows.map((r) => ({ id: r.id, digest: r.name, tags: r.metadata.container.tags, createdAt: r.created_at })),
      );
      if (rows.length < 100) break;
    }

    const name = `${owner}/${repo}/${image}`;
    const basic = Buffer.from(`${owner}:${token}`).toString('base64');
    const auth = await request(`https://ghcr.io/token?service=ghcr.io&scope=repository:${name}:pull`, {
      headers: { authorization: `Basic ${basic}` },
    });
    const registry = {
      authorization: `Bearer ${(await auth.json()).token}`,
      accept: [
        'application/vnd.oci.image.index.v1+json',
        'application/vnd.docker.distribution.manifest.list.v2+json',
        'application/vnd.oci.image.manifest.v1+json',
        'application/vnd.docker.distribution.manifest.v2+json',
      ].join(', '),
    };
    // An error stops the script before a deletion: a missing manifest must not look like an image with no parts.
    const childrenOf = async (digest) => {
      const res = await request(`https://ghcr.io/v2/${name}/manifests/${digest}`, { headers: registry });
      return ((await res.json()).manifests ?? []).map((m) => m.digest);
    };

    const remove = await plan(versions, count, childrenOf);
    const head = `${image}: ${versions.length} versions, ${remove.length} to delete, ${versions.length - remove.length} to keep`;
    console.log(head);
    summary.push(`- ${head}`);
    for (const v of remove) {
      console.log(`  ${doDelete ? 'delete' : 'would delete'} ${v.createdAt} ${v.digest} ${v.tags.join(' ') || '(no tag)'}`);
      if (doDelete) {
        await request(`${base}/${v.id}`, { method: 'DELETE', headers });
        await setTimeout(DELETE_PAUSE_MS);
      }
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
