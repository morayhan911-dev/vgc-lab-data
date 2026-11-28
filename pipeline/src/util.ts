import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const UA = 'vgc-lab-data pipeline (+https://github.com/morayhan911-dev/vgc-lab-data)';
export const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
export const toID = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
export const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
export const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

export function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

/** Writes data under a content hash and returns its site-relative path, e.g. reg/M-C/1a2b3c4d5e6f/dex.json. */
export function writeHashed(site: string, dir: string, name: string, data: unknown): string {
  const body = JSON.stringify(data);
  const rel = `${dir}/${sha256(body).slice(0, 12)}/${name}`;
  const file = path.join(site, rel);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  return rel;
}

export async function fetchRaw(url: string, tries = 3): Promise<Response> {
  for (let i = 1; ; i++) {
    const res = await fetch(url, { headers: { 'user-agent': UA } }).catch(e => e as Error);
    if (res instanceof Response && (res.ok || res.status === 404 || res.status === 429)) return res;
    if (i >= tries) throw new Error(`GET ${url}: ${res instanceof Response ? res.status : res.message}`);
    await new Promise(r => setTimeout(r, 2000 * i));
  }
}

export async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetchRaw(url);
  if (!res.ok) throw Object.assign(new Error(`GET ${url}: ${res.status}`), { status: res.status });
  return res.json() as Promise<T>;
}

/** Top n entries of a weight map as [key, share of total]. */
export function top(map: Record<string, number> | undefined, total: number, n = 12): [string, number][] {
  if (!map || !total) return [];
  return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, round(v / total)]);
}

export const round = (x: number) => Math.round(x * 1e5) / 1e5;
