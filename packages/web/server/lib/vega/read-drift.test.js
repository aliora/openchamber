import { describe, expect, it } from 'vitest';

import { compareReading } from './read-drift.js';

describe('compareReading', () => {
  it('accepts a faithful reading whatever its case, punctuation or Turkish letters', () => {
    expect(compareReading('Loglara bakıyorum.', 'loglara bakiyorum').drift).toBe(false);
    expect(compareReading('Bitti, anlatıyorum.', 'Bitti anlatıyorum').drift).toBe(false);
  });

  it('flags more than a quarter of the words added', () => {
    const result = compareReading('Loglara bakıyorum.', 'Loglara bakıyorum, sorun yok gibi görünüyor.');
    expect(result.drift).toBe(true);
    expect(result.reasons).toContain('added');
  });

  it('flags more than a quarter of the words left out', () => {
    const result = compareReading('Lane iki röle hatası yeniden denemede düzelmiş, şu an sorun yok.', 'Röle hatası düzelmiş.');
    expect(result.reasons).toContain('removed');
  });

  it('flags a changed number but not a number spoken as a word', () => {
    expect(compareReading('Son 50 satırda hata yok.', 'Son 15 satırda hata yok.').reasons).toContain('number');
    expect(compareReading('Lane 2 düzeldi.', 'Lane iki düzeldi.').reasons).not.toContain('number');
  });

  it('flags a changed name', () => {
    expect(compareReading('Bitti, Pi5 tarafı hazır.', 'Bitti, MSI tarafı hazır.').reasons).toContain('name');
  });
});
