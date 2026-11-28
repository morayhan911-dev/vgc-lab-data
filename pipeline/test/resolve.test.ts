import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notices, resolveRegs } from '../src/regulations/resolve.ts';

const sd = (id: string, ladder: boolean, mod = 'champions') => ({ id, showdownFormat: `[Gen 9 Champions] VGC 2026 Reg ${id}`, formatId: `gen9championsvgc2026reg${id.replace('-', '').toLowerCase()}`, mod, ladder });
const config = [{ id: 'M-C', name: 'Regulation Set M-C' }, { id: 'M-D', name: 'Regulation Set M-D', startsAt: '2026-12-02T00:00:00Z' }];
const before = new Date('2026-12-01T23:59:00Z');
const after = new Date('2026-12-02T00:00:00Z');
const status = (r: ReturnType<typeof resolveRegs>) => Object.fromEntries(r.map(x => [x.id, x.status + (x.pending ? '?' : '')]));

test('M-D announced, not on Showdown yet: M-C stays current, M-D pending', () => {
  const r = resolveRegs([sd('M-B', false, 'championsregmb'), sd('M-C', true)], config, before, ['M-C']);
  assert.deepEqual(status(r), { 'M-B': 'past', 'M-C': 'current', 'M-D': 'scheduled?' });
  assert.equal(r.find(x => x.id === 'M-C')!.endsAt, '2026-12-02T00:00:00Z');
});

test('Showdown merges M-D early: still scheduled until startsAt', () => {
  const r = resolveRegs([sd('M-C', false, 'championsregmc'), sd('M-D', true)], config, before, []);
  assert.deepEqual(status(r), { 'M-C': 'current', 'M-D': 'scheduled' });
});

test('startsAt passes: M-D current, M-C past', () => {
  const r = resolveRegs([sd('M-C', false, 'championsregmc'), sd('M-D', true)], config, after, ['M-D']);
  assert.deepEqual(status(r), { 'M-C': 'past', 'M-D': 'current' });
  assert.equal(r.find(x => x.id === 'M-D')!.limitlessFormat, 'M-D');
});

test('startsAt passed but Showdown late: M-C current, M-D pending', () => {
  const r = resolveRegs([sd('M-C', true)], config, after, []);
  assert.deepEqual(status(r), { 'M-C': 'current', 'M-D': 'scheduled?' });
});

test('notices: switch adds "is live", expired ones drop', () => {
  const regs = resolveRegs([sd('M-C', false, 'championsregmc'), sd('M-D', true)], config, after, []);
  const n = notices([{ id: 'old', text: 'x', until: '2026-11-01T00:00:00Z' }], 'M-C', regs, after);
  assert.deepEqual(n.map(x => x.text), ['Reg M-D is live']);
});
