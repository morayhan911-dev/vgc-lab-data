// Bundle Showdown's sim + validator + Champions data into one ESM file that runs in a browser
// Web Worker (and in Node). Showdown loads data with dynamic require(); a browser has none, so:
//  - every data module the Champions formats need goes into a static table,
//  - dynamic require() calls are rewritten to look up that table,
//  - Node built-ins it touches (fs, path, util, crypto) get tiny shims,
//  - lib/index (which pulls in net, sql, child processes) is replaced by Streams + Utils only.
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

export async function bundleShowdown(psDir: string, outFile: string): Promise<void> {
  const D = path.resolve(psDir, 'dist');
  const files: string[] = [];
  const add = (dir: string, keep = (f: string) => true) => {
    for (const f of fs.readdirSync(D + dir)) if (f.endsWith('.js') && keep(f)) files.push(`${dir}/${f.slice(0, -3)}`);
  };
  add('/data', f => !f.startsWith('random'));
  add('/data/text');
  const mods = fs.readdirSync(D + '/data/mods').filter(m => m.startsWith('champions'));
  for (const m of mods) add(`/data/mods/${m}`);
  files.push('/config/formats');

  const entry = `
const T = {
${files.map(f => `  ${JSON.stringify('/dist' + f)}: () => require(${JSON.stringify(D + f + '.js')}),`).join('\n')}
};
// Only Champions mods are bundled, so keep only the formats that run on them.
const F = T['/dist/config/formats'];
T['/dist/config/formats'] = () => ({ Formats: F().Formats.filter(f => f.section || !f.mod || f.mod === 'gen9' || f.mod.startsWith('champions')) });
const norm = p => {
  const out = [];
  for (const s of String(p).replace(/\\.js$/, '').split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop(); else out.push(s);
  }
  return '/' + out.join('/');
};
const notFound = p => Object.assign(new Error('Cannot find module ' + p), { code: 'MODULE_NOT_FOUND' });
const req = p => { const k = norm(p); if (!T[k]) throw notFound(p); return T[k](); };
req.resolve = p => { const k = norm(p); if (!T[k]) throw notFound(p); return k; };
globalThis.require = req;
export const MODS = ${JSON.stringify(mods)};
export { Dex, toID } from ${JSON.stringify(D + '/sim/dex.js')};
export { TeamValidator } from ${JSON.stringify(D + '/sim/team-validator.js')};
export { Teams } from ${JSON.stringify(D + '/sim/teams.js')};
export { BattleStream, getPlayerStreams } from ${JSON.stringify(D + '/sim/battle-stream.js')};
export { PRNG } from ${JSON.stringify(D + '/sim/prng.js')};
`;
  const shims: Record<string, string> = {
    fs: `export function readdirSync(d) { return String(d).endsWith('/data/mods') ? ${JSON.stringify(mods)} : []; }
export function existsSync() { return false; }
export default { readdirSync, existsSync };`,
    path: `const n = p => { const o = []; for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') o.pop(); else o.push(s); } return '/' + o.join('/'); };
export function resolve(...a) { let p = ''; for (const x of a) p = x.startsWith('/') ? x : p + '/' + x; return n(p); }
export function join(...a) { return n(a.join('/')); }
export function dirname(p) { return n(p + '/..'); }
export function basename(p) { return p.split('/').pop(); }
export default { resolve, join, dirname, basename };`,
    // ponytail: JSON compare stands in for util.isDeepStrictEqual; Showdown only uses it to compare species tiers.
    'node:util': `export function isDeepStrictEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }`,
    'node:crypto': `export default globalThis.crypto;`,
    lib: `export * as Streams from ${JSON.stringify(D + '/lib/streams.js')};
export * as Utils from ${JSON.stringify(D + '/lib/utils.js')};`,
  };

  const entryFile = outFile + '.entry.js';
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(entryFile, entry);
  try {
    await esbuild.build({
      entryPoints: [entryFile],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      minify: true,
      legalComments: 'none',
      define: { __dirname: '"/dist/sim"', 'process.env.NODE_ENV': '"production"' },
      logLevel: 'error',
      plugins: [{
        name: 'showdown-browser',
        setup(b) {
          b.onResolve({ filter: /^(fs|path|node:util|node:crypto)$/ }, a => ({ path: a.path, namespace: 'shim' }));
          b.onResolve({ filter: /^(\.\.\/)+lib$/ }, () => ({ path: 'lib', namespace: 'shim' }));
          // require(<expression>) -> table lookup; require("literal") stays a normal bundled import.
          b.onLoad({ filter: /dist\/(sim|data|config|lib)\/.*\.js$/ }, a => ({
            contents: fs.readFileSync(a.path, 'utf8').replace(/\brequire\((?!"[^"]*"\))/g, 'globalThis.require('),
            loader: 'js',
          }));
          b.onLoad({ filter: /.*/, namespace: 'shim' }, a => ({ contents: shims[a.path], loader: 'js', resolveDir: D }));
        },
      }],
    });
  } finally {
    fs.rmSync(entryFile, { force: true });
  }
}
