// Cheap 15-minute check: should the full pipeline run now?
// Writes build=true|false and sha=<showdown master> to $GITHUB_OUTPUT (or prints them).
// Runs the build when:
//  - nothing is published yet,
//  - a scheduled regulation's startsAt has passed (flip `current`),
//  - Showdown master moved and the change touches formats, data or the sim.
import fs from 'node:fs';
import type { Manifest } from './schema/index.ts';
import { masterSha } from './showdown/build.ts';
import { fetchJson, log } from './util.ts';

const PAGES = process.env.PAGES_URL ?? 'https://morayhan911-dev.github.io/vgc-lab-data';
const RELEVANT = /^(config\/formats\.ts|sim\/|data\/(?!random-battles\/|mods\/(?!champions)))/;

async function decide(): Promise<[boolean, string, string]> {
  const sha = masterSha();
  const m = await fetchJson<Manifest>(`${PAGES}/manifest.json?t=${Date.now()}`).catch(() => null);
  if (!m) return [true, sha, 'no published manifest'];
  const due = m.regulations.find(r => r.status === 'scheduled' && r.startsAt && Date.parse(r.startsAt) <= Date.now());
  if (due) return [true, sha, `scheduled ${due.id} start time passed`];
  if (m.showdown.commit === sha) return [false, sha, 'showdown unchanged'];

  const headers: Record<string, string> = { accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/smogon/pokemon-showdown/compare/${m.showdown.commit}...${sha}`, { headers });
  if (!res.ok) return [true, sha, `compare API ${res.status}, building to be safe`];
  const cmp = await res.json() as { files?: { filename: string }[] };
  const files = cmp.files ?? [];
  if (files.length >= 300) return [true, sha, 'large diff, building'];
  const hit = files.find(f => RELEVANT.test(f.filename));
  return hit ? [true, sha, `showdown changed ${hit.filename}`] : [false, sha, `showdown moved, no relevant files (${files.length} changed)`];
}

const [build, sha, why] = await decide();
log(`build=${build} sha=${sha.slice(0, 7)}: ${why}`);
const out = `build=${build}\nsha=${sha}\n`;
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, out); else process.stdout.write(out);
