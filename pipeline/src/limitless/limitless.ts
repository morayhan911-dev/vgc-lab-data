// Limitless VGC public API (no key): events, standings with open teamlists, pairings.
// Rate limit is 50 requests per 5 minutes; this module spends at most BUDGET per run.
// Finished events are cached by id and never fetched again.
// Data © Limitless (play.limitlesstcg.com), credited in the app.
import fs from 'node:fs';
import path from 'node:path';
import type {
  BuildEntry, BuildFilter, BuildWindow, EventFile, EventSummary, Provenance, Share, Standing,
  TournamentBuildsFile, TournamentsFile, WinRatesFile, WinRecord,
} from '../schema/index.ts';
import { fetchRaw, log, now, readJson, round, toID, writeJson } from '../util.ts';

const API = 'https://play.limitlesstcg.com/api';
const BUDGET = 45; // of 50 per 5 min, leaving room for a manual run
const FRESH_MS = 48 * 3600e3; // events younger than this may still change
const MIN_PLAYERS = 16;
const MAX_EVENTS = 400; // per regulation, newest first

let spent = 0;
let limited = false;

async function get<T>(p: string): Promise<T | null> {
  if (spent >= BUDGET || limited) return null;
  spent++;
  const res = await fetchRaw(API + p);
  if (res.status === 429) { limited = true; log('limitless: 429, stopping for this run'); return null; }
  if (!res.ok) throw new Error(`limitless ${p}: ${res.status}`);
  return res.json() as Promise<T>;
}

interface LTour { id: string; name: string; date: string; format: string; players: number; organizerId?: number }
interface LDetails { organizer?: { name: string }; decklists?: boolean; phases?: EventFile['phases'] }
interface LStanding {
  name: string; player: string; country?: string; placing: number | null; drop?: number | null;
  record?: { wins: number; losses: number; ties: number };
  decklist?: { id: string; name: string; item?: string; ability?: string; attacks?: string[]; nature?: string }[] | null;
}
interface LPairing { round: number; phase: number; player1?: string; player2?: string; winner?: string | number }

export interface CachedEvent { fetchedAt: string; event: EventFile; pairings: LPairing[] }

/** Fetches the event list for a format, then new or still-fresh events within budget. */
export async function refreshEvents(cacheDir: string, format: string): Promise<{ events: CachedEvent[]; list: LTour[]; ok: boolean }> {
  const list: LTour[] = [];
  for (let page = 1; page <= 4; page++) {
    const batch = await get<LTour[]>(`/tournaments?game=VGC&format=${encodeURIComponent(format)}&limit=100&page=${page}`);
    if (!batch) break;
    list.push(...batch);
    if (batch.length < 100) break;
  }
  // Ids become file paths: accept only plain ids from the API.
  const wanted = list.filter(t => /^[A-Za-z0-9_-]{1,64}$/.test(t.id) && t.players >= MIN_PLAYERS).sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_EVENTS);
  const events: CachedEvent[] = [];
  for (const t of wanted) {
    const file = path.join(cacheDir, `${t.id}.json`);
    let c = readJson<CachedEvent | null>(file, null);
    const fresh = Date.now() - Date.parse(t.date) < FRESH_MS;
    const stale = !c || (fresh && Date.now() - Date.parse(c.fetchedAt) > 25 * 60e3);
    if (stale) {
      const got = await fetchEvent(t);
      if (got) { c = got; writeJson(file, c); }
    }
    if (c) events.push(c);
  }
  // List unavailable (budget or 429): publish the cached events rather than none.
  if (!list.length) for (const f of fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : []) events.push(readJson<CachedEvent>(path.join(cacheDir, f), null as never));
  log(`limitless ${format}: ${list.length} listed, ${events.length} events in data, ${spent} requests`);
  return { events, list, ok: !limited };
}

async function fetchEvent(t: LTour): Promise<CachedEvent | null> {
  const d = await get<LDetails>(`/tournaments/${t.id}/details`);
  const s = d && await get<LStanding[]>(`/tournaments/${t.id}/standings`);
  const p = s && await get<LPairing[]>(`/tournaments/${t.id}/pairings`);
  if (!d || !s || !p) return null;
  const fetchedAt = now();
  const standings: Standing[] = s.map(x => ({
    placing: x.placing ?? null, player: x.player, name: x.name,
    ...(x.country ? { country: x.country } : {}),
    record: { w: x.record?.wins ?? 0, l: x.record?.losses ?? 0, t: x.record?.ties ?? 0 },
    ...(x.drop != null ? { drop: x.drop } : {}),
    ...(x.decklist?.length ? {
      team: x.decklist.map(m => ({
        species: toID(m.name), name: m.name,
        ...(m.item ? { item: m.item } : {}), ...(m.ability ? { ability: m.ability } : {}), ...(m.nature ? { nature: m.nature } : {}),
        moves: m.attacks ?? [],
      })),
    } : {}),
  }));
  const teams = standings.filter(x => x.team).length;
  return {
    fetchedAt,
    pairings: p.map(({ round, phase, player1, player2, winner }) => ({ round, phase, player1, player2, winner })),
    event: {
      schemaVersion: 1, id: t.id, name: t.name, date: t.date, players: t.players,
      ...(d.organizer?.name ? { organizer: d.organizer.name } : {}),
      format: t.format, phases: d.phases ?? [], standings, matches: p.length,
      provenance: { reg: t.format, source: 'limitless', detail: `Limitless · ${teams} open teamlists`, sample: teams, fetchedAt },
    },
  };
}

// fetchedAt = newest underlying fetch, so unchanged data keeps the same content hash.
const newest = (events: CachedEvent[]) => events.reduce((a, c) => (c.fetchedAt > a ? c.fetchedAt : a), '1970-01-01T00:00:00Z');
const prov = (reg: string, detail: string, sample: number, events: CachedEvent[]): Provenance => ({ reg, source: 'limitless', detail, sample, fetchedAt: newest(events) });

export function tournaments(reg: string, events: CachedEvent[], files: Map<string, string>): TournamentsFile {
  const list: EventSummary[] = events.map(({ event: e }) => ({
    id: e.id, name: e.name, date: e.date, players: e.players,
    ...(e.organizer ? { organizer: e.organizer } : {}),
    decklists: e.standings.some(s => s.team),
    top: e.standings.filter(s => s.placing != null && s.placing <= 8).sort((a, b) => a.placing! - b.placing!)
      .map(s => ({ placing: s.placing, name: s.name, team: (s.team ?? []).map(m => m.species) })),
    ...(files.has(e.id) ? { file: files.get(e.id) } : {}),
  }));
  return { schemaVersion: 1, reg, provenance: prov(reg, `Limitless · ${list.length} events`, list.length, events), events: list };
}

/** Limitless format codes for VGC, e.g. ["M-A", "M-B", "M-C"]. */
export async function limitlessFormats(): Promise<string[]> {
  const games = await get<{ id: string; formats: Record<string, string> }[]>('/games');
  return Object.keys(games?.find(g => g.id === 'VGC')?.formats ?? {});
}

/** Species and species-vs-species match win rates from pairings where both players showed a teamlist. */
export function winRates(reg: string, events: CachedEvent[], minH2h = 10): WinRatesFile {
  const species: Record<string, WinRecord> = {};
  const h2h: Record<string, Record<string, WinRecord>> = {};
  const rec = (m: Record<string, WinRecord>, k: string) => (m[k] ??= { wins: 0, games: 0 });
  let matches = 0;
  for (const { event, pairings } of events) {
    const team = new Map(event.standings.filter(s => s.team).map(s => [s.player, [...new Set(s.team!.map(m => m.species))]]));
    for (const p of pairings) {
      if (!p.player1 || !p.player2 || typeof p.winner !== 'string') continue; // byes, ties, unfinished
      const loserId = p.winner === p.player1 ? p.player2 : p.winner === p.player2 ? p.player1 : null;
      const w = team.get(p.winner), l = loserId && team.get(loserId);
      if (!w || !l) continue;
      matches++;
      for (const a of w) { const r = rec(species, a); r.wins++; r.games++; }
      for (const b of l) rec(species, b).games++;
      for (const a of w) for (const b of l) {
        const ab = rec(h2h[a] ??= {}, b); ab.wins++; ab.games++;
        rec(h2h[b] ??= {}, a).games++;
      }
    }
  }
  for (const a of Object.keys(h2h)) {
    for (const b of Object.keys(h2h[a])) if (h2h[a][b].games < minH2h) delete h2h[a][b];
    if (!Object.keys(h2h[a]).length) delete h2h[a];
  }
  return { schemaVersion: 1, reg, provenance: prov(reg, `Limitless · ${matches} matches with both teamlists`, matches, events), species, h2h };
}

// Teamlists are typed by players ("Rocky helmet"), so count by id and show the first spelling seen.
const label = new Map<string, string>();
const shares = (m: Map<string, number>, total: number, n = 12): Share[] =>
  [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [label.get(k) ?? k, round(v / total)]);
const bump = (m: Map<string, number>, k: string | undefined) => {
  if (!k) return;
  const id = toID(k);
  if (!label.has(id)) label.set(id, k);
  m.set(id, (m.get(id) ?? 0) + 1);
};

/** Per species: what tournament players actually run, per time window and for all vs top-cut players. */
export function tournamentBuilds(reg: string, events: CachedEvent[]): TournamentBuildsFile {
  const windows = { '7d': 7, '30d': 30, all: Infinity } as const;
  const sorted = [...events].sort((a, b) => b.event.date.localeCompare(a.event.date));
  const out = {} as TournamentBuildsFile['windows'];
  let total = 0;
  for (const [w, days] of Object.entries(windows) as [BuildWindow, number][]) {
    out[w] = {} as Record<BuildFilter, { teams: number; species: Record<string, BuildEntry> }>;
    for (const f of ['all', 'top'] as BuildFilter[]) {
      const acc = new Map<string, { name: string; n: number; items: Map<string, number>; abilities: Map<string, number>; moves: Map<string, number>; natures: Map<string, number>; mates: Map<string, number>; sets: Map<string, number>; teams: [string, number | null, string][] }>();
      let teams = 0;
      for (const { event } of sorted) {
        if (Date.now() - Date.parse(event.date) > days * 864e5) continue;
        for (const s of event.standings) {
          if (!s.team || (f === 'top' && !(s.placing != null && s.placing <= 8))) continue;
          teams++;
          for (const m of s.team) {
            let a = acc.get(m.species);
            if (!a) acc.set(m.species, a = { name: m.name, n: 0, items: new Map(), abilities: new Map(), moves: new Map(), natures: new Map(), mates: new Map(), sets: new Map(), teams: [] });
            a.n++;
            bump(a.items, m.item); bump(a.abilities, m.ability); bump(a.natures, m.nature);
            for (const mv of m.moves) bump(a.moves, mv);
            for (const o of s.team) if (o.species !== m.species) bump(a.mates, o.species);
            const key = JSON.stringify([m.item ?? '', m.ability ?? '', m.nature ?? '', [...m.moves].sort()]);
            a.sets.set(key, (a.sets.get(key) ?? 0) + 1); // exact key, not bump(): bump() normalises to ids
            if (w === 'all' && f === 'all' && a.teams.length < 50) a.teams.push([event.id, s.placing, s.name]);
          }
        }
      }
      if (w === 'all' && f === 'all') total = teams;
      const species: Record<string, BuildEntry> = {};
      for (const [id, a] of [...acc].sort((x, y) => y[1].n - x[1].n)) {
        species[id] = {
          name: a.name, n: a.n, pct: round(a.n / teams),
          items: shares(a.items, a.n), abilities: shares(a.abilities, a.n), moves: shares(a.moves, a.n),
          natures: shares(a.natures, a.n), teammates: shares(a.mates, a.n),
          sets: [...a.sets].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, count]) => {
            const [item, ability, nature, moves] = JSON.parse(k);
            return { ...(item ? { item } : {}), ...(ability ? { ability } : {}), ...(nature ? { nature } : {}), moves, count };
          }),
          ...(w === 'all' && f === 'all' ? { teams: a.teams } : {}),
        };
      }
      out[w][f] = { teams, species };
    }
  }
  return { schemaVersion: 1, reg, provenance: prov(reg, `Limitless · ${total} open teamlists`, total, events), windows: out };
}
