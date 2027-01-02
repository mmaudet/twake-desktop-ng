// Office editor (lot 7): the pure parts — asset build detection and cache, D2 bis heuristic, journal, names, x2t rule.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { classifyServerChange, settleAndClassify } from '../../src/office/heuristic';
import { Journal } from '../../src/office/journal';
import { drivePathOf, EditLock, keepFresh, mountItem, parseGetfattr, setSyncService } from '../../src/office/mount';
import { ApiStore, MountStore } from '../../src/office/stores';
import { AssetCache, assetPath, parseApiJs, parseFontFiles } from '../../src/office/engines/onlyoffice/assets';
import { binContains, internalFormatOf } from '../../src/office/engines/onlyoffice/format';
import { authorOf, conflictName, md5b64, OO_SERVER_SLUG } from '../../src/office/platform';
import type { PlatformApi } from '../../src/office/platform';
import type { FileMeta } from '../../src/office/platform';
import { FONTS, FontPack, fontsDir, isFontAsset } from '../../src/office/fonts';
import { x2tCompat } from '../../src/office/x2t';

const API_JS = `function getAppParameters(config) {\n var params = "?_dc=10.0.0-169";\n }\n function extendAppPath(config, path) {\n if ( !config.isLocalFile ) {\n const ver = '/10.0.0-89fc36437ca37cbf71f25a60940342aa';\n }}`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tdo-'));
const meta = (rev: string, slug?: string): FileMeta => ({ id: 'f', rev, md5: '', name: 'a.docx', dirId: 'd', mime: '', size: 0, uploadedBy: slug ? { slug } : null, updatedAt: '' });

describe('editor assets from the platform (§ 9 ter)', () => {
  it('detects the editor build from api.js', () => {
    const b = parseApiJs(API_JS, 'https://oo.example/');
    expect(b).toMatchObject({ engine: 'onlyoffice', version: '10.0.0-169', hash: '89fc36437ca37cbf71f25a60940342aa', id: '10.0.0-169-89fc3643', serverUrl: 'https://oo.example' });
    expect(() => parseApiJs('nothing', 'x')).toThrow();
  });
  it('lists the fonts of AllFonts.js', () => {
    expect(parseFontFiles('window["__fonts_files"] = [\n"000",\n"001",\n"../x"\n];')).toEqual(['000', '001']);
  });
  it('maps asset URLs (build prefix stripped, nothing outside the editor trees)', () => {
    expect(assetPath('/10.0.0-89fc3643/web-apps/apps/api/documents/api.js')).toBe('web-apps/apps/api/documents/api.js');
    expect(assetPath('/sdkjs/word/sdk-all-min.js')).toBe('sdkjs/word/sdk-all-min.js');
    expect(assetPath('/fonts/012')).toBe('fonts/012');
    expect(assetPath('/sdkjs/../../etc/passwd')).toBeNull();
    expect(assetPath('/local/editor.html')).toBeNull();
  });
  it('prefetches once per build, then serves offline; fetch-through only when online', async () => {
    const root = tmp();
    const served: string[] = [];
    const fetcher = async (url: string) => {
      const p = new URL(url).pathname.slice(1);
      served.push(p);
      const body = p.endsWith('api.js') ? API_JS : p.endsWith('AllFonts.js') ? 'window["__fonts_files"] = ["000"];' : p === 'sdkjs/word/sdk-all-min.js' || p === 'fonts/000' || p === 'extra.js' ? `content of ${p}` : null;
      return { ok: body !== null, status: body === null ? 404 : 200, text: async () => body ?? '', arrayBuffer: async () => new TextEncoder().encode(body ?? '').buffer as ArrayBuffer };
    };
    const c = new AssetCache(root, fetcher, () => {});
    const b = await c.detect('https://oo.example');
    expect(c.cachedBuild()).toBeNull();
    const r = await c.prefetch(b);
    expect(r.fonts).toBe(1);
    expect(r.files).toBe(4); // api.js, AllFonts.js, sdk-all-min.js, font 000 (the rest of the manifest is 404 here)
    expect(c.cachedBuild('https://oo.example')?.id).toBe(b.id);
    const n = served.length;
    expect((await c.prefetch(b)).files).toBe(4);
    expect(served.length).toBe(n); // complete: nothing fetched again
    expect((await c.read(b, 'sdkjs/word/sdk-all-min.js', false))?.toString()).toBe('content of sdkjs/word/sdk-all-min.js');
    expect(await c.read(b, 'web-apps/extra.js', false)).toBeNull(); // offline miss
    fs.rmSync(root, { recursive: true });
  });
  it('with the app\'s font pack, downloads no font file from the server', async () => {
    const root = tmp();
    const served: string[] = [];
    const fetcher = async (url: string) => {
      const p = new URL(url).pathname.slice(1);
      served.push(p);
      const body = p.endsWith('api.js') ? API_JS : p.endsWith('AllFonts.js') ? 'window["__fonts_files"] = ["000"];' : `content of ${p}`;
      return { ok: true, status: 200, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer };
    };
    const c = new AssetCache(root, fetcher, () => {}, true);
    const r = await c.prefetch(await c.detect('https://oo.example'));
    expect(r.fonts).toBe(0);
    expect(served.filter(p => isFontAsset(p))).toEqual([]);
    expect(served.some(p => p.startsWith('sdkjs/word/'))).toBe(true);
    fs.rmSync(root, { recursive: true });
  });
});

describe('free font pack (src/office/fonts.ts)', () => {
  it('recognises the font assets it replaces', () => {
    for (const p of ['sdkjs/common/AllFonts.js', 'fonts/000', 'fonts/123', 'sdkjs/common/Images/fonts_thumbnail.png', 'sdkjs/common/Images/fonts_thumbnail_ea@2x.png.bin'])
      expect(isFontAsset(p)).toBe(true);
    for (const p of ['sdkjs/common/AllFonts2.js', 'sdkjs/word/sdk-all.js', 'fonts/a/b', 'sdkjs/common/Images/cursors.png', 'web-apps/fonts/x'])
      expect(isFontAsset(p)).toBe(false);
  });
  it('serves only pack files, and is found where the app looks for it', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'sdkjs/common'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'fonts'));
    fs.writeFileSync(path.join(dir, 'sdkjs/common/AllFonts.js'), 'window["__fonts_files"] = ["000"];');
    fs.writeFileSync(path.join(dir, 'fonts/000'), 'ttf');
    const p = new FontPack(dir);
    expect((await p.read('fonts/000'))?.toString()).toBe('ttf');
    expect(await p.read('fonts/001')).toBeNull();
    expect(await p.read('NOTICE.md')).toBeNull(); // not an editor font asset
    expect(p.info()).toMatchObject({ version: FONTS.version, files: 1 });
    const old = process.env.TDESK_FONTS_DIR;
    try {
      process.env.TDESK_FONTS_DIR = dir;
      expect(fontsDir('/nowhere')).toBe(dir);
      process.env.TDESK_FONTS_DIR = path.join(dir, 'missing');
      expect(fontsDir('/nowhere', dir)).toBeNull(); // explicit setting wins (TDESK_FONTS_DIR= disables the pack)
      delete process.env.TDESK_FONTS_DIR;
      const res = tmp();
      fs.renameSync(dir, path.join(res, 'fonts'));
      expect(fontsDir('/nowhere', res)).toBe(path.join(res, 'fonts')); // packaged: resources/fonts
      fs.rmSync(res, { recursive: true });
    } finally {
      if (old === undefined) delete process.env.TDESK_FONTS_DIR; else process.env.TDESK_FONTS_DIR = old;
    }
  });
  it('has the version of infra/fonts/versions.env', () => {
    const env = fs.readFileSync(path.join(__dirname, '../../../infra/fonts/versions.env'), 'utf8');
    expect(/^FONTS_VERSION=(.*)$/m.exec(env)?.[1]).toBe(FONTS.version);
  });
});

describe('D2 bis heuristic (isolated, to be replaced by the session API)', () => {
  const ctx = { baseRev: '2-a', switched: true, cutAt: 0, aloneAtCut: true };
  it('classifies the server change', () => {
    expect(classifyServerChange(ctx, meta('2-a')).change).toBe('unchanged');
    expect(classifyServerChange(ctx, meta('3-b', 'onlyoffice-server'))).toEqual({ change: 'own-session-save', uploadBase: '3-b' });
    expect(classifyServerChange({ ...ctx, aloneAtCut: false }, meta('3-b', 'onlyoffice-server')).change).toBe('modified-by-others');
    expect(classifyServerChange(ctx, meta('3-b', 'drive')).change).toBe('modified-by-others');
    expect(classifyServerChange({ ...ctx, switched: false }, meta('3-b', 'onlyoffice-server')).change).toBe('modified-by-others');
  });
  it('waits for the final save of our own session before deciding', async () => {
    let now = 10000;
    const revs = ['2-a', '2-a', '2-a', '3-b'];
    const d = await settleAndClassify({ ...ctx, cutAt: 9000 }, {
      meta: async () => meta(revs.shift() ?? '3-b', 'onlyoffice-server'), forceSaveRead: async () => {},
      now: () => now, sleep: async ms => { now += ms; }, settleMs: 55000,
    });
    expect(d.change).toBe('own-session-save');
    expect(d.waitedMs).toBe(3000);
  });
  it('does not wait after the settle window', async () => {
    const d = await settleAndClassify({ ...ctx, cutAt: 0 }, { meta: async () => meta('2-a'), forceSaveRead: async () => {}, now: () => 100000, sleep: async () => { throw new Error('no wait'); } });
    expect(d.change).toBe('unchanged');
  });
});

describe('crash-safety journal', () => {
  it('keeps the latest snapshot and media, private, until cleared', () => {
    const j = new Journal(path.join(tmp(), 'journal'));
    j.begin({ fileId: 'abc', name: 'a.docx', ext: 'docx', mime: 'x', store: 'mount', mountPath: '/m/a.docx', origin: 'switched', baseRev: '1-a', cutAt: 5, aloneAtCut: true }, { 'image1.png': new Uint8Array([1, 2]) });
    j.snapshot('abc', 'DOCY;v5;3;QUJD');
    j.snapshot('abc', 'DOCY;v5;3;REVG');
    expect((fs.statSync(j.root).mode & 0o777).toString(8)).toBe('700');
    const l = j.load('abc')!;
    expect(Buffer.from(l.bin!).toString('latin1')).toBe('DOCY;v5;3;REVG');
    expect(Object.keys(l.media)).toEqual(['image1.png']);
    expect(l.entry).toMatchObject({ state: 'editing', origin: 'switched', baseRev: '1-a', snapshotChars: 14 });
    j.update('abc', { state: 'pending' });
    expect(j.list().map(e => e.state)).toEqual(['pending']);
    j.clear('abc');
    expect(j.list()).toEqual([]);
  });

  it('follows the document: the id it gets on the platform, another name, and what was last written', () => {
    const j = new Journal(path.join(tmp(), 'journal')), doc = { id: 'tmp-1', name: 'a.docx', mountPath: '/m/a.docx', baseMd5: 'v1' };
    j.follow('tmp-1', doc); // (none yet: opened online)
    expect(j.list()).toEqual([]);
    j.begin({ fileId: 'tmp-1', name: 'a.docx', ext: 'docx', mime: 'x', store: 'mount', mountPath: '/m/a.docx', origin: 'cold', baseRev: '', cutAt: null, aloneAtCut: null });
    j.snapshot('tmp-1', 'DOCY;v5;3;QUJD');
    j.follow('tmp-1', { ...doc, id: 'abc', baseMd5: 'v2' });
    j.follow('abc', { id: 'abc', name: 'b.docx', mountPath: '/m/b.docx', baseMd5: 'v2' });
    expect(j.list()).toMatchObject([{ fileId: 'abc', name: 'b.docx', mountPath: '/m/b.docx', baseMd5: 'v2', origin: 'cold' }]);
    expect(Buffer.from(j.load('abc')!.bin!).toString('latin1')).toBe('DOCY;v5;3;QUJD');
    expect(j.load('tmp-1')).toBeNull();
  });

  it('closed while it sends: one sending at a time, each from the revision of the one before, then it is over', async () => {
    const j = new Journal(path.join(tmp(), 'journal')), doc = { id: 'abc' }, from: unknown[] = [];
    j.begin({ fileId: 'abc', name: 'a.docx', ext: 'docx', mime: 'x', store: 'mount', mountPath: '/m/a.docx', origin: 'switched', baseRev: '1-a', cutAt: 5, aloneAtCut: true });
    const send = (bin: string, rev: string) => {
      j.snapshot('abc', bin);
      return j.send(doc, async () => {
        const { baseRev, cutAt } = j.entry('abc')!;
        from.push([bin, baseRev, cutAt]);
        await new Promise(r => setTimeout(r, 20));
        if (!rev) throw new Error('network cut');
        return { result: 'uploaded', rev };
      });
    };
    await send('A', '2-b');
    expect(j.entry('abc')).toMatchObject({ state: 'editing', baseRev: '2-b', cutAt: null }); // its window is still open
    const sendings = [send('B', ''), send('B', '3-c')];
    j.update('abc', { state: 'pending' });
    sendings.push(send('C', '4-d'));
    expect((await Promise.allSettled(sendings)).map(r => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    expect(from).toEqual([['A', '1-a', 5], ['B', '2-b', null], ['B', '2-b', null], ['C', '3-c', null]]);
    expect([j.list(), j.sending('abc')]).toEqual([[], undefined]);
  });
});

describe('helpers', () => {
  it('names conflict copies like the sync engine, with the local date', () => {
    const d = new Date(2026, 11, 15, 10, 0);
    expect(conflictName('Plan de lancement.docx', 'Claire', d)).toBe('Plan de lancement (conflit Claire 2026-12-15).docx');
    expect(conflictName('Plan.docx', 'Claire', d, 2)).toBe('Plan (conflit Claire 2026-12-15 2).docx');
    // Late in the evening, local time: the local day, not the UTC one.
    expect(conflictName('a.docx', 'C', new Date(2026, 11, 15, 23, 59))).toBe('a (conflit C 2026-12-15).docx');
    expect(conflictName('a.docx', 'C', new Date(2026, 11, 16, 0, 1))).toBe('a (conflit C 2026-12-16).docx');
  });
  it('author of the server version (« Modifié par <nom> »)', () => {
    expect(authorOf({ uploadedBy: { slug: 'drive', oauthClient: { name: 'Twake Desktop NG (PC de Bob)' } } }, 'https://c.example')).toBe('Twake Desktop NG (PC de Bob)');
    expect(authorOf({ uploadedBy: { slug: 'drive' } }, 'https://c.example')).toBe('Twake Drive');
    expect(authorOf({ uploadedBy: { slug: OO_SERVER_SLUG } }, null)).toBeNull();
    expect(authorOf({ uploadedBy: null, uploadedOn: 'https://bob.example/' }, 'https://c.example')).toBe('bob.example');
    expect(authorOf({ uploadedBy: null, uploadedOn: 'https://c.example/' }, 'https://c.example')).toBeNull();
  });
  it('dates conflict copies in local time, not UTC (2.2)', () => {
    const saved = process.env.TZ;
    try {
      const d = new Date('2026-12-15T23:30:00Z');
      process.env.TZ = 'Europe/Paris'; // 00:30 on the 16th
      expect(conflictName('Plan.docx', 'Claire', d)).toBe('Plan (conflit Claire 2026-12-16).docx');
      process.env.TZ = 'America/New_York'; // 18:30 on the 15th
      expect(conflictName('Plan.docx', 'Claire', d)).toBe('Plan (conflit Claire 2026-12-15).docx');
      process.env.TZ = 'Pacific/Kiritimati'; // UTC+14
      expect(conflictName('Plan.docx', 'Claire', new Date('2026-12-31T12:00:00Z'))).toBe('Plan (conflit Claire 2027-01-01).docx');
    } finally {
      if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
    }
  });
  it('x2t version-matching rule', () => {
    expect(x2tCompat('10.0.0-169', 'DOCY;v5')).toEqual({ ok: true, level: 'exact' });
    expect(x2tCompat('9.3.1', 'XLSY;v2')).toEqual({ ok: true, level: 'format' });
    expect(x2tCompat('10.0.0', 'DOCY;v6').ok).toBe(false);
    expect(x2tCompat('10.0.0', null).ok).toBe(false);
  });
  it('reads the sync xattrs and mount paths', () => {
    expect(parseGetfattr('# file: /m/a.docx\nuser.twake.id="abc"\nuser.twake.rev="2-x"\nuser.twake.state="cached"\n')).toEqual({ id: 'abc', rev: '2-x', state: 'cached' });
    expect(drivePathOf('/home/c/Twake Drive/Projets/a.docx', '/home/c/Twake Drive')).toBe('/Projets/a.docx');
    expect(drivePathOf('/tmp/a.docx', '/home/c/Twake Drive')).toBeNull();
  });
  it('internal format of extracted documents', () => {
    const text = Buffer.concat([Buffer.from('xx'), Buffer.from('Bonjour', 'utf16le')]).toString('base64');
    const bin = `DOCY;v5;20;${text}`;
    expect(internalFormatOf(bin)).toBe('DOCY;v5');
    expect(internalFormatOf('PK\u0003\u0004')).toBeNull();
    expect(binContains(bin, 'Bonjour')).toBe(true);
    expect(binContains(bin, 'Bonsoir')).toBe(false);
  });
});

// Office editor <-> sync service (ADR 016; Ben's decisions B.3, B.4, F.1, F.3 of 2026-12-15), with a fake service.
describe('editor and sync service', () => {
  /** `trashed`: known by its id only, with a path where there is nothing. */
  type Item = { id: string; rev: string; state: string; trashed?: boolean };
  const fake = (items: Record<string, Item>) => {
    const calls: [string, Record<string, unknown>][] = [];
    /** A conflict copy the editor makes is sent at once. */
    const copy = (p?: string): Item | undefined => (p?.includes(' (conflit ') && fs.existsSync(p) ? { id: p, rev: '1-c', state: 'cached' } : undefined);
    setSyncService({
      call: async (m, p) => {
        calls.push([m, p]);
        const at = (p.local_path ?? Object.keys(items).find(k => items[k].id === p.id)) as string, it = items[at] ?? copy(at);
        if (!it || (p.local_path && it.trashed)) throw Object.assign(new Error('no such item'), { code: -32004 });
        if (m === 'item.info') return { ...it, local_path: at, held_rev: null, md5: fs.existsSync(at) ? md5b64(fs.readFileSync(at)) : null };
        if (m === 'edit.begin') return { id: it.id, rev: it.rev, locked: true };
        if (m === 'edit.end') return { id: it.id, released: true, held_rev: '3-held' };
        if (m === 'cache.keep_fresh') return { id: it.id, until: 1 };
        throw Object.assign(new Error('method not found'), { code: -32601 });
      },
    });
    return calls;
  };
  const noApi = {} as PlatformApi;
  const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  it('edit lock: begin by path, renewed (lease), released with edit.end', async () => {
    const calls = fake({ '/m/a.docx': { id: 'A', rev: '1-a', state: 'cached' } });
    const logs: string[] = [];
    const l = await EditLock.begin({ local_path: '/m/a.docx' }, e => logs.push(e), 3);
    expect(l?.id).toBe('A');
    await new Promise(r => setTimeout(r, 1200)); // renewed every lease / 3
    expect(calls.filter(c => c[0] === 'edit.begin').length).toBeGreaterThanOrEqual(2);
    expect(calls[0]).toEqual(['edit.begin', { local_path: '/m/a.docx', lease_s: 3 }]);
    expect(await l!.end()).toBe('3-held');
    expect(calls.at(-1)).toEqual(['edit.end', { id: 'A' }]);
    const n = calls.length;
    await new Promise(r => setTimeout(r, 1200));
    expect(calls.length).toBe(n); // no renewal after the end
    expect(logs).toContain('edit-lock');
    setSyncService(null);
    expect(await EditLock.begin({ local_path: '/m/a.docx' }, () => {})).toBeNull(); // no service: nothing locked
  });

  it('keep fresh only for a document whose content is on this computer (B.4)', async () => {
    const calls = fake({ '/m/a.docx': { id: 'A', rev: '1', state: 'cached' }, '/m/b.docx': { id: 'B', rev: '1', state: 'online' } });
    await new MountStore('/m/a.docx', 'A', '1', MIME, noApi).keepFresh(() => {});
    await new MountStore('/m/b.docx', 'B', '1', MIME, noApi).keepFresh(() => {});
    expect(calls.filter(c => c[0] === 'cache.keep_fresh')).toEqual([['cache.keep_fresh', { id: 'A' }]]);
    await keepFresh('A', () => {}, 0);
    expect(calls.at(-1)).toEqual(['cache.keep_fresh', { id: 'A', duration_s: 0 }]);
    setSyncService(null);
  });

  it('always local + server change: the next save goes into OUR conflict copy, never over the server version (F.3)', async () => {
    const dir = tmp();
    const P = path.join(dir, 'Plan.docx'), C = path.join(dir, `Plan (conflit Claire ${conflictName('x', 'x').match(/\d{4}-\d{2}-\d{2}/)![0]}).docx`);
    fs.writeFileSync(P, 'v1');
    const items: Record<string, Item> = { [P]: { id: 'P', rev: '1-p', state: 'cached' } };
    fake(items);
    const s = new MountStore(P, 'P', '1-p', MIME, noApi);
    expect(await s.saveLocal(Buffer.from('mine 1'), 'cold')).toEqual({ where: 'mount' });
    expect(fs.readFileSync(P, 'utf8')).toBe('mine 1');
    // The service: server change held by the edit lock, then our save → planner → copy = ours, original = theirs.
    fs.writeFileSync(C, 'mine 1'); fs.writeFileSync(P, 'theirs');
    items[P] = { id: 'P', rev: '3-p', state: 'conflict' };
    items[C] = { id: 'C', rev: '1-c', state: 'conflict' };
    const r = await s.saveLocal(Buffer.from('mine 2'), 'cold');
    expect(r).toMatchObject({ where: 'conflict-copy', retargeted: true, copyPath: C, origId: 'P', origPath: P });
    expect(fs.readFileSync(P, 'utf8')).toBe('theirs');
    expect(fs.readFileSync(C, 'utf8')).toBe('mine 2');
    expect([s.id, s.mountPath, s.name]).toEqual(['C', C, path.basename(C)]);
    // Next saves: into the copy, normally.
    items[C] = { id: 'C', rev: '2-c', state: 'cached' };
    s.baseRev = '2-c';
    expect(await s.saveLocal(Buffer.from('mine 3'), 'cold')).toEqual({ where: 'mount' });
    expect([fs.readFileSync(P, 'utf8'), fs.readFileSync(C, 'utf8')]).toEqual(['theirs', 'mine 3']);
    setSyncService(null);
  });

  it('our own upload is not a conflict', async () => {
    const dir = tmp();
    const P = path.join(dir, 'Plan.docx');
    fs.writeFileSync(P, 'v1');
    const items: Record<string, Item> = { [P]: { id: 'P', rev: '1-p', state: 'cached' } };
    fake(items);
    const s = new MountStore(P, 'P', '1-p', MIME, noApi);
    await s.saveLocal(Buffer.from('mine 1'), 'cold');
    items[P] = { id: 'P', rev: '2-p', state: 'cached' }; // uploaded by the service
    expect(await s.saveLocal(Buffer.from('mine 2'), 'cold')).toEqual({ where: 'mount' });
    expect(s.baseRev).toBe('2-p');
    expect(md5b64(fs.readFileSync(P))).toBe(md5b64(Buffer.from('mine 2')));
    setSyncService(null);
  });

  it('saved again while it is being sent (its window is closed): sent once the platform has the last save', async () => {
    const P = path.join(tmp(), 'Plan.docx'), items: Record<string, Item> = { [P]: { id: 'P', rev: '1-p', state: 'cached' } };
    fs.writeFileSync(P, 'v1');
    fake(items);
    const api = { meta: async () => ({ ...meta(items[P].rev), md5: md5b64(fs.readFileSync(P)) }) } as unknown as PlatformApi;
    const s = new MountStore(P, 'P', '1-p', MIME, api);
    await s.readOffline();
    items[P].state = 'pending';
    setTimeout(() => void s.saveLocal(Buffer.from('mine 2'), 'cold').then(() => { items[P] = { id: 'P', rev: '2-p', state: 'cached' }; }), 100);
    expect(await s.sendBack(Buffer.from('mine 1'), { baseRev: '1-p', switched: false, cutAt: null, aloneAtCut: null }, 'Claire', () => {})).toEqual({ result: 'uploaded', rev: '2-p' });
    setSyncService(null);
  });

  it('a new revision of the content the edit was made from is not the version of somebody else', async () => {
    const P = path.join(tmp(), 'Plan.docx');
    fs.writeFileSync(P, 'v1');
    const items: Record<string, Item> = { [P]: { id: 'P', rev: '1-p', state: 'cached' } };
    fake(items);
    const open = (baseMd5?: string) => new MountStore(P, 'P', '1-p', MIME, noApi, baseMd5);
    const s = open();
    await s.readOffline();
    items[P] = { id: 'P', rev: '2-p', state: 'cached' }; // given a tag on the platform
    expect(await s.saveLocal(Buffer.from('mine 1'), 'cold')).toEqual({ where: 'mount' });
    items[P] = { id: 'P', rev: '3-p', state: 'cached' }; // sent by the service after a crash of this app
    const recovered = open(s.baseMd5);
    expect(await recovered.saveLocal(Buffer.from('mine 2'), 'cold')).toEqual({ where: 'mount' });
    fs.writeFileSync(P, 'theirs'); items[P] = { id: 'P', rev: '4-p', state: 'cached' };
    expect(await open(recovered.baseMd5).saveLocal(Buffer.from('mine 3'), 'cold')).toMatchObject({ where: 'conflict-copy' });
    expect(fs.readFileSync(P, 'utf8')).toBe('theirs');
    setSyncService(null);
  });

  it('renamed or moved while it is open: the edit goes on there, and nothing comes back at the old place', async () => {
    const dir = tmp(), P = path.join(dir, 'Plan.docx'), Q = path.join(dir, 'Archives', 'Plan final.docx'), R = path.join(dir, 'Plan signé.docx'), told: string[] = [];
    fs.mkdirSync(path.dirname(Q));
    fs.writeFileSync(P, 'v1');
    const items: Record<string, Item> = { [P]: { id: 'P', rev: '1-p', state: 'cached' } };
    fake(items);
    const move = (from: string, to: string, rev: string) => { fs.renameSync(from, to); delete items[from]; items[to] = { id: 'P', rev, state: 'cached' }; };
    const api = { meta: async () => ({ ...meta('4-p'), md5: md5b64(Buffer.from('mine')) }) } as unknown as PlatformApi;
    const s = new MountStore(P, 'P', '1-p', MIME, api);
    s.onChange = was => { if (was.mountPath !== s.mountPath) told.push(s.mountPath); };
    await s.readOffline();
    move(P, Q, '2-p');
    expect((await Promise.all([s.item(), s.item()])).map(i => i?.rev)).toEqual(['2-p', '2-p']);
    expect(await s.saveLocal(Buffer.from('mine'), 'cold')).toEqual({ where: 'mount' });
    expect([s.mountPath, s.name, fs.readFileSync(Q, 'utf8')]).toEqual([Q, 'Plan final.docx', 'mine']);
    // Once more, while the service sends it (network back).
    items[Q].state = 'pending';
    setTimeout(() => move(Q, R, '3-p'), 100);
    expect(await s.sendBack(null, { baseRev: '1-p', switched: false, cutAt: null, aloneAtCut: null }, 'Claire', () => {})).toEqual({ result: 'uploaded', rev: '4-p' });
    expect([told, fs.readdirSync(dir).sort(), fs.readdirSync(path.dirname(Q))]).toEqual([[Q, R], ['Archives', 'Plan signé.docx'], []]);
    setSyncService(null);
  });

  it('another file put under its former name is not taken for the document, and never written over', async () => {
    const dir = tmp(), P = path.join(dir, 'Plan.docx'), Q = path.join(dir, 'Plan final.docx'), text = (p: string) => fs.readFileSync(p, 'utf8');
    fs.writeFileSync(P, 'v1');
    const items: Record<string, Item> = { [P]: { id: 'P', rev: '1-p', state: 'cached' } };
    fake(items);
    const s = new MountStore(P, 'P', '1-p', MIME, noApi);
    await s.readOffline();
    fs.renameSync(P, Q); items[Q] = { ...items[P], state: 'pending' };
    fs.writeFileSync(P, 'other'); items[P] = { id: 'tmp-2', rev: '', state: 'pending' };
    expect(await s.saveLocal(Buffer.from('mine 1'), 'cold')).toEqual({ where: 'mount' });
    expect([s.name, text(Q), text(P)]).toEqual(['Plan final.docx', 'mine 1', 'other']);
    // The same after it was deleted: nowhere else to go on.
    fs.rmSync(Q); items[path.join(dir, '.trash', 'Plan final.docx')] = { ...items[Q], trashed: true };
    fs.writeFileSync(Q, 'other 2'); items[Q] = { id: 'O', rev: '1-o', state: 'cached' };
    const copy = await s.saveLocal(Buffer.from('mine 2'), 'cold') as { where: string; copyPath: string };
    expect([copy.where, text(copy.copyPath), text(Q), s.id]).toEqual(['conflict-copy', 'mine 2', 'other 2', 'P']);
    setSyncService(null);
  });

  it('once our version is in a conflict copy, the next save goes there too, and the network back sends that copy', async () => {
    const P = path.join(tmp(), 'Plan.docx'), items: Record<string, Item> = {}, text = (p: string) => fs.readFileSync(p, 'utf8');
    fake(items);
    const api = { meta: async (id: string) => ({ ...meta('1-c'), md5: md5b64(fs.readFileSync(id)) }) } as unknown as PlatformApi; // (the id of a copy is its path)
    for (const again of [false, true]) {
      fs.writeFileSync(P, 'v1'); items[P] = { id: 'P', rev: '1-p', state: 'cached' };
      const s = new MountStore(P, 'P', '1-p', MIME, api);
      await s.saveLocal(Buffer.from('mine 1'), 'cold');
      fs.writeFileSync(P, 'other'); items[P] = { id: 'O', rev: '1-o', state: 'cached' };
      const saved = await s.saveLocal(Buffer.from('mine 2'), 'cold'), { copyPath } = saved as { copyPath: string };
      expect(saved).toMatchObject({ where: 'conflict-copy', origId: 'P', origPath: P });
      if (again) expect(await s.saveLocal(Buffer.from('mine 3'), 'cold')).toEqual({ ...saved, retargeted: true });
      else s.retarget(copyPath, await mountItem(copyPath));
      expect(await s.sendBack(null, { baseRev: '', switched: false, cutAt: null, aloneAtCut: null }, 'Claire', () => {})).toEqual({ result: 'uploaded', rev: '1-c' });
      expect([text(P), text(copyPath)]).toEqual(['other', again ? 'mine 3' : 'mine 2']);
    }
    setSyncService(null);
  });

  it('deleted while it is open: the next save brings it back under its name, and the window goes on with this new file', async () => {
    const dir = tmp(), P = path.join(dir, 'Plan.docx'), asked: string[] = [], ids: string[] = [];
    fs.writeFileSync(P, 'v1');
    const items: Record<string, Item> = { [P]: { id: 'P', rev: '1-p', state: 'cached' } };
    fake(items);
    const api = { meta: async (id: string) => { asked.push(id); return { ...meta('1-n'), md5: md5b64(fs.readFileSync(P)) }; } } as unknown as PlatformApi;
    const s = new MountStore(P, 'P', '1-p', MIME, api);
    s.onChange = was => { if (was.id !== s.id) ids.push(was.id, s.id); };
    fs.rmSync(P); delete items[P]; items[path.join(dir, '.trash', 'Plan.docx')] = { id: 'P', rev: '2-p', state: 'cached', trashed: true };
    expect(await s.saveLocal(Buffer.from('mine'), 'cold')).toEqual({ where: 'mount' });
    expect([s.mountPath, fs.readFileSync(P, 'utf8')]).toEqual([P, 'mine']);
    items[P] = { id: 'tmp-3', rev: '', state: 'pending' };
    setTimeout(() => { items[P] = { id: 'N', rev: '1-n', state: 'cached' }; }, 100);
    expect(await s.sendBack(null, { baseRev: '1-p', switched: false, cutAt: null, aloneAtCut: null }, 'Claire', () => {})).toEqual({ result: 'uploaded', rev: '1-n' });
    expect([asked, ids, s.baseRev]).toEqual([['N'], ['P', 'tmp-3', 'tmp-3', 'N'], '1-n']);
    setSyncService(null);
  });

  it('a document made here is asked to the platform once it is sent, under the id it got there', async () => {
    const P = path.join(tmp(), 'Nouveau.docx'), asked: string[] = [], sent: string[][] = [];
    fs.writeFileSync(P, 'new');
    const items: Record<string, Item> = { [P]: { id: 'tmp-1', rev: '', state: 'pending' } };
    fake(items);
    const api = { meta: async (id: string) => { asked.push(id); return { ...meta('1-n'), md5: md5b64(fs.readFileSync(P)) }; } } as unknown as PlatformApi;
    const open = () => { const s = new MountStore(P, 'tmp-1', '', MIME, api, md5b64(Buffer.from('new'))); s.onChange = was => sent.push([was.id, s.id]); return s; };
    const a = open(), b = open();
    setTimeout(() => { items[P] = { id: 'N', rev: '1-n', state: 'cached' }; }, 100);
    expect(await a.readyForOnline(() => {})).toBe(true); // opened with the network
    expect(await b.waitServiceUpload(() => {})).toEqual({ result: 'uploaded', rev: '1-n' }); // opened without, network back
    expect([a.id, b.id, asked, sent]).toEqual(['N', 'N', ['N'], [['tmp-1', 'N'], ['tmp-1', 'N']]]);
    // Changed by somebody else since: never written over, though no save of this window had a revision yet.
    const c = new MountStore(P, 'N', '', MIME, api, a.baseMd5);
    fs.writeFileSync(P, 'theirs'); items[P] = { id: 'N', rev: '2-n', state: 'cached' };
    for (const s of [a, c]) expect(await s.saveLocal(Buffer.from('mine'), 'cold')).toMatchObject({ where: 'conflict-copy' });
    expect(fs.readFileSync(P, 'utf8')).toBe('theirs');
    setSyncService(null);
  });

  it('its name was taken on the platform: the window goes on with our document, not with the other one', async () => {
    const dir = tmp(), P = path.join(dir, 'Note.docx'), C = path.join(dir, conflictName('Note.docx', 'Claire')), text = (p: string) => fs.readFileSync(p, 'utf8');
    fs.writeFileSync(P, 'new');
    const items: Record<string, Item> = { [P]: { id: 'tmp-1', rev: '', state: 'pending' } };
    fake(items);
    const open = () => new MountStore(P, 'tmp-1', '', MIME, noApi), seen = open(), missed = open(), unsaved = open();
    for (const s of [seen, missed, unsaved]) { await s.readOffline(); expect(await s.saveLocal(Buffer.from('mine 1'), 'cold')).toEqual({ where: 'mount' }); }
    // The service gives our file another name, and the file of the platform comes here; it sends ours a moment later.
    fs.renameSync(P, C); items[C] = items[P];
    fs.writeFileSync(P, 'theirs'); items[P] = { id: 'O', rev: '1-o', state: 'cached' };
    expect([(await seen.item())?.id, seen.mountPath]).toEqual(['tmp-1', C]);
    items[C] = { id: 'N', rev: '1-n', state: 'cached' };
    expect([(await seen.item())?.id, seen.id, seen.mountPath]).toEqual(['N', 'N', C]);
    expect(await missed.sendBack(null, { baseRev: '', switched: false, cutAt: null, aloneAtCut: null }, 'Claire', () => {})).toEqual({ result: 'conflict', copyName: path.basename(C), copyPath: C });
    expect(await unsaved.saveLocal(Buffer.from('mine 2'), 'cold')).toMatchObject({ where: 'conflict-copy', retargeted: true, copyPath: C });
    expect([missed.id, unsaved.id, text(P), text(C), fs.readdirSync(dir).length]).toEqual(['tmp-1', 'N', 'theirs', 'mine 2', 2]);
    setSyncService(null);
  });

  it('after an online → local switch, a document deleted meanwhile does not take the place of another one', async () => {
    const dir = tmp(), P = path.join(dir, 'Plan.docx'), ctx = { baseRev: '1-p', switched: true, cutAt: 0, aloneAtCut: true };
    fs.writeFileSync(P, 'other');
    fake({ [P]: { id: 'O', rev: '1-o', state: 'cached' } });
    const api = { meta: async () => meta('1-p'), download: async () => new Uint8Array() } as unknown as PlatformApi;
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2027, 0, 2, 12) });
    const clock = setInterval(() => vi.setSystemTime(Date.now() + 30_000), 50); // (it waits a minute for the document)
    try {
      const s = new MountStore(P, 'P', '1-p', MIME, api, md5b64(Buffer.from('v1')));
      expect(await s.sendBack(Buffer.from('mine'), ctx, 'Claire', () => {})).toMatchObject({ result: 'conflict', copyName: conflictName('Plan.docx', 'Claire') });
      expect(fs.readFileSync(P, 'utf8')).toBe('other');
    } finally { clearInterval(clock); vi.useRealTimers(); setSyncService(null); }
  });

  it('once the window edits our conflict copy, a late answer about the original does not bring it back there', async () => {
    const C = '/m/Plan (conflit Claire 2027-01-02).docx', open = () => new MountStore('/m/Plan.docx', 'P', '1-p', MIME, noApi);
    const copy = { id: 'tmp-1', rev: '', state: 'pending' }, items: Record<string, Item> = { '/m/Plan.docx': { id: 'P', rev: '1-p', state: 'cached' } };
    fake(items);
    const a = open(), b = open();
    b.retarget(C, null); // the service does not know it yet
    expect([await b.item(), b.mountPath]).toEqual([null, C]);
    items[C] = copy;
    const asked = a.item();
    a.retarget(C, copy); // while the original is being asked for
    expect([(await asked)?.id, a.id]).toEqual(['tmp-1', 'tmp-1']);
    setSyncService(null);
  });

  it('F.1: a document without a file in the Twake Drive folder is never opened offline (the editor uploads only after a switch)', async () => {
    const s = new ApiStore(meta('1-a'), noApi);
    await expect(s.readOffline()).rejects.toMatchObject({ code: 'ONLINE_ONLY' });
    expect(await s.saveLocal()).toEqual({ where: 'journal' }); // after a switch: journal only, sent at the return
  });
});
