import { describe, expect, it } from 'vitest';

import { isWakeOrder, sleepOrder } from './nap-words.js';

/** A Wednesday, 14:20 local time. */
const FROM = new Date(2026, 3, 15, 14, 20).getTime();
const clock = (day, hour, minute = 0) => new Date(2026, 3, day, hour, minute).getTime();

describe('order to sleep', () => {
  it.each([
    'Uyu', 'uyu.', 'UYU!', 'Vega uyu', 'Vega, uyu.', 'Uyu Vega.', 'Hey Vega, uyu artık.', 'Tamam, uyu.', 'Hadi sen uyu', 'Uyu uyu',
    'Uyku modu', 'Uyku moduna geç.', 'Vega uyku moduna gir', 'Uyku modunu aç', 'Uykuya geç', 'Vega git uyu', 'Uyuyabilirsin.', 'Artık uyuyabilirsin Vega', 'Lütfen uyu', 'Uyusana',
    // As speech recognition writes it.
    'Veka uyu', 'Vegas uyu', 'Bega, uyu', 'U yu', 'Uyuu', 'Vega oyu.', 'Vega uyo', 'Vega uyur', 'Vega huyu', 'Mega uyu', 'Vega uy artık', 'Okay Vega uyuya bilirsin',
  ])('is heard in "%s"', (sentence) => expect(sleepOrder(sentence, FROM)).toEqual({}));

  it.each([
    'Çocuklar uyudu mu?', 'Bugün az uyudum.', 'Uyudun mu?', 'Uyuyor musun?', 'Uyuma.', 'Uyuma Vega', 'Vega uyuma sakın', 'Uyku', 'Uykum geldi.', 'Ben uyuyorum artık.',
    'Bebeği uyut.', 'Uygulama uyku modunda pil yiyor mu?', 'Uyku modu nasıl çalışıyor?', 'Mac uyku moduna geçti mi?', 'Uyku modunu kapat', 'Uyku modu için bir test yaz', 'Bana uyu deme.', 'Uyu dedim ona', 'Uyumlu mu?', 'Buna uy.', 'Uy', 'Mega',
    'Bu kurala uyuyor mu?', 'Bir saat uyudum.', 'Yediye kadar uyudum', 'Yediye kadar bitir', 'Saat yediye kadar uyuyacağım', 'Kaç saat uyumalıyım?', 'Oyu', 'Oyu kime verdin?', 'Suyu', 'Suyu kapat', 'Uyur', 'Uyan', 'Vega', 'Tamam.', '', '...',
    'Mavi saat uyu', 'Yüz saat uyu', 'Otuz beşe kadar uyu',
  ])('is not heard in "%s"', (sentence) => expect(sleepOrder(sentence, FROM)).toBeNull());

  it.each([
    ['Bir saat uyu', clock(15, 15, 20)],
    ['Vega, bir saat uyu.', clock(15, 15, 20)],
    ['Uyu bir saat', clock(15, 15, 20)],
    ['Yarım saat uyu', clock(15, 14, 50)],
    ['Bir buçuk saat uyu', clock(15, 15, 50)],
    ['45 dakika uyu', clock(15, 15, 5)],
    ['Kırk beş dakika uyu', clock(15, 15, 5)],
    ['İki saat boyunca uyu', clock(15, 16, 20)],
    ['1 saat 30 dakika uyu', clock(15, 15, 50)],
    ['Uyu, iki saat sonra uyan', clock(15, 16, 20)],
    ['Yediye kadar uyu', clock(15, 19)],
    ["Saat 7'ye kadar uyu", clock(15, 19)],
    ['Üçe kadar uyu', clock(15, 15)],
    ['İkiye kadar uyu', clock(16, 2)],
    ['Yedi buçuğa kadar uyu', clock(15, 19, 30)],
    ["19:30'a kadar uyu", clock(15, 19, 30)],
    ["09.00'a kadar uyu", clock(16, 9)],
    ['Akşam sekize kadar uyu', clock(15, 20)],
    ['Sabah yediye kadar uyu', clock(16, 7)],
    ['Yarın sabah dokuza kadar uyu', clock(16, 9)],
    ['Sabaha kadar uyu', clock(16, 8)],
    ['Akşama kadar uyu', clock(15, 18)],
    ['Gece yarısına kadar uyu', clock(16, 0)],
    ['Vega yediye kadar uyku moduna geç', clock(15, 19)],
  ])('takes the time from "%s"', (sentence, until) => expect(sleepOrder(sentence, FROM)).toEqual({ until }));
});

describe('order to wake', () => {
  it.each([
    'Uyan', 'uyan.', 'UYAN!', 'Vega uyan', 'Vega, uyan.', 'Uyan Vega', 'Hey Vega uyan', 'Hadi uyan', 'Hadi uyan artık Vega', 'Uyan uyan',
    'Uyanabilirsin', 'Vega uyanabilirsin artık', 'Uyansana', 'Uyanır mısın?', 'Uykudan uyan', 'Uyku modundan çık', 'Uyku modunu kapat',
    'Veka uyan', 'Vegas uyan', 'U yan', 'Vega uyar', 'Vega oyan', 'Wega, uyan', 'Mega uyan', 'Okay Vega uyan bilirsin',
  ])('is heard in "%s"', (sentence) => expect(isWakeOrder(sentence)).toBe(true));

  it.each([
    'Sabah erken uyandım.', 'Çocuk uyandı mı?', 'Uyanma', 'Vega uyanma', 'Uyanınca beni ara', 'Yarın yedide uyan dedi', 'Annem uyan diye bağırdı', 'Uyan deyince cevap verecek', 'Vega uyan deyince uyanıyor', 'Vega uyuyor',
    'Uyanık ol', 'Uyar', 'Beni uyar', 'Uyarı geldi', 'Oyan', 'Duyan var mı?', 'Vega', 'Vega orada mısın?', 'Uyu', 'Saat kaç?', 'Telefon uyandı mı?', 'Beni yedide uyandır', '', 'Uyku modu',
  ])('is not heard in "%s"', (sentence) => expect(isWakeOrder(sentence)).toBe(false));
});
