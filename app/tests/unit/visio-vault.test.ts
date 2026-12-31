// The file that keeps the sign-in of Visio, encrypted by the system's vault (simulated here).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileVault } from '../../src/visio/vault';
import type { Safe } from '../../src/visio/vault';

const KEPT = { site: 'https://meet.example.org', refreshToken: 'renew-1' };
let dir = '', file = '';
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visio-vault-')); file = path.join(dir, 'account', 'visio-signin.bin'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const flip = (b: Buffer) => Buffer.from(b.map(x => x ^ 0x5a));
const safe = (o: { available?: boolean; backend?: string } = {}): Safe => ({
  isAsyncEncryptionAvailable: async () => o.available ?? true,
  encryptStringAsync: async s => flip(Buffer.from(s)),
  decryptStringAsync: async b => { const result = flip(b).toString(); if (!result.startsWith('{')) throw new Error('cannot decrypt'); return { result, shouldReEncrypt: false }; },
  ...(o.backend ? { getSelectedStorageBackend: () => o.backend as 'basic_text' } : {}),
});

describe('the vault of Visio', () => {
  it('gives back what it was given, which cannot be read in its file, only the user may open', async () => {
    const v = fileVault(file, safe());
    await v.save(KEPT);
    expect(await v.load()).toEqual(KEPT);
    expect(fs.readFileSync(file, 'latin1')).not.toContain('renew-1');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['visio-signin.bin']);
  });
  it('is empty at first, and once emptied', async () => {
    const v = fileVault(file, safe());
    expect(await v.load()).toBeNull();
    await v.clear();
    await v.save(KEPT);
    await v.clear();
    expect(await v.load()).toBeNull();
  });
  it('emptied after a writing that was cut short: nothing of it stays', async () => {
    const v = fileVault(file, safe());
    await v.save(KEPT);
    fs.writeFileSync(`${file}.new`, 'half');
    await v.clear();
    expect(fs.readdirSync(path.dirname(file))).toEqual([]);
  });
  it('emptied while it is being written: nothing comes back', async () => {
    const v = fileVault(file, safe()), saved = v.save(KEPT);
    await v.clear();
    await saved;
    expect(await v.load()).toBeNull();
  });
  it.each([['without a keyring', { backend: 'basic_text' }], ['when the vault does not answer', { available: false }]])('writes nothing %s', async (_, o) => {
    await expect(fileVault(file, safe(o)).save(KEPT)).rejects.toThrow('no vault');
    expect(fs.existsSync(file)).toBe(false);
  });
  it('a file of another computer: refused, not taken for a sign-in', async () => {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, 'xxxx');
    await expect(fileVault(file, safe()).load()).rejects.toThrow();
  });
});
