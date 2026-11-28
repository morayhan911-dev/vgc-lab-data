// Smogon usage stats ("chaos" JSON), slimmed to what the app shows. A month's files never change
// after they publish, so each slimmed month is cached and the 16 MB raw files are fetched once.
import fs from 'node:fs';
import path from 'node:path';
import type { MetaSet, MetasetsFile, StatTuple, UsageBlock, UsageEntry, UsageFile } from '../schema/index.ts';
import { fetchRaw, log, now, readJson, round, toID, top, writeJson } from '../util.ts';

const BASE = 'https://www.smogon.com/stats';
export const CUTOFFS = ['0', '1500', '1630', '1760'];
export const DEFAULT_CUTOFF = '1630';
const SPREADS = 30;

/** Month folders on smogon.com/stats, newest first. */
export async function listMonths(): Promise<string[]> {
  const res = await fetchRaw(`${BASE}/`);
  if (!res.ok) throw new Error(`smogon index: ${res.status}`);
  return [...(await res.text()).matchAll(/href="(\d{4}-\d{2})\/"/g)].map(m => m[1]).sort().reverse();
}

interface Chaos {
  info: { 'number of battles': number; cutoff: number };
  data: Record<string, {
    'Raw count': number; usage: number; Abilities: Record<string, number>; Items: Record<string, number>;
    Spreads: Record<string, number>; Moves: Record<string, number>; Teammates: Record<string, number>;
    'Checks and Counters'?: Record<string, { n: number; p: number; d: number }>;
  }>;
}

function slim(chaos: Chaos, reg: string, month: string, cutoff: string, fetchedAt: string): UsageBlock {
  const ranked = Object.entries(chaos.data).sort((a, b) => b[1].usage - a[1].usage);
  const species: Record<string, UsageEntry> = {};
  ranked.forEach(([name, d], i) => {
    const sets = Object.values(d.Abilities).reduce((a, b) => a + b, 0);
    if (!sets) return;
    const spreadTotal = Object.values(d.Spreads).reduce((a, b) => a + b, 0);
    const counters = Object.entries(d['Checks and Counters'] ?? {})
      .map(([k, { p, d: sd }]) => [k, round(p - 4 * sd)] as [string, number]) // Smogon's own score: KO/switch rate minus 4 sd
      .sort((a, b) => b[1] - a[1]).slice(0, 12);
    species[toID(name)] = {
      name,
      usage: round(d.usage),
      rank: i + 1,
      abilities: top(d.Abilities, sets),
      items: top(d.Items, sets),
      moves: top(d.Moves, sets),
      spreads: Object.entries(d.Spreads).sort((a, b) => b[1] - a[1]).slice(0, SPREADS).map(([k, v]) => {
        const [nature, sp] = k.split(':');
        return { nature, sp: sp.split('/').map(Number) as StatTuple, pct: round(v / spreadTotal) };
      }),
      teammates: top(d.Teammates, sets).map(([k, v]) => [toID(k), v] as [string, number]),
      ...(counters.length ? { counters: counters.map(([k, v]) => [toID(k), v] as [string, number]) } : {}),
    };
  });
  const battles = chaos.info['number of battles'];
  return {
    battles,
    provenance: { reg, source: 'smogon', detail: `chaos ${month}, cutoff ${cutoff}, ${battles.toLocaleString('en-US')} battles`, sample: battles, fetchedAt },
    species,
  };
}

/** Slimmed usage for one format and month, from cache or Smogon. Null if Smogon has no file. */
async function monthUsage(cacheDir: string, reg: string, formatId: string, month: string, final: boolean): Promise<UsageFile | null> {
  const cacheFile = path.join(cacheDir, `${formatId}-${month}.json`);
  const cached = readJson<UsageFile | { none: true } | null>(cacheFile, null);
  if (cached) return 'none' in cached ? null : cached;
  const cutoffs: Record<string, UsageBlock> = {};
  for (const c of CUTOFFS) {
    const url = `${BASE}/${month}/chaos/${formatId}-${c}.json`;
    const res = await fetchRaw(url);
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`GET ${url}: ${res.status}`);
    log('smogon: fetched', url);
    cutoffs[c] = slim(await res.json() as Chaos, reg, month, c, now());
  }
  if (!Object.keys(cutoffs).length) {
    // An older month's folder is complete, so "no file" is final there. The newest may still be uploading.
    if (final) writeJson(cacheFile, { none: true });
    return null;
  }
  const file: UsageFile = {
    schemaVersion: 1, reg, month,
    defaultCutoff: cutoffs[DEFAULT_CUTOFF] ? DEFAULT_CUTOFF : Object.keys(cutoffs).at(-1)!,
    cutoffs,
  };
  writeJson(cacheFile, file);
  return file;
}

/**
 * Latest month's usage for a format, with trend vs the month before.
 * Looks back `lookback` months, so a past regulation still finds its last stats.
 */
export async function latestUsage(cacheDir: string, reg: string, formatId: string, months: string[], lookback = 8): Promise<UsageFile | null> {
  for (let i = 0; i < Math.min(lookback, months.length); i++) {
    const cur = await monthUsage(cacheDir, reg, formatId, months[i], i > 0);
    if (!cur) continue;
    const prev = months[i + 1] ? await monthUsage(cacheDir, reg, formatId, months[i + 1], true) : null;
    const out: UsageFile = structuredClone(cur);
    if (prev) {
      for (const [c, block] of Object.entries(out.cutoffs)) {
        const before = prev.cutoffs[c]?.species ?? {};
        for (const [id, e] of Object.entries(block.species)) e.trend = round(e.usage - (before[id]?.usage ?? 0));
      }
    }
    return out;
  }
  return null;
}

/**
 * Day-one gap: a new regulation has no Smogon stats until its first month ends.
 * Reuse the previous regulation's stats, keeping only species legal now, labelled as carried over.
 */
export function carryOver(prev: UsageFile, reg: string, legal: Set<string>): UsageFile {
  const out: UsageFile = structuredClone(prev);
  out.reg = reg;
  for (const block of Object.values(out.cutoffs)) {
    const kept = Object.entries(block.species).filter(([id]) => legal.has(id));
    block.species = Object.fromEntries(kept.map(([id, e], i) => [id, { ...e, rank: i + 1 }]));
    block.provenance = { ...block.provenance, reg, source: 'carryover', from: prev.reg, detail: `from ${prev.reg} (${prev.month}) · carried over` };
  }
  return out;
}

/** Most common set per species, assembled from separate usage tables (chaos has no whole sets). */
export function metasets(usage: UsageFile, n = 60): MetasetsFile {
  const block = usage.cutoffs[usage.defaultCutoff];
  const sets: MetaSet[] = Object.entries(block.species).slice(0, n).filter(([, e]) => e.spreads.length).map(([id, e]) => ({
    species: id, name: e.name, usage: e.usage,
    item: e.items[0]?.[0] ?? '', ability: e.abilities[0]?.[0] ?? '',
    nature: e.spreads[0].nature, sp: e.spreads[0].sp,
    moves: e.moves.filter(([m]) => m !== '').slice(0, 4).map(([m]) => m),
  }));
  return { schemaVersion: 1, reg: usage.reg, provenance: { ...block.provenance, detail: `${block.provenance.detail} · top ${sets.length}, assembled from usage tables` }, sets };
}
