import { describe, expect, it } from 'vitest';

import { sleepOrder, wakeOrder, takeSleep } from './nap-words.js';

/** A Wednesday, 14:20 local time. */
const FROM = new Date(2026, 3, 15, 14, 20).getTime();
const clock = (day, hour, minute = 0) => new Date(2026, 3, day, hour, minute).getTime();

describe('order to sleep', () => {
  it.each([
    'Uyu', 'uyu.', 'UYU!', 'Vega uyu', 'Vega, uyu.', 'Uyu Vega.', 'Hey Vega, uyu artık.', 'Tamam, uyu.', 'Hadi sen uyu', 'Uyu uyu',
    'Uyku modu', 'Uyku moduna geç.', 'Vega uyku moduna gir', 'Uyku modunu aç', 'Uykuya geç', 'Vega git uyu', 'Uyuyabilirsin.', 'Artık uyuyabilirsin Vega', 'Lütfen uyu', 'Uyusana',
    // As speech recognition writes it.
    'Veka uyu', 'Vegas uyu', 'Bega, uyu', 'U yu', 'Uyuu', 'Vega oyu.', 'Vega uyo', 'Vega uyur', 'Vega huyu', 'Mega uyu', 'Vega uy artık', 'Okay Vega uyuya bilirsin',
    // The name with a suffix, and "bir" as a small word.
    "Vega'ya uyu", "Vega'yı uyu.", 'Vegayı uyu', "Vega'yı uyut", 'Bir uyu', 'Hadi bir uyu artık',
    // The other name.
    'Vex uyu', 'Vex, uyu.', 'Uyu Vex.', 'Hey Vex, uyu artık.', 'Veks uyu', 'Bex uyu', 'Vek uyu', "Vex'e uyu", 'Vex uyku moduna geç', 'Vex git uyu',
  ])('is heard in "%s"', (sentence) => expect(sleepOrder(sentence, FROM)).toEqual({}));

  it.each([
    'Çocuklar uyudu mu?', 'Bugün az uyudum.', 'Uyudun mu?', 'Uyuyor musun?', 'Uyuma.', 'Uyuma Vega', 'Vega uyuma sakın', 'Uyku', 'Uykum geldi.', 'Ben uyuyorum artık.',
    'Bebeği uyut.', 'Uygulama uyku modunda pil yiyor mu?', 'Uyku modu nasıl çalışıyor?', 'Mac uyku moduna geçti mi?', 'Uyku modunu kapat', 'Uyku modu için bir test yaz', 'Bana uyu deme.', 'Uyu dedim ona', 'Uyumlu mu?', 'Buna uy.', 'Uy', 'Mega',
    'Bu kurala uyuyor mu?', 'Bir saat uyudum.', 'Yediye kadar uyudum', 'Yediye kadar bitir', 'Saat yediye kadar uyuyacağım', 'Kaç saat uyumalıyım?', 'Oyu', 'Oyu kime verdin?', 'Suyu', 'Suyu kapat', 'Uyur', 'Uyan', 'Vega', 'Tamam.', '', '...',
    'Mavi saat uyu', 'Yüz saat uyu', 'Otuz beşe kadar uyu',
    'Çocuk uyudu', 'Çocuk uyudu. Ses yapma.', 'Uyku modunu anlat', 'Bugün erken uyuyacağım', 'Bugün erken uyuyacağım. Yarın konuşuruz.', 'Vega uyu, dersem ne olur?', 'Vega uyu dedim. Neden uyumadın?',
    'Uykum geldi. Bana uyu deme.', 'Uyku modu. Nasıl çalışıyor?', 'Bebeği uyut', 'Vega bebeği uyut', "Vega'nın uyku modunu anlat",
    'Vex uyuma', 'Vex uyudu mu?', 'Vex uyu dedim. Neden uyumadın?', 'Bekle uyu dedim', 'Vekil uyu', 'Refleks uyu',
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

  it.each([
    ['Peki, bir uyu artık. Ben film izliyorum. Film bitince konuşuruz.', { after: 'Ben film izliyorum. Film bitince konuşuruz.' }],
    ['Vega uyu, ben yemek yiyorum.', { after: 'ben yemek yiyorum.' }],
    ['Vega, uyu artık, ben çıkıyorum', { after: 'ben çıkıyorum' }],
    ['Raporu hazırla. Sonra bakarım. Vega uyu.', { before: 'Raporu hazırla. Sonra bakarım.' }],
    ['Raporu hazırla. Uyu artık! Akşam bakarız.', { before: 'Raporu hazırla.', after: 'Akşam bakarız.' }],
    ['Hava güzel. Bir saat uyu.', { until: clock(15, 15, 20), before: 'Hava güzel.' }],
  ])('is found among other sentences in "%s"', (sentence, order) => expect(sleepOrder(sentence, FROM)).toEqual(order));
});

describe('order to wake', () => {
  it.each([
    'Vega uyan', 'Vega, uyan.', 'Uyan Vega', 'Hey Vega uyan', 'Hadi uyan artık Vega', 'VEGA UYAN!', "Vega'yı uyan", 'Vega bir uyan', 'Vega uyan uyan', 'Hadi Vega uyan artık',
    'Vega uyanabilirsin artık', 'Vega uyansana', 'Vega uyanır mısın?', 'Vega uyku modundan çık', 'Vega uyku modunu kapat',
    'Veka uyan', 'Vegas uyan', 'Vega u yan', 'Vega uyar', 'Vega oyan', 'Wega, uyan', 'Mega uyan', 'Veka oyan', 'Okay Vega uyan bilirsin',
    'Vega uyan ve dediklerimi oku', 'Vega uyan, dediklerimi oku.', 'Vega uyan dediklerimi oku', 'Vega uyan. Neler söyledim?', 'Yarın ekmek al. Vega uyan.', 'yarın ekmek al vega uyan',
    // The other name.
    'Vex uyan', 'Vex, uyan.', 'Uyan Vex', 'Hey Vex uyan', 'Hadi uyan artık Vex', 'VEX UYAN!', "Vex'i uyan", 'Vex bir uyan', 'Veks uyan', 'Vecks uyan', 'Wex, uyan', 'Vek uyan', 'Bex uyan', 'Beks uyan', 'Feks oyan', 'Vexciğim uyan', 'Vex uyan ve dediklerimi oku', 'Vex uyan, dediklerimi oku.', 'Yarın ekmek al. Vex uyan.', 'yarın ekmek al vex uyan',
  ])('is heard in "%s"', (sentence) => expect(wakeOrder(sentence)).toEqual({ doIt: false }));

  it.each([
    'Vex uyan, dediklerimi yap.', 'Vega uyan ve dediklerimi yap', 'Vega uyan, dediklerimi yap.', 'Vega uyan. Söylediklerimin hepsini yap.', 'Vega uyan söylediklerimi hallet', 'Vega uyan ve notlarımı uygula',
  ])('gives leave to do what was said in "%s"', (sentence) => expect(wakeOrder(sentence)).toEqual({ doIt: true }));

  it.each([
    'Vega uyan, dediklerimi yapma.', 'Vega uyan ve dediklerimi yapma, sadece oku', 'Dediklerimi yap dedi. Vega uyan.', 'Vega uyan ve bir çay yap',
  ])('gives no leave in "%s"', (sentence) => expect(wakeOrder(sentence)).toEqual({ doIt: false }));

  it.each([
    // Without the name nothing wakes it.
    'Uyan', 'uyan.', 'UYAN!', 'Hadi uyan', 'Uyan uyan', 'Uyanabilirsin', 'Uyansana', 'Uyanır mısın?', 'Uykudan uyan', 'Uyku modundan çık', 'Uyku modunu kapat', 'U yan', 'Uyan ve dediklerimi oku', 'Uyan artık. Dediklerimi yap.',
    'Sabah erken uyandım.', 'Çocuk uyandı mı?', 'Uyanma', 'Vega uyanma', 'Uyanınca beni ara', 'Yarın yedide uyan dedi', 'Annem uyan diye bağırdı', 'Uyan deyince cevap verecek', 'Vega uyan deyince uyanıyor', 'Vega uyan, deyince uyanıyor', 'Vega uyuyor',
    'Vega uyan dersem uyanır', 'Vega uyan diye bağırdım', 'Vega uyan komutu çalışmıyor', 'Vega uyan ve uyu komutları nasıl?', 'Vega. Çocuk, uyan artık dedi.', 'Vega nerede? Uyan artık!',
    'Uyanık ol', 'Uyar', 'Beni uyar', 'Vega beni uyar', 'Uyarı geldi', 'Oyan', 'Duyan var mı?', 'Vega', 'Vega orada mısın?', 'Uyu', 'Vega uyu', 'Saat kaç?', 'Telefon uyandı mı?', 'Beni yedide uyandır', '', 'Uyku modu',
    // Everyday words near the other name.
    'Vex', 'Vex uyuyor', 'Vex uyanma', 'Vex uyan deyince uyanıyor', 'Vex uyan diye bağırdım', 'Bekle uyan', 'Tek uyan', 'Pek uyan', 'Peki uyan', 'Vekil uyan', 'Refleks uyan', 'Faks uyan', 'Verse uyan',
  ])('is not heard in "%s"', (sentence) => expect(wakeOrder(sentence)).toBeNull());
});

describe('a reply that puts Vega to sleep', () => {
  it.each([
    ['<uyu/>', ''],
    ['Tamam. <uyu />', 'Tamam.'],
    ['Tamam, susuyorum.', ''],
    ['Peki, uykuya geçiyorum. Disk dolu.', 'Disk dolu.'],
    ['Tamam Ayşe, uyuyorum.', ''],
  ])('%s', (reply, rest) => {
    expect(takeSleep(reply)).toEqual({ order: {}, text: rest });
  });

  it('reads the time in the tag', () => {
    expect(takeSleep('<uyu>yarım saat</uyu>', 1000).order).toEqual({ until: 1000 + 30 * 60 * 1000 });
    expect(takeSleep('<uyu>sonsuza dek</uyu>').order).toEqual({});
  });

  it.each(['Ali yazmış: evdeyim, uyuyorum.', 'Çocuk uyudu.', 'Uyku modunda susuyorum ama yazıyorum.', 'Bugün erken uyuyacaksın.', 'Sunucu uyku moduna geçiyor.'])('%s is only talk', (reply) => {
    expect(takeSleep(reply)).toEqual({ order: null, text: reply });
  });
});
