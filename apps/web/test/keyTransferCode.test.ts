import { describe, expect, it } from 'vitest';
import {
  TRANSFER_SECRET_LENGTH,
  buildTransferCode,
  generateTransferSecret,
  parseTransferCode,
} from '../src/e2ee/transferCode';

const ID = '11111111-1111-4111-8111-111111111111';
const SECRET = '0123456789abcdef0123456789abcdef';

describe('Transfer-Code', () => {
  it('erzeugt ein 32-Zeichen-Geheimnis aus 16 Zufallsbytes', () => {
    const secret = generateTransferSecret((bytes) => bytes.fill(0xab));
    expect(secret).toHaveLength(TRANSFER_SECRET_LENGTH);
    expect(secret).toBe('ab'.repeat(16));
    expect(secret).toMatch(/^[0-9a-f]{32}$/);
  });

  it('baut und parst einen gültigen Code', () => {
    const code = buildTransferCode(ID, SECRET);
    expect(code).toBe(`nexus-transfer:${ID}:${SECRET}`);
    expect(parseTransferCode(code)).toEqual({ id: ID, secret: SECRET });
  });

  it('ignoriert umgebende Leerzeichen/Zeilenumbrüche', () => {
    expect(parseTransferCode(`  nexus-transfer:${ID}:${SECRET}\n`)).toEqual({
      id: ID,
      secret: SECRET,
    });
  });

  it.each([
    ['leer', ''],
    ['falsches Prefix', `nexus:${ID}:${SECRET}`],
    ['fehlende ID', `nexus-transfer:${SECRET}`],
    ['keine UUID', `nexus-transfer:not-a-uuid:${SECRET}`],
    ['Geheimnis zu kurz', `nexus-transfer:${ID}:kurz`],
    ['Geheimnis zu lang', `nexus-transfer:${ID}:${SECRET}0`],
    ['unerlaubte Zeichen', `nexus-transfer:${ID}:${'!'.repeat(32)}`],
    ['zusätzlicher Doppelpunkt', `nexus-transfer:${ID}:${SECRET}:extra`],
  ])('lehnt ungültige Codes ab: %s', (_label, input) => {
    expect(parseTransferCode(input)).toBeNull();
  });
});
