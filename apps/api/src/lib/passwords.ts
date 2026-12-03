import {
  hash as argonHash,
  parseOptions as argonParseOptions,
  verify as argonVerify,
  type Algorithm,
} from '@node-rs/argon2';

/**
 * @node-rs/argon2 deklariert `Algorithm` als ambient const enum; ein Zugriff
 * auf die Member ist mit `verbatimModuleSyntax` verboten. Der ABI-Wert von
 * Argon2id ist stabil 2 (siehe index.d.ts) — daher als typgeprüftes Literal.
 */
const ARGON2ID: Algorithm = 2;

export interface Argon2Params {
  memoryKib: number;
  timeCost: number;
  parallelism: number;
}

export const DEFAULT_ARGON2: Argon2Params = {
  memoryKib: 65536,
  timeCost: 3,
  parallelism: 2,
};

export async function hashPassword(
  password: string,
  params: Argon2Params = DEFAULT_ARGON2,
): Promise<string> {
  return argonHash(password, {
    algorithm: ARGON2ID,
    memoryCost: params.memoryKib,
    timeCost: params.timeCost,
    parallelism: params.parallelism,
  });
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  // Nur ein formal ungültiger Hash gilt als Nicht-Treffer (false).
  if (!isArgon2Hash(passwordHash)) return false;
  // Echte Argon2-/Ressourcen-/Laufzeitfehler NICHT verschlucken: der Aufrufer
  // übersetzt sie in einen 500er, statt sie wie ein falsches Passwort/Code
  // aussehen zu lassen (sonst sieht ein Serverproblem wie ein Nutzerfehler aus).
  return argonVerify(passwordHash, password);
}

/** Prüft nur das PHC-Format (ohne teure Verifikation). */
function isArgon2Hash(value: string): boolean {
  if (!value.startsWith('$argon2')) return false;
  try {
    argonParseOptions(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Argon2-Hash eines beliebigen Geheimnisses (z. B. Recovery-Code).
 * Bewusst schwächere Parameter als bei Passwörtern: Der Wert hat volle
 * Entropie und der Vergleich passiert inline während eines Logins.
 */
export async function hashSecret(value: string, params?: Argon2Params): Promise<string> {
  return hashPassword(value, params ?? { memoryKib: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifySecret(secretHash: string, value: string): Promise<boolean> {
  return verifyPassword(secretHash, value);
}

const COMMON_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  'passwort',
  'passwort123',
  '1234567890',
  '12345678901',
  '123456789012',
  'qwertyuiop',
  'qwertzuiop',
  'letmein123',
  'iloveyou11',
  'adminadmin',
  'willkommen',
  'schalke04',
  'sommer2024',
  'sommer2025',
  'nexusnexus',
]);

export interface PasswordPolicyResult {
  ok: boolean;
  reason?: string;
}

/**
 * NIST-orientierte Policy: Länge statt Kompositionsregeln, plus kleine
 * Blockliste und Kontextprüfung (Handle-Bestandteil).
 */
export function checkPasswordPolicy(
  password: string,
  context: { handle?: string; displayName?: string } = {},
): PasswordPolicyResult {
  if (password.length < 10) {
    return { ok: false, reason: 'Passwort muss mindestens 10 Zeichen haben.' };
  }
  if (Buffer.byteLength(password, 'utf8') > 512) {
    return { ok: false, reason: 'Passwort ist zu lang.' };
  }
  const normalized = password.toLowerCase().replace(/\s+/g, '');
  if (COMMON_PASSWORDS.has(normalized)) {
    return { ok: false, reason: 'Dieses Passwort ist zu verbreitet.' };
  }
  const contextValues = [context.handle, context.displayName]
    .filter((v): v is string => Boolean(v && v.length >= 3))
    .map((v) => v.toLowerCase());
  for (const value of contextValues) {
    if (normalized.includes(value.replace(/\s+/g, ''))) {
      return { ok: false, reason: 'Passwort darf den Namen oder Handle nicht enthalten.' };
    }
  }
  return { ok: true };
}
