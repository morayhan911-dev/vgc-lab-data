// Export one regulation's dex, learnsets and legality from Showdown, using the format's own mod
// and validator. Never assume mainline legality: Champions has its own item pool and rules.
import type { DexFile, LearnsetsFile, StatId } from '../schema/index.ts';
import type { PS } from './build.ts';

const FORMAT_RE = /^\[Gen 9 Champions\] VGC (\d{4}) Reg ([A-Z0-9]+-[A-Z0-9]+)$/;

export interface ShowdownReg {
  id: string; // "M-C"
  showdownFormat: string;
  formatId: string;
  mod: string;
  ladder: boolean; // false when Showdown hid it (searchShow: false) = a past regulation
}

/** Every Champions VGC regulation Showdown knows (Bo3 variants skipped). */
export function listRegs(ps: PS): ShowdownReg[] {
  return ps.Dex.formats.all()
    .filter((f: any) => FORMAT_RE.test(f.name))
    .map((f: any) => ({ id: f.name.match(FORMAT_RE)[2], showdownFormat: f.name, formatId: f.id, mod: f.mod, ladder: f.searchShow !== false }))
    .sort((a: ShowdownReg, b: ShowdownReg) => a.id.localeCompare(b.id));
}

const STATS: StatId[] = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const plain = (s: string | undefined) => (s || '').replace(/\s+/g, ' ').trim();

export function exportReg(ps: PS, reg: ShowdownReg, commit: string): { dex: DexFile; learnsets: LearnsetsFile } {
  const dex = ps.Dex.forFormat(reg.showdownFormat);
  const validator = ps.TeamValidator.get(reg.showdownFormat);
  const rules = validator.ruleTable;
  const set = (name: string) => ({ name, species: name, ability: '', item: '', moves: [], nature: '', evs: {}, ivs: {}, level: 50 });
  const bannedBy = (kind: string, id: string) => rules.check(`${kind}:${id}`) || null;

  const species = dex.species.all()
    .filter((s: any) => s.exists && s.gen <= 9 && !s.isCosmeticForme && !s.battleOnly?.length && s.isNonstandard !== 'Future' && s.isNonstandard !== 'CAP' && s.isNonstandard !== 'Custom' && s.isNonstandard !== 'LGPE')
    .map((s: any) => {
      const base = s.isMega ? dex.species.get(s.baseSpecies) : s;
      const problem: string | null = validator.checkSpecies(set(s.name), base, s, {});
      return {
        id: s.id, name: s.name, num: s.num, types: s.types,
        baseStats: Object.fromEntries(STATS.map(k => [k, s.baseStats[k]])),
        abilities: Object.values(s.abilities).filter(Boolean) as string[],
        weightkg: s.weightkg,
        ...(s.baseSpecies !== s.name ? { formeOf: ps.Dex.toID(s.baseSpecies) } : {}),
        isMega: !!s.isMega,
        ...(s.requiredItem && s.isMega ? { megaStone: s.requiredItem } : {}),
        legal: !problem,
        ...(problem ? { banReason: problem } : {}),
      };
    });
  // Megas are battleOnly but are what players pick, so add them back.
  for (const s of dex.species.all()) {
    if (!s.isMega || species.some((x: any) => x.id === s.id) || !s.exists || s.isNonstandard === 'Future') continue;
    const problem: string | null = validator.checkSpecies(set(s.name), dex.species.get(s.baseSpecies), s, {});
    species.push({
      id: s.id, name: s.name, num: s.num, types: s.types,
      baseStats: Object.fromEntries(STATS.map(k => [k, s.baseStats[k]])),
      abilities: Object.values(s.abilities).filter(Boolean) as string[], weightkg: s.weightkg,
      formeOf: ps.Dex.toID(s.baseSpecies), isMega: true,
      ...(s.requiredItem ? { megaStone: s.requiredItem } : {}),
      legal: !problem, ...(problem ? { banReason: problem } : {}),
    });
  }

  const moves = dex.moves.all()
    .filter((m: any) => m.exists && !m.isZ && !m.isMax && m.isNonstandard !== 'CAP' && m.isNonstandard !== 'Future' && m.isNonstandard !== 'LGPE' && m.isNonstandard !== 'Custom')
    .map((m: any) => ({
      id: m.id, name: m.name, type: m.type, category: m.category, basePower: m.basePower, accuracy: m.accuracy,
      pp: m.pp, priority: m.priority, target: m.target, flags: Object.keys(m.flags),
      shortDesc: plain(m.shortDesc), desc: plain(m.desc),
      legal: !m.isNonstandard && !bannedBy('move', m.id),
    }));
  const legalMoves = new Set(moves.filter((m: any) => m.legal).map((m: any) => m.id));

  const abilities = dex.abilities.all()
    .filter((a: any) => a.exists && a.id !== 'noability' && a.isNonstandard !== 'CAP' && a.isNonstandard !== 'Future')
    .map((a: any) => ({ id: a.id, name: a.name, shortDesc: plain(a.shortDesc), desc: plain(a.desc), legal: !validator.checkAbility(set('Pikachu'), a, {}) }));

  const items = dex.items.all()
    .filter((i: any) => i.exists && i.gen <= 9 && (!i.isNonstandard || i.isNonstandard === 'Past') && !i.isPokeball)
    .map((i: any) => ({
      id: i.id, name: i.name, shortDesc: plain(i.shortDesc), desc: plain(i.desc),
      legal: !i.isNonstandard && !validator.checkItem(set('Pikachu'), i, {}),
      ...(i.megaStone ? { megaFor: ps.Dex.toID(Object.values(i.megaStone)[0] ?? i.megaStone) } : {}),
    }));

  const natures = dex.natures.all().map((n: any) => ({ id: n.id, name: n.name, ...(n.plus ? { plus: n.plus, minus: n.minus } : {}) }));
  const types = dex.types.all().filter((t: any) => t.exists && t.isNonstandard !== 'Future')
    .map((t: any) => ({ name: t.name, damageTaken: t.damageTaken }));

  const learnsets: Record<string, string[]> = {};
  for (const s of species) {
    if (!s.legal) continue;
    const sp = dex.species.get(s.id);
    const pool = [...dex.species.getMovePool(sp.id)].filter((id: string) => legalMoves.has(id));
    learnsets[s.id] = pool.filter((id: string) => !validator.checkCanLearn(dex.moves.get(id), sp)).sort();
  }

  return {
    dex: {
      schemaVersion: 1, reg: reg.id, format: reg.showdownFormat, mod: reg.mod, showdownCommit: commit,
      rules: { level: 50, spPerStat: 32, spTotal: dex.formats.get(reg.showdownFormat).evLimit ?? 66, ivs: 31 },
      species, moves, abilities, items, natures, types,
    },
    learnsets: { schemaVersion: 1, reg: reg.id, learnsets },
  };
}
