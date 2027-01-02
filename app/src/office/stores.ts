// Where a document comes from and goes back to. ONE uploader per document, never two:
//
//   MountStore (file in the Drive mount, Linux FUSE): the SYNC SERVICE is the only uploader.
//     - online editing: the editor never writes the file; the Document Server saves to the platform and the
//       sync service pulls the new versions into the mount (md5 check: nothing is sent back).
//     - opened offline ("cold"): every save is written into the mount; the sync service uploads it with If-Match
//       on the revision it was based on, and makes the conflict copy itself if the server changed meanwhile.
//       Before each write the editor looks for its document (item()): the file that has its id, wherever it is now,
//       or else the one at its place if it has the content the edit was made from. It writes there if the mount still
//       holds the revision it opened: if the service pulled a newer server version meanwhile, writing would silently
//       replace it, so the editor writes a conflict copy next to it instead. Same for another file at that place.
//     - after an online → local switch: saves stay in the journal (NOT in the mount) until the network is back:
//       writing earlier would race the final save of our own OnlyOffice session (D2 bis) and make a false
//       conflict. Back online: heuristic.ts decides; no divergence → the editor waits until the mount holds the
//       platform's current revision (the session's final save, pulled by the service), then writes the file
//       (the service uploads it, If-Match = that revision); divergence → the editor creates the conflict copy
//       as a NEW file in the mount (the service uploads it), and the original is left untouched.
//     - edit lock (twake-sync edit.begin/end, taken by the session for local editing of a cold-opened file): the
//       service never replaces the file under the editor; a server change meanwhile gives, at our next save, the
//       service's conflict copy of OUR version (the original keeps the server version), and the editor goes on in
//       that copy (saveLocal "retargeted") instead of writing over the server version.
//   ApiStore (no file in the Twake Drive folder of this computer: macOS before its integration, service stopped):
//     the editor uploads itself (PUT If-Match / POST conflict copy), and ONLY after an online → local switch
//     (F.1, Ben 2026-12-15): such a document is never opened offline (readOffline refuses).
import fs from 'node:fs';
import path from 'node:path';
import type { OfficeExt } from './engine';
import { settleAndClassify } from './heuristic';
import type { ReturnContext } from './heuristic';
import { findItem, keepFresh, mountItem, waitFor, writeInMount } from './mount';
import type { MountItem } from './mount';
import { conflictName, HttpError, md5b64 } from './platform';
import type { FileMeta, PlatformApi } from './platform';

export type SendBackResult = { result: 'uploaded'; rev: string } | { result: 'conflict'; copyName: string; copyPath?: string; copyId?: string };
/** `retargeted`: the save went into OUR conflict copy (made by the service from a previous save, the original now
 *  holds the server version; or by the editor); the store now designates that copy. `origId`/`origPath`: the original. */
export type SaveResult = { where: 'mount' | 'journal' }
  | { where: 'conflict-copy'; copyName: string; copyPath: string; retargeted?: boolean; origId: string; origPath: string };

export interface DocumentStore {
  readonly kind: 'mount' | 'api';
  readonly id: string;
  readonly name: string;
  readonly ext: OfficeExt;
  readonly mime: string;
  readonly mountPath?: string;
  /** Revision the local content is based on (cold open). */
  baseRev: string;
  /** Mount: the content the edits are made from, the last one read or written there. */
  baseMd5?: string;
  /** Content to open offline, and when it was last saved. */
  readOffline(opts?: { offline?: boolean }): Promise<{ bytes: Uint8Array; rev: string; savedAt: Date | null }>;
  /** Called when opened online: remember the content as the offline fallback (ApiStore only). */
  rememberOnline?(bytes: Uint8Array, meta: FileMeta): Promise<void>;
  /** Save in local mode (Ctrl+S, close). */
  saveLocal(bytes: Uint8Array, origin: 'cold' | 'switched'): Promise<SaveResult>;
  /** Network back: send the local version back (`null`: unchanged since the last saveLocal, already handed over). */
  sendBack(bytes: Uint8Array | null, ctx: ReturnContext, who: string, log: (e: string, d?: Record<string, unknown>) => void): Promise<SendBackResult>;
  /** Before opening online: is the server version the one to edit? (mount: no local change waiting to be sent) */
  readyForOnline?(log: (e: string, d?: Record<string, unknown>) => void): Promise<boolean>;
  /** Mount: ask the service to keep the cached content fresh (document edited recently, content in the cache). */
  keepFresh?(log: (e: string, d?: Record<string, unknown>) => void): Promise<void>;
}

const BUSY = ['pending', 'syncing'];
/** A file made on this computer has an id of its own until it is sent. */
const isTempId = (id: string) => id.startsWith('tmp-');
/** The platform does not have the file as it is here, or not at all. */
const toSend = (i: MountItem) => BUSY.includes(i.state) || isTempId(i.id);

export class MountStore implements DocumentStore {
  readonly kind = 'mount' as const;
  name: string;
  readonly ext: OfficeExt;
  /** md5 of the last content WE wrote into the mount (to tell our own upload from a pulled server change). */
  private lastWritten: string | null = null;
  /** `id` is the one of the document. Not for a conflict copy the service does not know yet: it is still the one of the
   *  original, which must not be looked for. */
  private idKnown = true;
  /** The document has another id, name or place (`was`: the former ones), or another content. */
  onChange?: (was: { id: string; mountPath: string }) => void;

  constructor(public mountPath: string, public id: string, public baseRev: string, readonly mime: string, private readonly api: PlatformApi, public baseMd5?: string) {
    this.name = path.basename(mountPath);
    this.ext = path.extname(mountPath).slice(1).toLowerCase() as OfficeExt;
  }

  /** The document in the mount, null when it is not there. From then on, `id`, `mountPath` and `name` are the ones it
   *  has now. Another file may be at its path: it is the document if it has the same id, or else the same content. */
  async item(): Promise<MountItem | null> {
    const p = this.mountPath, here = await mountItem(p);
    if (p === this.mountPath && here?.id === this.id) return here;
    const found = this.idKnown ? await findItem(this.id) : null; // renamed or moved, here or on the platform
    if (p !== this.mountPath) return this.item(); // (another call found it, or the store went on to our conflict copy)
    if (found) return this.follow(found.path, found.item);
    // A file made here gets its id when it is sent, and one saved after it was deleted is a new file.
    return here?.md5 && here.md5 === this.baseMd5 ? this.follow(p, here) : null;
  }

  private follow(p: string, it: MountItem) {
    const was = { id: this.id, mountPath: this.mountPath };
    if (it.id !== this.id) this.baseRev = it.rev;
    this.id = it.id; this.mountPath = p; this.name = path.basename(p); this.idKnown = true;
    this.onChange?.(was);
    return it;
  }

  /** From now on this store designates another file of the mount (our conflict copy). `it`: null when the service does
   *  not know it yet. */
  retarget(p: string, it: MountItem | null) {
    if (it) { this.follow(p, it); return; }
    this.mountPath = p; this.name = path.basename(p); this.baseRev = ''; this.idKnown = false;
  }

  async keepFresh(log: (e: string, d?: Record<string, unknown>) => void) {
    const it = await this.item();
    // Only a document whose content is on this device: the others keep the normal cache rules.
    if (it && ['cached', 'pinned', 'pending', 'syncing'].includes(it.state)) await keepFresh(it.id, log);
  }

  /** Waits until a file written in the mount has been uploaded by the service (server id), best effort. */
  async uploaded(p: string, timeoutMs = 120000): Promise<MountItem | null> {
    try { return await waitFor(() => mountItem(p), i => !!i && !toSend(i), timeoutMs, 1000); }
    catch { return mountItem(p); }
  }

  /** The service's conflict copy of OUR content (`md5`), next to the original, if any. */
  private async findCopyWith(md5: string): Promise<string | null> {
    const dir = path.dirname(this.mountPath), stem = this.name.replace(/\.[^.]+$/, '');
    for (const n of fs.readdirSync(dir).filter(x => x.startsWith(`${stem} (conflit `))) {
      const p = path.join(dir, n);
      // Our copy is on this device; never download the others' copies to compare them (Windows: reading a
      // placeholder hydrates it, and offline that waits for the network timeout).
      if ((await mountItem(p))?.available === false) continue;
      try { if (md5b64(new Uint8Array(fs.readFileSync(p))) === md5) return p; } catch { /* not available */ }
    }
    return null;
  }

  async readOffline(opts: { offline?: boolean } = {}) {
    // Offline and not on this device: say so at once (Windows would wait for the network timeout before refusing).
    if (opts.offline && (await this.item())?.available === false) throw Object.assign(new Error('not available offline'), { code: 'EIO' });
    const bytes = await fs.promises.readFile(this.mountPath); // EIO if never downloaded (not available offline)
    this.baseMd5 = md5b64(bytes);
    const it = await this.item();
    if (it) this.baseRev = it.rev;
    return { bytes: new Uint8Array(bytes), rev: this.baseRev, savedAt: fs.statSync(this.mountPath).mtime };
  }

  async readyForOnline(log: (e: string, d?: Record<string, unknown>) => void) {
    try { await waitFor(() => this.item(), i => (i ? !toSend(i) : !isTempId(this.id)), 15000); return true; }
    catch { log('mount-still-pending', { path: this.mountPath }); return false; }
  }

  private async freeConflictPath(who: string) {
    const dir = path.dirname(this.mountPath);
    for (let n = 1; n < 50; n++) {
      const p = path.join(dir, conflictName(this.name, who, new Date(), n));
      if (!fs.existsSync(p)) return p;
    }
    throw new Error('aucun nom libre pour la copie de conflit');
  }

  /** Keeps our version in a new file next to the original. The service uploads it, and the window goes on with it. */
  private async writeConflictCopy(bytes: Uint8Array, who: string, log: (e: string, d?: Record<string, unknown>) => void) {
    const p = await this.freeConflictPath(who);
    await writeInMount(p, bytes);
    this.baseMd5 = this.lastWritten = md5b64(bytes);
    log('mount-conflict-copy', { path: p, bytes: bytes.length });
    return p;
  }

  /** md5 of the file at its path, null when there is none. */
  private async current(): Promise<string | null> {
    try { return md5b64(new Uint8Array(await fs.promises.readFile(this.mountPath))); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  }

  /** Puts our version in the document. */
  private async write(bytes: Uint8Array) {
    await writeInMount(this.mountPath, bytes);
    this.baseMd5 = this.lastWritten = md5b64(bytes);
    this.onChange?.({ id: this.id, mountPath: this.mountPath });
  }

  async saveLocal(bytes: Uint8Array, origin: 'cold' | 'switched'): Promise<SaveResult> {
    if (origin === 'switched') return { where: 'journal' };
    const it = await this.item();
    // Another revision there, or not the document (none, or another file): never written over without a look.
    if (!it || (it.rev !== this.baseRev && !BUSY.includes(it.state))) {
      const current = await this.current();
      if (current === null || current === this.baseMd5) this.baseRev = it?.rev ?? ''; // our previous save, uploaded meanwhile, or a tag set on the platform
      else if (current !== md5b64(bytes)) {
        const orig = { origId: this.id, origPath: this.mountPath };
        // Our previous save met a server change (edit lock: the service held it back, then made the conflict copy
        // of OUR version when we saved): we keep editing our version, i.e. that copy, never the original.
        const ours = this.lastWritten ? await this.findCopyWith(this.lastWritten) : null;
        if (ours) {
          this.retarget(ours, await mountItem(ours));
          await this.write(bytes);
          return { where: 'conflict-copy', copyName: this.name, copyPath: ours, retargeted: true, ...orig };
        }
        // The service pulled a newer server version into the mount while we edited: never overwrite it.
        const c = await this.writeConflictCopy(bytes, '', () => {});
        return { where: 'conflict-copy', copyName: path.basename(c), copyPath: c, ...orig };
      }
    }
    await this.write(bytes);
    return { where: 'mount' };
  }

  async sendBack(bytes: Uint8Array | null, ctx: ReturnContext, who: string, log: (e: string, d?: Record<string, unknown>) => void): Promise<SendBackResult> {
    if (!ctx.switched) {
      // Opened offline: the content is already in the mount (each save); write the last state if it changed, then
      // let the service upload it (it handles a server change itself, with a conflict copy).
      if (bytes) {
        const s = await this.saveLocal(bytes, 'cold');
        if (s.where === 'conflict-copy') return { result: 'conflict', copyName: s.copyName, copyPath: s.copyPath };
      }
      return this.waitServiceUpload(log);
    }
    if (!bytes) throw new Error('aucun contenu à envoyer');
    const d = await settleAndClassify(ctx, {
      meta: () => this.api.meta(this.id),
      forceSaveRead: async () => { await this.api.download(this.id); },
      log,
    });
    const conflict = async () => {
      const c = await this.writeConflictCopy(bytes, who, log);
      return { result: 'conflict' as const, copyName: path.basename(c), copyPath: c };
    };
    if (d.change === 'modified-by-others') {
      await this.item(); // the copy goes next to it, under its present name
      return conflict();
    }
    // Our own session's final save (or nothing) is the current version: wait for the service to pull it into the
    // mount, so that our write is based on it (If-Match = current revision).
    try {
      await waitFor(() => this.item(), i => !!i && i.rev === d.current.rev, 60000, 500);
    } catch { log('mount-behind-server', { want: d.current.rev }); /* written anyway: the service will see a 412 → conflict copy, nothing lost */ }
    if (!(await this.item()) && await mountItem(this.mountPath)) return conflict(); // it was deleted, and another file has its name
    this.baseRev = d.current.rev;
    await this.write(bytes);
    log('mount-written', { path: this.mountPath, bytes: bytes.length, base: d.current.rev });
    return this.waitServiceUpload(log);
  }

  /** Waits until the sync service has uploaded what we wrote (or turned it into a conflict copy). */
  async waitServiceUpload(log: (e: string, d?: Record<string, unknown>) => void): Promise<SendBackResult> {
    const there = this.lastWritten ?? md5b64(new Uint8Array(await fs.promises.readFile(this.mountPath)));
    const ours = () => this.lastWritten ?? there; // (it may be saved again meanwhile)
    const t0 = Date.now();
    // The service kept our content in a conflict copy (server changed meanwhile): it appears next to the original.
    const newCopy = async () => {
      const withOurs = await this.findCopyWith(ours());
      if (withOurs) return withOurs;
      const dir = path.dirname(this.mountPath), stem = this.name.replace(/\.[^.]+$/, '');
      return fs.readdirSync(dir).filter(n => n.startsWith(`${stem} (conflit `)).map(n => path.join(dir, n))
        .map(p => ({ p, t: fs.statSync(p).mtimeMs })).filter(c => c.t >= t0 - 120000).sort((a, b) => b.t - a.t)[0]?.p;
    };
    const conflict = (copyPath: string) => {
      log('mount-upload-conflict', { copy: path.basename(copyPath), ms: Date.now() - t0 });
      return { result: 'conflict' as const, copyName: path.basename(copyPath), copyPath };
    };
    while (Date.now() - t0 < 300000) {
      const it = await this.item();
      if (!it) {
        // A document made here, whose name was taken on the platform: the service gave it another one and has sent it.
        const copy = await this.findCopyWith(ours()).catch(() => null);
        if (copy) return conflict(copy);
      } else if (!toSend(it)) {
        try {
          const meta = await this.api.meta(this.id);
          if (meta.md5 === ours()) {
            log('mount-upload-done', { state: it.state, rev: meta.rev, ms: Date.now() - t0 });
            this.baseRev = meta.rev;
            return { result: 'uploaded', rev: meta.rev };
          }
        } catch (e) { log('meta-failed', { error: String(e) }); }
        const copy = it.state === 'conflict' || Date.now() - t0 > 5000 ? await newCopy() : undefined;
        if (copy) return conflict(copy);
      }
      await new Promise(r => setTimeout(r, 1000));
    }
    throw new Error('le service de synchronisation n\'a pas envoyé le document en 5 min');
  }
}

export class ApiStore implements DocumentStore {
  readonly kind = 'api' as const;
  readonly ext: OfficeExt;
  private meta: FileMeta;

  constructor(meta: FileMeta, private readonly api: PlatformApi) {
    this.meta = meta;
    this.ext = path.extname(meta.name).slice(1).toLowerCase() as OfficeExt;
  }
  get id() { return this.meta.id; }
  get name() { return this.meta.name; }
  get mime() { return this.meta.mime; }
  get baseRev() { return this.meta.rev; }
  set baseRev(r: string) { this.meta = { ...this.meta, rev: r }; }

  async rememberOnline(_bytes: Uint8Array, meta: FileMeta) { this.meta = meta; }

  /** F.1 (Ben, 2026-12-15): the editor uploads itself ONLY after an online → local switch (the document comes from
   *  the online editor's memory, journal for crash safety). A document without a file in the Twake Drive folder of
   *  this computer is never opened offline: no private copy to edit, no second uploader. */
  async readOffline(): Promise<never> {
    throw Object.assign(new Error('ce document n\'est pas dans le dossier Twake Drive de cet ordinateur : il ne s\'ouvre qu\'en ligne (édition collaborative). Reconnectez-vous pour l\'ouvrir'), { code: 'ONLINE_ONLY' });
  }

  async saveLocal(): Promise<SaveResult> { return { where: 'journal' }; }

  async sendBack(bytes: Uint8Array | null, ctx: ReturnContext, who: string, log: (e: string, d?: Record<string, unknown>) => void): Promise<SendBackResult> {
    if (!bytes) throw new Error('aucun contenu à envoyer');
    const d = await settleAndClassify(ctx, { meta: () => this.api.meta(this.id), forceSaveRead: async () => { await this.api.download(this.id); }, log });
    if (d.change !== 'modified-by-others') {
      try {
        const rev = await this.api.put(this.id, bytes, d.uploadBase, this.mime);
        this.meta = { ...d.current, rev, md5: md5b64(bytes) };
        await this.rememberOnline(bytes, this.meta);
        return { result: 'uploaded', rev };
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 412)) throw e;
        log('put-412', {});
      }
    }
    for (let n = 1; n < 50; n++) {
      const name = conflictName(d.current.name, who, new Date(), n);
      try {
        const m = await this.api.create(d.current.dirId, name, bytes, this.mime);
        log('api-conflict-copy', { name });
        return { result: 'conflict', copyName: name, copyId: m.id };
      } catch (e) { if (!(e instanceof HttpError && e.status === 409)) throw e; }
    }
    throw new Error('aucun nom libre pour la copie de conflit');
  }
}
