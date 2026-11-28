// Fetch and build Showdown at one exact master commit. Never from npm: the npm package lags
// behind and has no Champions mod.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { log } from '../util.ts';

export const SHOWDOWN_REPO = 'https://github.com/smogon/pokemon-showdown';

const sh = (cmd: string, args: string[], cwd?: string) =>
  execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim();

export function masterSha(): string {
  const out = sh('git', ['ls-remote', SHOWDOWN_REPO, 'refs/heads/master']);
  const sha = out.split(/\s/)[0];
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`bad ls-remote output: ${out}`);
  return sha;
}

/** Shallow-fetches `sha` into `dir`, installs deps without install scripts, runs Showdown's own build. */
export function buildShowdown(sha: string, dir: string): string {
  const stamp = `${dir}/.vgc-lab-built`;
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === sha) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  log('showdown: fetch', sha);
  sh('git', ['init', '-q'], dir);
  sh('git', ['fetch', '-q', '--depth', '1', SHOWDOWN_REPO, sha], dir);
  sh('git', ['checkout', '-q', 'FETCH_HEAD'], dir);
  log('showdown: npm install + build');
  // --ignore-scripts: no third-party install scripts run in CI. Showdown's build only needs esbuild.
  sh('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts'], dir);
  sh('node', ['build'], dir);
  fs.writeFileSync(stamp, sha);
  return dir;
}

export interface PS {
  Dex: any;
  TeamValidator: any;
}

export function loadShowdown(dir: string): PS {
  const req = createRequire(`${dir}/package.json`);
  return req('./dist/sim/index.js');
}
