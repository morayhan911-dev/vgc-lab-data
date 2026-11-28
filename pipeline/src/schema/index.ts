// Data contract between the vgc-lab-data pipeline and the app.
// Source of truth. The pipeline keeps an identical copy in pipeline/src/schema/.
// Every file the pipeline publishes carries schemaVersion; bump it on breaking changes.

export const SCHEMA_VERSION = 1 as const;

export type RegId = string; // "M-C"
export type SpeciesId = string; // Showdown id, e.g. "garchomp"
export type StatId = 'hp' | 'atk' | 'def' | 'spa' | 'spd' | 'spe';
export type StatTable = Record<StatId, number>;
/** hp/atk/def/spa/spd/spe, the order Smogon spreads use. */
export type StatTuple = [number, number, number, number, number, number];
/** [name or id, share 0..1] */
export type Share = [string, number];

export type FileKind = 'dex' | 'learnsets' | 'usage' | 'metasets' | 'tournaments' | 'winrates' | 'tournamentBuilds';

export interface Manifest {
  schemaVersion: 1;
  generatedAt: string; // ISO UTC
  current: RegId;
  regulations: Regulation[];
  showdown: { commit: string; bundle: string; sha256: string; builtAt: string };
  calc: { package: '@smogon/calc'; version: string };
  sources: SourceStamp[];
  notices: Notice[];
}

export interface Regulation {
  id: RegId;
  name: string; // "Regulation Set M-C"
  showdownFormat?: string; // "[Gen 9 Champions] VGC 2026 Reg M-C"; absent while legality is pending
  formatId?: string; // "gen9championsvgc2026regmc"
  mod?: string; // "champions" | "championsregmb" | ...
  limitlessFormat?: string; // "M-C"
  status: 'scheduled' | 'current' | 'past';
  startsAt?: string;
  endsAt?: string;
  /** Announced, but Showdown has no format for it yet. */
  pending?: boolean;
  files: Partial<Record<FileKind, string>>; // site-relative hashed paths
}

export interface SourceStamp {
  id: 'showdown' | 'smogon' | 'limitless';
  fetchedAt: string;
  ok: boolean;
  detail: string;
}

export interface Notice {
  id: string;
  text: string;
  reg?: RegId;
  until?: string;
}

export interface Provenance {
  reg: RegId;
  source: 'smogon' | 'limitless' | 'replays' | 'carryover' | 'sim' | 'showdown';
  detail: string; // "chaos 2026-10, cutoff 1630, 1,649,648 battles"
  sample: number;
  from?: RegId; // set when carried over from an older regulation
  fetchedAt: string;
}

// ---- dex.json ----

export interface DexFile {
  schemaVersion: 1;
  reg: RegId;
  format: string;
  mod: string;
  showdownCommit: string;
  rules: { level: number; spPerStat: number; spTotal: number; ivs: number };
  species: DexSpecies[];
  moves: DexMove[];
  abilities: DexAbility[];
  items: DexItem[];
  natures: DexNature[];
  types: DexType[];
}

export interface DexSpecies {
  id: SpeciesId;
  name: string;
  num: number;
  types: string[];
  baseStats: StatTable;
  abilities: string[];
  weightkg: number;
  formeOf?: SpeciesId;
  isMega: boolean;
  megaStone?: string;
  legal: boolean;
  banReason?: string;
}

export interface DexMove {
  id: string;
  name: string;
  type: string;
  category: 'Physical' | 'Special' | 'Status';
  basePower: number;
  accuracy: number | true;
  pp: number;
  priority: number;
  target: string;
  flags: string[];
  shortDesc: string;
  desc: string;
  legal: boolean;
}

export interface DexAbility { id: string; name: string; shortDesc: string; desc: string; legal: boolean }
export interface DexItem { id: string; name: string; shortDesc: string; desc: string; legal: boolean; megaFor?: SpeciesId }
export interface DexNature { id: string; name: string; plus?: StatId; minus?: StatId }
export interface DexType { name: string; damageTaken: Record<string, number> }

// ---- learnsets.json ----

export interface LearnsetsFile {
  schemaVersion: 1;
  reg: RegId;
  learnsets: Record<SpeciesId, string[]>; // legal move ids per legal species
}

// ---- usage.json (Smogon chaos, slimmed; or carry-over) ----

export interface UsageFile {
  schemaVersion: 1;
  reg: RegId;
  month: string | null; // "2026-10"
  defaultCutoff: string; // "1630"
  cutoffs: Record<string, UsageBlock>;
}

export interface UsageBlock {
  battles: number;
  provenance: Provenance;
  species: Record<SpeciesId, UsageEntry>;
}

export interface UsageEntry {
  name: string;
  usage: number; // 0..1
  rank: number; // 1 = most used
  trend?: number; // usage change vs previous month, in points of share
  abilities: Share[];
  items: Share[];
  moves: Share[];
  spreads: { nature: string; sp: StatTuple; pct: number }[];
  teammates: Share[];
  counters?: Share[];
}

// ---- metasets.json ----

export interface MetasetsFile {
  schemaVersion: 1;
  reg: RegId;
  provenance: Provenance;
  sets: MetaSet[];
}

export interface MetaSet {
  species: SpeciesId;
  name: string;
  usage: number;
  item: string;
  ability: string;
  nature: string;
  sp: StatTuple;
  moves: string[];
}

// ---- tournaments.json + events/<id>.json ----

export interface TournamentsFile {
  schemaVersion: 1;
  reg: RegId;
  provenance: Provenance;
  events: EventSummary[];
}

export interface EventSummary {
  id: string;
  name: string;
  date: string;
  players: number;
  organizer?: string;
  decklists: boolean;
  file?: string; // site-relative path of the EventFile
  top: { placing: number | null; name: string; team: SpeciesId[] }[];
}

export interface EventFile {
  schemaVersion: 1;
  id: string;
  name: string;
  date: string;
  players: number;
  organizer?: string;
  format: RegId;
  phases: { phase: number; type: string; rounds: number; mode: string }[];
  standings: Standing[];
  matches: number;
  provenance: Provenance;
}

export interface Standing {
  placing: number | null;
  player: string;
  name: string;
  country?: string;
  record: { w: number; l: number; t: number };
  drop?: number;
  team?: TeamlistSet[];
}

export interface TeamlistSet {
  species: SpeciesId;
  name: string;
  item?: string;
  ability?: string;
  nature?: string;
  moves: string[];
}

// ---- winrates.json ----

export interface WinRecord { wins: number; games: number }
export interface WinRatesFile {
  schemaVersion: 1;
  reg: RegId;
  provenance: Provenance;
  species: Record<SpeciesId, WinRecord>;
  h2h: Record<SpeciesId, Record<SpeciesId, WinRecord>>;
}

// ---- tournament-builds.json ----

export type BuildWindow = '7d' | '30d' | 'all';
export type BuildFilter = 'all' | 'top';

export interface TournamentBuildsFile {
  schemaVersion: 1;
  reg: RegId;
  provenance: Provenance;
  windows: Record<BuildWindow, Record<BuildFilter, { teams: number; species: Record<SpeciesId, BuildEntry> }>>;
}

export interface BuildEntry {
  name: string;
  n: number; // teamlists with this species
  pct: number; // n / teams in the window
  items: Share[];
  abilities: Share[];
  moves: Share[];
  natures: Share[];
  teammates: Share[];
  sets: { item?: string; ability?: string; nature?: string; moves: string[]; count: number }[];
  /** [eventId, placing, player name]; only in the 'all'/'all' window, newest first. */
  teams?: [string, number | null, string][];
}

// ---- runtime guards (trust boundary: data comes over the network) ----

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export function isManifest(x: unknown): x is Manifest {
  return isObj(x) && x.schemaVersion === SCHEMA_VERSION && typeof x.current === 'string' &&
    typeof x.generatedAt === 'string' && Array.isArray(x.regulations) &&
    x.regulations.every(r => isObj(r) && typeof r.id === 'string' && typeof r.status === 'string' && isObj(r.files)) &&
    isObj(x.showdown) && typeof x.showdown.commit === 'string' && Array.isArray(x.notices) && Array.isArray(x.sources);
}

/** True when a file was written by a newer, incompatible pipeline: keep the cached copy instead. */
export function isTooNew(x: unknown): boolean {
  return isObj(x) && typeof x.schemaVersion === 'number' && x.schemaVersion > SCHEMA_VERSION;
}
