// Where the sign-in of Visio is kept (ADR 040): a file of the account that the system's vault encrypts. The sync service
// has no use for it, which is why it does not go with the token of the device (ADR 015).
import fs from 'node:fs';
import path from 'node:path';
import type { KeptSignin, Vault } from './signin';

/** What is used of Electron's `safeStorage`. */
export type Safe = Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'> & Partial<Pick<Electron.SafeStorage, 'getSelectedStorageBackend'>>;

export function fileVault(file: string, safe: Safe): Vault {
  let writing: Promise<unknown> = Promise.resolve();
  /** One after the other: what is emptied while it is being written must not come back. */
  const inTurn = (write: () => Promise<void>): Promise<void> => {
    const done = writing.then(write);
    writing = done.catch(() => { /* told to who asked */ });
    return done;
  };
  return {
    async load() {
      if (!fs.existsSync(file)) return null;
      const { result } = await safe.decryptStringAsync(await fs.promises.readFile(file));
      return JSON.parse(result) as KeptSignin;
    },
    save: k => inTurn(async () => {
      // Linux without a keyring: Chromium would encrypt with a password that everybody knows.
      if (safe.getSelectedStorageBackend?.() === 'basic_text' || !await safe.isAsyncEncryptionAvailable()) throw new Error('no vault on this computer');
      const encrypted = await safe.encryptStringAsync(JSON.stringify(k));
      await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      // Whole or not at all: the token it replaces no longer works.
      await fs.promises.writeFile(`${file}.new`, encrypted, { mode: 0o600 });
      await fs.promises.rename(`${file}.new`, file);
    }),
    clear: () => inTurn(async () => { for (const f of [file, `${file}.new`]) await fs.promises.rm(f, { force: true }); }),
  };
}
