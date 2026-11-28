// Publish gate. A failed check throws, the workflow fails, nothing is pushed, and the app keeps
// the last good data.
import Ajv2020 from 'ajv/dist/2020.js';
import fs from 'node:fs';
import path from 'node:path';
import type { FileKind, Manifest } from './schema/index.ts';
import { readJson } from './util.ts';

export const SCHEMA_FILE = new URL('./schema/v1.json', import.meta.url).pathname;
const KIND_DEF: Record<FileKind, string> = {
  dex: 'DexFile', learnsets: 'LearnsetsFile', usage: 'UsageFile', metasets: 'MetasetsFile',
  tournaments: 'TournamentsFile', winrates: 'WinRatesFile', tournamentBuilds: 'TournamentBuildsFile',
};
const MAX_SHRINK = 0.5;

export function validateSite(site: string, next: Manifest, prev: Manifest | null) {
  const ajv = new Ajv2020({ allErrors: false, strict: false });
  ajv.addSchema(JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8')), 'v1');
  const check = (def: string, data: unknown, where: string) => {
    const ok = ajv.validate(`v1#/$defs/${def}`, data);
    if (!ok) throw new Error(`schema: ${where} fails ${def}: ${ajv.errorsText(ajv.errors)}`);
  };
  check('Manifest', next, 'manifest.json');

  for (const reg of next.regulations) {
    for (const [kind, rel] of Object.entries(reg.files) as [FileKind, string][]) {
      const file = path.join(site, rel);
      const data = readJson<any>(file, null);
      if (!data) throw new Error(`missing ${rel}`);
      check(KIND_DEF[kind], data, rel);

      if (kind === 'dex') {
        for (const k of ['species', 'items', 'moves'] as const) {
          if (!data[k].some((x: { legal: boolean }) => x.legal)) throw new Error(`${rel}: empty legality list for ${k}`);
        }
      }
      if (kind === 'learnsets' && !Object.values(data.learnsets).some((l: any) => l.length)) throw new Error(`${rel}: empty learnsets`);

      const before = prev?.regulations.find(r => r.id === reg.id)?.files[kind];
      if (before && before !== rel && fs.existsSync(path.join(site, before))) {
        const a = fs.statSync(path.join(site, before)).size, b = fs.statSync(file).size;
        if (b < a * (1 - MAX_SHRINK) && !process.env.ALLOW_SHRINK) throw new Error(`${rel} shrank ${Math.round(100 - (100 * b) / a)} % vs ${before}; refusing to publish`);
      }
    }
  }
  for (const r of next.regulations) {
    if (!r.pending && !r.files.dex) throw new Error(`${r.id}: no dex file`);
  }
  if (!fs.existsSync(path.join(site, next.showdown.bundle))) throw new Error(`missing ${next.showdown.bundle}`);
}
