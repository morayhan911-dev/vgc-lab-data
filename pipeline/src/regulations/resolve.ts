// Decide which regulation is current, which are past and which are scheduled.
// Inputs: what Showdown has (formats + ladder flag), regulations.json (names, startsAt), the clock.
import type { Notice, Regulation } from '../schema/index.ts';
import type { ShowdownReg } from '../showdown/export.ts';

export interface RegConfig { id: string; name: string; startsAt?: string }

export function resolveRegs(showdown: ShowdownReg[], config: RegConfig[], at: Date, limitless: string[]): Regulation[] {
  const ids = [...new Set([...showdown.map(r => r.id), ...config.filter(c => c.startsAt).map(c => c.id)])].sort();
  const started = (id: string) => {
    const s = config.find(c => c.id === id)?.startsAt;
    return !s || Date.parse(s) <= at.getTime();
  };
  // Current = newest regulation that Showdown has and whose start time has passed.
  // Showdown's own ladder flag breaks ties when nothing is scheduled.
  const live = ids.filter(id => showdown.some(r => r.id === id) && started(id));
  const ladder = showdown.filter(r => r.ladder && started(r.id)).map(r => r.id);
  const current = live.at(-1) ?? ladder.at(-1);
  if (!current) throw new Error('no current regulation: Showdown has no started Champions VGC format');

  return ids.map(id => {
    const sd = showdown.find(r => r.id === id);
    const cfg = config.find(c => c.id === id);
    const next = ids[ids.indexOf(id) + 1];
    const endsAt = next && config.find(c => c.id === next)?.startsAt;
    const status: Regulation['status'] = id === current ? 'current' : id > current ? 'scheduled' : 'past';
    return {
      id,
      name: cfg?.name ?? `Regulation Set ${id}`,
      ...(sd ? { showdownFormat: sd.showdownFormat, formatId: sd.formatId, mod: sd.mod } : { pending: true }),
      ...(limitless.includes(id) ? { limitlessFormat: id } : {}),
      status,
      ...(cfg?.startsAt ? { startsAt: cfg.startsAt } : {}),
      ...(endsAt && status !== 'scheduled' ? { endsAt } : {}),
      files: {},
    };
  });
}

/** Keeps unexpired notices and adds one when the current regulation changes or one is scheduled. */
export function notices(prev: Notice[], prevCurrent: string | undefined, regs: Regulation[], at: Date): Notice[] {
  const week = new Date(at.getTime() + 7 * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
  const out = prev.filter(n => !n.until || Date.parse(n.until) > at.getTime());
  const add = (n: Notice) => { if (!out.some(o => o.id === n.id)) out.push(n); };
  const cur = regs.find(r => r.status === 'current')!;
  if (prevCurrent && prevCurrent !== cur.id) add({ id: `live-${cur.id}`, text: `Reg ${cur.id} is live`, reg: cur.id, until: week });
  for (const r of regs.filter(r => r.status === 'scheduled' && r.startsAt)) {
    const day = r.startsAt!.slice(0, 10);
    add({
      id: `scheduled-${r.id}`,
      text: r.pending ? `Reg ${r.id} starts ${day}. Legality arrives when Showdown adds it.` : `Reg ${r.id} starts ${day}`,
      reg: r.id, until: r.startsAt,
    });
  }
  // Replace the "legality pending" text once Showdown has the format.
  return out.map(n => {
    const r = regs.find(x => n.id === `scheduled-${x.id}`);
    return r && !r.pending ? { ...n, text: `Reg ${r.id} starts ${r.startsAt!.slice(0, 10)}` } : n;
  });
}
