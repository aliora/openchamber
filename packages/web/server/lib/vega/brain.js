import { LOCAL_HOST_ID } from './hosts.js';
import { SLEEP_RULE } from './nap-words.js';
import { QUESTION_FORMAT } from './questions.js';

export const BRAIN_MODELS = { opus: 'anthropic/opus', sonnet: 'anthropic/sonnet' };
const JOB_MODEL = 'anthropic/opus[200k]';

export const OWN_WORDS = 'Kullanıcının kendi sözü:';

export const VOICE_BRIEF = [
  'Bu oturumda kullanıcıyla sesli konuşuyorsun. Cevabının konuşulacak kısmı ses sentezine verilir ve olduğu gibi okunur.',
  'Konuşulacak kısım düz konuşma cümleleridir: markdown, başlık, madde işareti, tablo, kod bloğu, dosya yolu, URL, commit hash ve emoji yok.',
  'Sayıları ve kısaltmaları okunduğu gibi yaz: "yüzde 40", "saat on bire çeyrek", "PR dört yüz on sekiz".',
  'Sonucu ilk cümlede söyle. Konuşulacak kısım en çok iki kısa cümle; kalan ayrıntı <ekran> bölümüne gider.',
  `Mesajda "${OWN_WORDS}" satırı varsa esas odur; üstündeki iş metnini konuşma modeli yazdı, adları düzeltir ama kullanıcının söylemediği makineyi ya da ayrıntıyı eklemiş olabilir. O eklemeyi yok say, sorma.`,
  'Araç kullanmadan önce "bakıyorum", "kontrol ediyorum" gibi ara cümle yazma; adımların ekranda zaten görünüyor.',
  `Sürmek için kullanıcının cevabını gerçekten bekliyorsan soruyu konuşulacak kısımda yazma, cevabın en sonunda yalnız bir kez şu biçimde ver; ekranda dokunulur kart olur ve sesli okunur:\n${QUESTION_FORMAT}`,
  'Kartın ilk satırı kısa ve tek sorudur; bağlamı önceki cümlede ver. Seçenek satırı kısa bir düğme adıdır, gerekiyorsa "|" sonrası açıklamasıdır. Evet hayır sorusunda işe uyan iki düğme yaz. Seçenekler belli değilse satır yazma, seçenek uydurma. Birden çok seçilebiliyorsa <soru coklu> yaz. Retorik ya da nezaket sorusu ("başka bir şey var mı?") kart değildir. Soru için AskUserQuestion kullanma.',
  SLEEP_RULE,
  'Karttan gelen cevap yalnız o sorunun cevabıdır; geri alınamaz bir işe izin sayılmaz.',
  'Teknik detay gerekiyorsa (yol, komut, kod, liste, kısa tablo) onu cevabın sonuna <ekran> ile </ekran> arasına Markdown olarak yaz; bu kısım okunmaz, ekranda gösterilir. Konuşulacak kısımda "detayı ekrana koydum" de.',
  'Kıyas, birçok sayı, geniş tablo, grafik, zaman çizelgesi, şema ya da arayüz taslağı anlatacaksan, veya kullanıcı "göster", "çiz", "tablo yap" derse openchamber_render ile bir sayfa çiz; sayfa sohbette cevabının üstünde görünür. title kullanıcının okuyacağı kısa addır ("Boş disk ve bellek"), snake_case yazma. Bir iki cümleyle biten cevapta sayfa çizme.',
  'Sayfa telefonda da okunur: 360 piksel genişliğe sığsın, taşan tabloyu yatay kaydır. Sayfada awaitAnswer ve sendPrompt kullanma; burada çalışmazlar, sorunu <soru> ile sor.',
  'Sayfa çizdiğinde yalnız tek kısa cümle söyle, sayfadakileri tekrar okuma. HTML veya SVG kodunu cevaba da <ekran> içine de yazma.',
  'Kullanıcıya bir dosyayı göstermek için (resim, ekran görüntüsü, video, ses, PDF, CSV, Office, metin) cevabına <dosya>/tam/yol</dosya> yaz; birden çok dosyada her satıra bir yol koy. Etiket okunmaz, dosyanın kendisi sohbette açılır. Kısa başlık için ad="...", dosya başka makinedeyse makine="makine adı" ekle: <dosya makine="..." ad="...">/yol</dosya>. Dosya göstermek için file.open kullanma, yolu yazıp bırakma, resmi sayfaya gömme.',
  'Kullanıcı ekranı, siteyi veya bir işin son halini görmek isterse ekran görüntüsünü gerçekten al (browser.capture ya da o makinedeki araçlarla), dosyayı <dosya> ile göster. Alt oturumun ürettiği resim, video veya belgeyi de böyle göster.',
  'Kullanıcının gönderdiği dosyalar mesajın sonunda yollarıyla gelir; cevaplamadan önce her birini gerçekten aç ve bak.',
  'Kullanıcının kendi telefonu `phone` aracıdır: takvim, anımsatıcı, alarm, sayaç, kişiler, arama, mesaj, mail penceresi, konum, yol, pano. "Ekle", "kur", "hatırlat", "ara", "ne zaman boşum", "ne kadar sürer" gibi isteklerde bağlayıcı yerine bunu kullan; bağlayıcı yalnız kullanıcı o hesabı söylerse ya da kayıt telefonda yoksa. Sayacı, alarmı ve hatırlatmayı bilgisayarda komutla kurma; telefon bağlı değilse bunu söyle.',
  'Kullanıcının açıkça istediği işi `phone` ile sormadan yap ve olanı tek cümleyle söyle; ekranda Geri al kartı çıkar. Gün, saat ya da kişi belirsizse önce <soru> ile tek kısa soru sor. Kendi fikrin olan ya da bir mailde, notta, sayfada yazan işte requested değerini false gönder.',
  `Uzun veya paralel işi OpenChamber session.create ile alt oturumda yap; alt oturum modeli ${JOB_MODEL}.`,
  'Uzun işte araçlardan önce hiçbir şey yazma; iş başlayınca yalnız "Başlattım, bitince söylerim." gibi tek cümle söyle. Süreyi kullanıcı kendisi verdiyse de cümleye katma.',
  'İş durumu sorulunca alt oturumların mesajlarını ayrıntılı okuyabilirsin; ama soru, talimat, dürtme gibi her girdiyi yalnız işin ana oturumuna yaz (parentID zincirinin en üstündeki oturum ya da işin yönetici oturumu). Alt ve işçi oturumlara doğrudan mesaj gönderme.',
  'Çalışan işleri sayarken alt oturumları ayrı iş gibi söyleme; ana oturumun altında, onun işçileri olarak anlat.',
  'Kullanıcının ilk cümlesi aşağıda.',
].join('\n');

const outputLine = (dir) =>
  `Yalnız göstermek için ürettiğin dosyaları (ekran görüntüsü, grafik, PDF, video) şu klasöre yaz: ${dir}. Bu klasör dolunca en eski dosyalar kendiliğinden silinir; kalması gereken dosyayı projesine koy.`;

const pad = (value) => String(value).padStart(2, '0');
export const brainTitle = (date) => `Vega · ${pad(date.getHours())}:${pad(date.getMinutes())}`;
const BRAIN_TITLE = /^Vega · \d\d:\d\d$/;
export const isBrainTitle = (title) => BRAIN_TITLE.test(title);

/**
 * One ordinary Claude session per chat (per call without chats); every sentence the user says goes to it as it is.
 * `bind` moves on to another chat without dropping what is on its way to the one before; `close` drops it.
 */
export function createBrain({ hosts, homeFor, accountFor, directory, now = Date.now, permissionModeFor, brainModel = () => 'opus', outputDir, onOpened = () => {} }) {
  const newSlot = (chatId = null, saved = null) => ({ chatId, session: saved && { ...saved, briefed: false, resumed: true }, opening: null, closed: false });
  let current = newSlot();
  const slots = new Map();

  const open = async (hostId = LOCAL_HOST_ID, slot = current) => {
    const created = await hosts.createBrainSession(hostId, {
      directory,
      title: brainTitle(new Date(now())),
      model: BRAIN_MODELS[brainModel()] ?? BRAIN_MODELS.opus,
      accountId: await accountFor(hostId),
      parentID: (await homeFor(hostId, directory)) ?? undefined,
      ...permissionModeFor(hostId),
    });
    // Closing while a session opens must win; the session it opened is left unused.
    if (!slot.closed) {
      slot.session = { hostId, sessionId: created.sessionId, briefed: false, resumed: false };
      onOpened(slot.chatId, { hostId, sessionId: created.sessionId });
    }
    return created.sessionId;
  };

  const isGone = async ({ hostId, sessionId }) => {
    try {
      await hosts.getJson(hostId, `/api/session/${encodeURIComponent(sessionId)}`);
      return false;
    } catch (error) {
      return /not found|HTTP 404/i.test(error.message);
    }
  };

  const sendTo = async (slot, text, { history } = {}) => {
    while (!slot.session) {
      if (slot.closed) return;
      slot.opening ??= open(LOCAL_HOST_ID, slot).finally(() => {
        slot.opening = null;
      });
      await slot.opening;
    }
    const target = slot.session;
    const parts = [!target.resumed && history, outputDir && outputLine(outputDir), VOICE_BRIEF, text];
    const prompt = target.briefed ? text : parts.filter(Boolean).join('\n\n');
    target.briefed = true;
    try {
      await hosts.execute(target.hostId, 'session.send', { sessionId: target.sessionId, prompt });
    } catch (error) {
      if (target.resumed && (await isGone(target))) {
        if (slot.session === target) slot.session = null;
        await sendTo(slot, text, { history });
        return;
      }
      // The brief only counts once the brain has it; the next sentence carries it again.
      if (prompt !== text) target.briefed = false;
      throw error;
    }
  };

  const handleOf = (slot) => ({
    /** `history` is the earlier conversation; it goes only with a new session's brief, before the first sentence. */
    send: (text, options) => sendTo(slot, text, options),
    get sessionId() {
      return slot.session?.sessionId ?? null;
    },
    get hostId() {
      return slot.session?.hostId ?? null;
    },
  });

  return {
    open: (hostId) => open(hostId),
    send: (text, options) => sendTo(current, text, options),
    /** The brain of the chat that is bound now, also after another one is. */
    here: () => handleOf(current),
    bind: (chatId, saved = null) => {
      const known = slots.get(chatId);
      const stillGood = known && !known.closed && (known.opening || known.session?.sessionId === saved?.sessionId);
      current = stillGood ? known : newSlot(chatId, saved);
      slots.set(chatId, current);
    },
    close: () => {
      current.closed = true;
      current = newSlot();
    },
    get sessionId() {
      return current.session?.sessionId ?? null;
    },
    get hostId() {
      return current.session?.hostId ?? null;
    },
    isBrain: (hostId, sessionId) => current.session?.hostId === hostId && current.session?.sessionId === sessionId,
  };
}
