import { describe, expect, it } from 'vitest';

import { sanitizeSpeech, splitForSpeech, splitReply } from './spoken-reply.js';

describe('splitReply', () => {
  it('keeps the screen block out of the spoken text', () => {
    const reply = 'Testlerin hepsi geçti, detayı ekrana koydum.\n<ekran>\n42 test, 0 hata\nserver/lib/vega/brain.test.js\n</ekran>';
    expect(splitReply(reply)).toEqual({ speech: 'Testlerin hepsi geçti, detayı ekrana koydum.', screen: '42 test, 0 hata\nserver/lib/vega/brain.test.js' });
  });

  it('treats a reply without a block as speech only', () => {
    expect(splitReply('Pixel sunucusunda hata yok.')).toEqual({ speech: 'Pixel sunucusunda hata yok.', screen: '' });
  });

  it('joins several blocks and runs an unclosed one to the end', () => {
    expect(splitReply('Bir. <ekran>a</ekran> İki. <ekran>b')).toEqual({ speech: 'Bir.   İki.', screen: 'a\n\nb' });
  });
});

describe('sanitizeSpeech', () => {
  const cases = [
    ['## Sonuç\n- **Testler** geçti', 'Sonuç. Testler geçti', ['markdown']],
    ['Hata `server/lib/vega/broker.js` dosyasında.', 'Hata ekranda dosyasında.', ['path']],
    ['Ayrıntı https://github.com/visio-soft/gate/pull/418 adresinde.', 'Ayrıntı ekranda adresinde.', ['url']],
    ['Son commit 97c5cd16 yerelde.', 'Son commit ekranda yerelde.', ['hash']],
    ['Şöyle:\n```bash\nnpm test\n```\nbitti 🎉', 'Şöyle: ekranda bitti', ['code', 'emoji']],
    ['| a | b |\n|---|---|\n| 1 | 2 |', 'ekranda', ['table']],
    ['Log /var/log/pixel.log içinde.', 'Log ekranda içinde.', ['path']],
  ];

  it.each(cases)('cleans %j', (input, text, removed) => {
    const result = sanitizeSpeech(input);
    expect(result.text).toBe(text);
    expect(result.removed).toEqual(expect.arrayContaining(removed));
  });

  it('leaves a clean spoken sentence untouched', () => {
    expect(sanitizeSpeech('PR dört yüz on sekiz açık, yüzde 40 bitti.')).toEqual({ text: 'PR dört yüz on sekiz açık, yüzde 40 bitti.', removed: [] });
  });

  it('drops HTML tags but keeps a comparison', () => {
    expect(sanitizeSpeech('Sonuç <b>kırk</b><br/> ve 3 < 5.')).toEqual({ text: 'Sonuç kırk ve 3 < 5.', removed: ['html'] });
  });

  it('keeps a slash between Turkish words', () => {
    expect(sanitizeSpeech('Açık/kapalı durumu değişti.').text).toBe('Açık/kapalı durumu değişti.');
  });
});

describe('splitForSpeech', () => {
  it('sends the first sentence alone and the rest together', () => {
    expect(splitForSpeech('Bir. İki. Üç.')).toEqual(['Bir.', 'İki. Üç.']);
  });

  it('keeps a single sentence whole', () => {
    expect(splitForSpeech('Sürüm 4.2 yüklendi')).toEqual(['Sürüm 4.2 yüklendi']);
    expect(splitForSpeech('  ')).toEqual([]);
  });
});
