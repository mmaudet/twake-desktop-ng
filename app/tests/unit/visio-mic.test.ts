// The microphone from the keyboard: when the keys are taken, and which ones.
import { describe, expect, it } from 'vitest';
import { MicKeys, micCandidates } from '../../src/visio/mic';

function keyboard(othersHave: string[] = [], invalid: string[] = [], cannot?: string) {
  const ours = new Map<string, () => void>(), w = { candidates: ['A', 'B'], pressed: [] as string[] };
  const mic = new MicKeys({
    keys: {
      register: (k: string, f: () => void) => { if (invalid.includes(k)) throw new TypeError('conversion failure'); if (othersHave.includes(k) || ours.has(k)) return false; ours.set(k, f); return true; },
      unregister: (k: string) => { ours.delete(k); },
    } as Electron.GlobalShortcut,
    candidates: () => w.candidates, cannot, log: () => {},
  });
  /** What the keys do in the meeting of an account. */
  const [alice, bob] = ['alice', 'bob'].map(who => () => { w.pressed.push(who); });
  return Object.assign(w, { mic, ours, alice, bob });
}

describe('the keys of the microphone', () => {
  it('are taken during a meeting only', () => {
    const k = keyboard();
    expect([...k.ours.keys()]).toEqual([]);
    k.mic.during(k.alice, true);
    expect([[...k.ours.keys()], k.mic.current()]).toEqual([['A'], 'A']);
    k.ours.get('A')!();
    expect(k.pressed).toEqual(['alice']);
    k.mic.during(k.alice, false);
    expect([[...k.ours.keys()], k.mic.current()]).toEqual([[], null]);
  });
  it('are for the meeting entered last, when two accounts are in one', () => {
    const k = keyboard();
    for (const [who, meeting] of [[k.alice, true], [k.bob, true], [k.alice, true]] as const) k.mic.during(who, meeting); // the page of the first one says it again
    k.ours.get('A')!();
    k.mic.during(k.bob, false);
    k.ours.get('A')!();
    expect([k.pressed, [...k.ours.keys()]]).toEqual([['bob', 'alice'], ['A']]);
    k.mic.during(k.alice, false);
    expect([...k.ours.keys()]).toEqual([]);
  });
  it('are the first ones that no other application has', () => {
    const k = keyboard(['A']);
    k.mic.during(k.alice, true);
    expect(k.mic.current()).toBe('B');
    const none = keyboard(['A'], ['B']);
    none.mic.during(none.alice, true);
    expect(none.mic.current()).toBeNull();
  });
  it('change during the meeting when the user chooses others, or none', () => {
    const k = keyboard();
    k.mic.during(k.alice, true);
    k.candidates = ['C'];
    k.mic.apply();
    expect([...k.ours.keys()]).toEqual(['C']);
    k.candidates = [];
    k.mic.apply();
    expect([...k.ours.keys()]).toEqual([]);
  });
  it('outside a meeting: the next ones are known, but not taken', () => {
    const k = keyboard(['A']);
    k.mic.apply();
    expect([k.mic.view(), k.mic.current(), [...k.ours.keys()]]).toEqual([{ keys: 'B' }, null, []]);
    k.candidates = [];
    k.mic.apply();
    expect(k.mic.view()).toEqual({ keys: null });
  });
  it('the user is told when another application has them all, and when the system gives none', () => {
    const k = keyboard(['A', 'B']);
    k.mic.apply();
    expect(k.mic.view()).toEqual({ keys: null, error: 'Une autre application utilise déjà ce raccourci.' });
    const never = keyboard([], [], 'Pas ici.');
    never.mic.during(never.alice, true);
    expect([never.mic.view(), [...never.ours.keys()]]).toEqual([{ keys: null, error: 'Pas ici.' }, []]);
  });
});

describe('which keys', () => {
  it('those of the user, else those of the system', () => {
    expect(micCandidates('darwin', 'Alt+F5')).toEqual(['Alt+F5']);
    for (const p of ['darwin', 'win32', 'linux']) expect(micCandidates(p).length).toBeGreaterThan(1);
  });
  it('Windows: never Ctrl+Alt, which is AltGr', () => expect(micCandidates('win32').join()).not.toMatch(/Control\+Alt/));
});
