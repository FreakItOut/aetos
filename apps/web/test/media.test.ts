import { describe, expect, it } from 'vitest';
import { isAllowedImageSource, isSafeExternalUrl } from '../src/chat/media';

describe('Bildquellen (Markdown) — externe Bilder blockieren', () => {
  it('erlaubt data: und blob:', () => {
    expect(isAllowedImageSource('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedImageSource('blob:https://app/123')).toBe(true);
  });

  it('erlaubt relative Quellen', () => {
    expect(isAllowedImageSource('bild.png')).toBe(true);
    expect(isAllowedImageSource('/assets/bild.png')).toBe(true);
    expect(isAllowedImageSource('./a/b.png')).toBe(true);
  });

  it('blockiert externe http(s) und protokoll-relative Quellen', () => {
    expect(isAllowedImageSource('https://angreifer/pixel.png')).toBe(false);
    expect(isAllowedImageSource('http://tracker/x.gif')).toBe(false);
    expect(isAllowedImageSource('//cdn.example/x.png')).toBe(false);
  });

  it('blockiert andere Schemata (javascript:, mailto:, ftp:)', () => {
    expect(isAllowedImageSource('javascript:alert(1)')).toBe(false);
    expect(isAllowedImageSource('mailto:x@y.z')).toBe(false);
    expect(isAllowedImageSource('ftp://host/x')).toBe(false);
  });

  it('leer/undefined → nicht erlaubt', () => {
    expect(isAllowedImageSource(undefined)).toBe(false);
    expect(isAllowedImageSource('   ')).toBe(false);
  });
});

describe('Externer Link (Platzhalter) ist nur für http(s) klickbar', () => {
  it('http/https → safe link', () => {
    expect(isSafeExternalUrl('https://example.org/bild.png')).toBe(true);
    expect(isSafeExternalUrl('http://example.org/bild.png')).toBe(true);
  });

  it('javascript:/data:/relativ → kein externer Link', () => {
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('data:image/png;base64,AA')).toBe(false);
    expect(isSafeExternalUrl('bild.png')).toBe(false);
    expect(isSafeExternalUrl(undefined)).toBe(false);
  });
});
