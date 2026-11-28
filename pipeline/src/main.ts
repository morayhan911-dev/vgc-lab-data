// Pipeline entry point: builds the whole site/ folder that GitHub Pages serves.
//   node pipeline/src/main.ts [--site site] [--work .work] [--sha <showdown commit>]
// site/ starts as a checkout of the gh-pages branch, so caches and older hashed files carry over.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { limitlessFormats, refreshEvents, tournamentBuilds, tournaments, winRates, type CachedEvent } from './limitless/limitless.ts';
import { notices, resolveRegs, type RegConfig } from './regulations/resolve.ts';
import type { FileKind, Manifest, Regulation, SourceStamp, UsageFile } from './schema/index.ts';
import { carryOver, latestUsage, listMonths, metasets } from './smogon/chaos.ts';
import { buildShowdown, loadShowdown, masterSha } from './showdown/build.ts';
import { bundleShowdown } from './showdown/bundle.ts';
import { exportReg, listRegs } from './showdown/export.ts';
import { log, now, readJson, sha256, writeHashed, writeJson } from './util.ts';
import { SCHEMA_FILE, validateSite } from './validate.ts';

const { values: args } = parseArgs({ options: { site: { type: 'string', default: 'site' }, work: { type: 'string', default: '.work' }, sha: { type: 'string' } } });
const SITE = path.resolve(args.site!);
const WORK = path.resolve(args.work!);
const ROOT = new URL('../../', import.meta.url).pathname;
const at = new Date();
const stamp = now();

const prev = readJson<Manifest | null>(path.join(SITE, 'manifest.json'), null);
const prevFiles = (id: string) => prev?.regulations.find(r => r.id === id)?.files ?? {};
const config = readJson<{ calc: string; regulations: RegConfig[] }>(path.join(ROOT, 'regulations.json'), { calc: '', regulations: [] });
const sources: SourceStamp[] = [];

// 1. Showdown: pinned commit -> build -> regulations -> dex + learnsets + browser sim bundle.
const sha = args.sha || process.env.SHOWDOWN_SHA || masterSha();
if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a full commit sha: ${sha}`);
const ps = loadShowdown(buildShowdown(sha, path.join(WORK, 'showdown')));
const sdRegs = listRegs(ps);
let lformats: string[] = [];
try { lformats = await limitlessFormats(); } catch (e) { log('limitless /games failed:', (e as Error).message); }
const regs: Regulation[] = resolveRegs(sdRegs, config.regulations, at, lformats);
log('regulations:', regs.map(r => `${r.id}=${r.status}${r.pending ? '(pending)' : ''}`).join(' '));

const bundle = `sim/${sha}/showdown.js`;
if (!fs.existsSync(path.join(SITE, bundle))) {
  log('bundling sim');
  await bundleShowdown(path.join(WORK, 'showdown'), path.join(SITE, bundle));
}
sources.push({ id: 'showdown', fetchedAt: stamp, ok: true, detail: `master ${sha.slice(0, 7)}` });

const legalSpecies = new Map<string, Set<string>>();
for (const reg of regs) {
  const sd = sdRegs.find(r => r.id === reg.id);
  if (!sd) continue;
  const { dex, learnsets } = exportReg(ps, sd, sha);
  legalSpecies.set(reg.id, new Set(dex.species.filter(s => s.legal).map(s => s.id)));
  reg.files.dex = writeHashed(SITE, `reg/${reg.id}`, 'dex.json', dex);
  reg.files.learnsets = writeHashed(SITE, `reg/${reg.id}`, 'learnsets.json', learnsets);
}

// 2. Smogon chaos per regulation; a regulation without stats yet borrows the previous one's.
let smogonOk = true, smogonDetail = '';
try {
  const months = await listMonths();
  let last: UsageFile | null = null;
  for (const reg of regs) {
    if (!reg.formatId) continue;
    let usage = await latestUsage(path.join(SITE, 'cache/smogon'), reg.id, reg.formatId, months);
    if (usage) smogonDetail = `latest ${usage.month}`;
    else if (last) usage = carryOver(last, reg.id, legalSpecies.get(reg.id)!);
    if (!usage) continue;
    if (usage.cutoffs[usage.defaultCutoff]?.provenance.source === 'smogon') last = usage;
    reg.files.usage = writeHashed(SITE, `reg/${reg.id}`, 'usage.json', usage);
    reg.files.metasets = writeHashed(SITE, `reg/${reg.id}`, 'metasets.json', metasets(usage));
  }
} catch (e) {
  smogonOk = false; smogonDetail = (e as Error).message;
  log('smogon failed, keeping previous usage files:', smogonDetail);
  for (const reg of regs) for (const k of ['usage', 'metasets'] as FileKind[]) if (!reg.files[k] && prevFiles(reg.id)[k]) reg.files[k] = prevFiles(reg.id)[k];
}
sources.push({ id: 'smogon', fetchedAt: stamp, ok: smogonOk, detail: smogonDetail || 'no stats yet' });

// 3. Limitless, current regulation first (it gets the request budget first).
let limitlessOk = true;
const order = [...regs].sort((a, b) => (a.status === 'current' ? -1 : b.status === 'current' ? 1 : b.id.localeCompare(a.id)));
for (const reg of order) {
  if (!reg.limitlessFormat) continue;
  try {
    const { events, ok } = await refreshEvents(path.join(SITE, 'cache/limitless', reg.id), reg.limitlessFormat);
    limitlessOk &&= ok;
    if (!events.length) continue;
    const files = new Map(events.map((c: CachedEvent) => [c.event.id, writeHashed(SITE, `reg/${reg.id}/events/${c.event.id}`, 'event.json', c.event)]));
    reg.files.tournaments = writeHashed(SITE, `reg/${reg.id}`, 'tournaments.json', tournaments(reg.id, events, files));
    reg.files.winrates = writeHashed(SITE, `reg/${reg.id}`, 'winrates.json', winRates(reg.id, events));
    reg.files.tournamentBuilds = writeHashed(SITE, `reg/${reg.id}`, 'tournament-builds.json', tournamentBuilds(reg.id, events));
  } catch (e) {
    limitlessOk = false;
    log(`limitless ${reg.id} failed, keeping previous files:`, (e as Error).message);
    for (const k of ['tournaments', 'winrates', 'tournamentBuilds'] as FileKind[]) if (prevFiles(reg.id)[k]) reg.files[k] = prevFiles(reg.id)[k];
  }
}
sources.push({ id: 'limitless', fetchedAt: stamp, ok: limitlessOk, detail: limitlessOk ? 'ok' : 'partial: rate limit or error, older events kept' });

// 4. Manifest, validated, written last so the app never sees a half-written set.
const current = regs.find(r => r.status === 'current')!.id;
const manifest: Manifest = {
  schemaVersion: 1,
  generatedAt: stamp,
  current,
  regulations: regs,
  showdown: { commit: sha, bundle, sha256: sha256(fs.readFileSync(path.join(SITE, bundle))), builtAt: prev?.showdown.commit === sha ? prev.showdown.builtAt : stamp },
  calc: { package: '@smogon/calc', version: config.calc },
  sources,
  notices: notices(prev?.notices ?? [], prev?.current, regs, at),
};
validateSite(SITE, manifest, prev);
prune(manifest);
fs.mkdirSync(path.join(SITE, 'schema'), { recursive: true });
fs.copyFileSync(SCHEMA_FILE, path.join(SITE, 'schema/v1.json'));
fs.writeFileSync(path.join(SITE, '.nojekyll'), '');
writeJson(path.join(SITE, 'manifest.json'), manifest);
log(`published: current ${current}, ${regs.length} regulations, showdown ${sha.slice(0, 7)}`);

/** Deletes hashed files no manifest (this one or the previous) points to. Caches stay. */
function prune(next: Manifest) {
  const keep = new Set<string>();
  for (const m of [next, prev]) {
    if (!m) continue;
    keep.add(m.showdown.bundle);
    for (const r of m.regulations) {
      for (const rel of Object.values(r.files)) keep.add(rel!);
      const t = r.files.tournaments && readJson<{ events: { file?: string }[] }>(path.join(SITE, r.files.tournaments), { events: [] });
      for (const e of t ? t.events : []) if (e.file) keep.add(e.file);
    }
  }
  for (const top of ['reg', 'sim']) {
    const dir = path.join(SITE, top);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const rel = path.relative(SITE, path.join(f.parentPath, f.name));
      if (!keep.has(rel)) fs.rmSync(path.join(SITE, rel));
    }
  }
}
