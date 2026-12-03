import { randomBytes } from 'node:crypto';
import { exportJWK, generateKeyPair } from 'jose';

/**
 * Erzeugt alle Server-Geheimnisse für apps/api/.env:
 *   pnpm --filter @nexus/api keys:generate
 *
 * In Produktion gehören diese Werte in einen Secret-Store (Docker/K8s),
 * niemals ins Repository.
 */
const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
const [privateJwk, publicJwk] = await Promise.all([
  exportJWK(privateKey),
  exportJWK(publicKey),
]);
const secretsKey = randomBytes(32).toString('base64');

const lines = [
  '# ── In apps/api/.env eintragen (nur Entwicklung: Datei ist .gitignored) ──',
  `JWT_PRIVATE_KEY_JWK='${JSON.stringify(privateJwk)}'`,
  `JWT_PUBLIC_KEY_JWK='${JSON.stringify(publicJwk)}'`,
  `SECRETS_ENCRYPTION_KEY=${secretsKey}`,
  '',
  '# Optional: starke Dev-Passwörter für Postgres/Redis überschreiben.',
];

console.log(lines.join('\n'));
