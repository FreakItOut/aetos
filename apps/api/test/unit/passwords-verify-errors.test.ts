import { describe, expect, it, vi } from 'vitest';
import type * as Argon2 from '@node-rs/argon2';

// `verify` wird kontrollierbar gemacht, `hash`/`parseOptions` bleiben echt.
const { verifyMock } = vi.hoisted(() => ({ verifyMock: vi.fn() }));

vi.mock('@node-rs/argon2', async (importOriginal) => {
  const actual = await importOriginal<typeof Argon2>();
  return {
    ...actual,
    verify: (...args: Parameters<typeof actual.verify>) => verifyMock(...args),
  };
});

import { hashPassword, verifyPassword, verifySecret } from '../../src/lib/passwords';

const FAST_ARGON = { memoryKib: 8192, timeCost: 1, parallelism: 1 };

/**
 * `verifyPassword` darf echte Argon2-/Ressourcenfehler NICHT zu `false`
 * verschlucken — nur ein formal ungültiges Hash-Format ergibt `false`.
 */
describe('verifyPassword: Fehlerbehandlung', () => {
  it('liefert false für formal ungültige Hashes, ohne Argon2 zu bemühen', async () => {
    verifyMock.mockClear();
    await expect(verifyPassword('kein-argon2-hash', 'egal')).resolves.toBe(false);
    await expect(verifyPassword('', 'egal')).resolves.toBe(false);
    await expect(verifyPassword('$argon2id$', 'egal')).resolves.toBe(false);
    expect(verifyMock).not.toHaveBeenCalled();
  });

  it('delegiert gültige Hashes an Argon2 (korrekt/falsch)', async () => {
    const hash = await hashPassword('korrekt-pferd-batterie', FAST_ARGON);

    verifyMock.mockResolvedValueOnce(true);
    await expect(verifyPassword(hash, 'korrekt-pferd-batterie')).resolves.toBe(true);
    expect(verifyMock).toHaveBeenCalledTimes(1);

    verifyMock.mockResolvedValueOnce(false);
    await expect(verifyPassword(hash, 'falsch')).resolves.toBe(false);
  });

  it('macht einen echten Verifikationsfehler sichtbar (wirft statt false)', async () => {
    const hash = await hashPassword('korrekt-pferd-batterie', FAST_ARGON);

    verifyMock.mockRejectedValueOnce(new Error('argon2: out of memory'));
    await expect(verifyPassword(hash, 'korrekt-pferd-batterie')).rejects.toThrow('out of memory');

    // Auch der Recovery-Code-Pfad nutzt verifyPassword → Fehler nicht verschlucken.
    verifyMock.mockRejectedValueOnce(new Error('argon2: internal'));
    await expect(verifySecret(hash, 'ABCD-EFGH')).rejects.toThrow('argon2: internal');
  });
});
