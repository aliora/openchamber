// Progress lines may only say what an observed event proves. Lines that invent a cause, promise an
// action or guess how much is left were removed from the source pool; BANNED_PATTERNS keeps them out.
export const PHRASES = {
  ack: ['Tamam.', 'Anladım.', 'Aldım, merak etme.', 'Tabii, hemen.', 'Peki, hallediyorum.'],
  start: [
    'Bir bakayım hemen.',
    'Hemen açıyorum.',
    'Şimdi kontrol ediyorum.',
    'Kayıtlara bir göz atayım.',
    'Hemen sorguluyorum.',
    'Sistemi bir yoklayayım.',
    'Şu an çekiyorum veriyi.',
    'Bir saniye, hemen tarıyorum.',
    'Tamam, başlıyorum bakmaya.',
    'Hemen önüme alıyorum.',
  ],
  generic: ['Üstündeyim.', 'Çalışıyor.', 'Hmm, bir saniye.', 'Şöyle bir bakalım…', 'Bir dakika hemen.', 'Bakıyorum, hımm…'],
  logs: ['Loglara bakıyorum.', 'Log kayıtlarını okuyor.', 'Kayıtları okuyor.', 'Loglar açıldı, okuyor.'],
  files: ['Dosyalara bakıyorum.', 'Dosyaları okuyor.', 'Koda bakıyor.', 'Dosyaları tarıyor.'],
  remote: ['Cihaza bağlanıyorum.', 'Uzak makineye bağlanıyor.', 'Sunucuya bağlanıyor.', 'Cihaza bağlanıp bakıyor.'],
  nextStep: ['Bir sonraki adıma geçti.', 'Yeni bir adıma geçti.', 'Sıradaki adıma geçti.', 'Başka bir adıma geçti.'],
  long: [
    'Hâlâ üzerinde; bitince söylerim, sen devam edebilirsin.',
    'Bu biraz sürecek; sen devam et, bitince hemen söylerim.',
    'Bunu arka plana attım; hazır olunca araya girip haber veririm.',
    'Uzun bir iş bu; sen devam edebilirsin, ben arkada bitiririm.',
  ],
  done: ['Bitti, anlatıyorum.', 'Geldi sonuçlar, anlatıyorum.', 'Önüme düştü, hemen özetleyeyim.', 'Hazır, kısa bir özet geçeyim.'],
  stopped: ['İş durduruldu.', 'Durduruldu, devam etmiyor.', 'İş durdu.', 'Durdurulmuş, devam etmiyor.'],
  error: ['Bir hata çıktı.', 'Bir hatayla karşılaştı.', 'Hata verdi.', 'Bir sorun çıktı, hata verdi.'],
};

// Vega talks about its own work here, so every line is in the first person.
export const OWN_WORK_PHRASES = {
  logs: ['Loglara bakıyorum.', 'Kayıtları okuyorum.'],
  files: ['Dosyalara bakıyorum.', 'Dosyaları okuyorum.'],
  remote: ['Cihaza bağlanıyorum.', 'Uzak makineye bağlanıyorum.'],
  long: [
    'Hâlâ üzerindeyim; bitince söylerim.',
    'Bu biraz sürecek; bitince hemen söylerim.',
    'Uzun bir iş bu; bitirince haber veririm.',
    'Sürüyor; bitince söylerim.',
  ],
};

export const BANNED_PATTERNS = [
  /ağır/i,
  /yoğunluk/i,
  /fazla olduğundan/i,
  /az kaldı/i,
  /birazdan/i,
  /saniyeler içinde/i,
  /tekrar deneyeceğim/i,
  /kayıt daha kaldı/i,
];

export const formatQuestion = (title) => `Bir sorusu var: ${title.replace(/([^.?!…])$/u, '$1.')} Ne diyeyim?`;

const ACTION_PHRASES = [
  [/^(bash|shell|command|exec)$/, 'bir komut çalıştırmak'],
  [/^(edit|write|patch|multiedit|apply_patch)$/, 'dosya yazmak'],
  [/^(read|list|glob|ls)$/, 'dosya okumak'],
  [/^(grep|codesearch|search)$/, 'arama yapmak'],
  [/^(webfetch|websearch|fetch)$/, 'internette arama yapmak'],
  [/^(task|agent)$/, 'bir alt ajan başlatmak'],
];
const DELETE_COMMAND = /(^|[\s;&|(])(rm|rmdir|unlink|shred)\s|\bdelete\b|\bdrop\s+(table|database)\b/i;

const actionPhrase = (action, input) => {
  const tool = String(action ?? '').toLowerCase();
  if (tool === 'bash' && DELETE_COMMAND.test(String(input?.command ?? ''))) return 'silme işlemi yapmak';
  return ACTION_PHRASES.find(([pattern]) => pattern.test(tool))?.[1] ?? 'bir işlem yapmak';
};

const lastSegment = (path) => String(path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

const folderOf = (input) => {
  if (input?.workdir || input?.cwd) return lastSegment(input.workdir ?? input.cwd);
  const file = input?.file_path ?? input?.filePath ?? input?.path;
  if (!file) return '';
  const parent = String(file).replace(/[\\/][^\\/]*$/, '');
  return parent === String(file) ? '' : lastSegment(parent);
};

/**
 * The spoken permission line: only what kind of action and where. The command, paths and flags stay on the
 * screen card; read aloud they are long and unintelligible.
 */
export const formatPermission = ({ hostLabel, action, input } = {}) => {
  const folder = folderOf(input);
  const where = [hostLabel ? `${hostLabel} üzerinde` : '', folder && folder !== '.' ? `${folder} klasöründe` : '']
    .filter(Boolean)
    .join(', ');
  return `${where ? `${where} ` : ''}${actionPhrase(action, input)} için izin istiyor. Onaylıyor musun?`;
};

const APPROVAL_NOUNS = [
  [/^(bash|shell|command|exec)$/, 'komut çalıştırma'],
  [/^(edit|write|patch|multiedit|apply_patch)$/, 'dosya yazma'],
  [/^(read|list|glob|ls)$/, 'dosya okuma'],
  [/^(grep|codesearch|search)$/, 'arama yapma'],
  [/^(webfetch|websearch|fetch)$/, 'internette arama'],
  [/^(task|agent)$/, 'alt ajan başlatma'],
];
const COUNT_WORDS = ['', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz', 'on'];

const onHost = (hostLabel) => (hostLabel ? `${hostLabel} üzerinde ` : '');

/** The spoken line for one permission approved under the conversation grant: what kind, where, no command. */
export const formatAutoApproval = ({ hostLabel, action } = {}) => {
  const tool = String(action ?? '').toLowerCase();
  const noun = APPROVAL_NOUNS.find(([pattern]) => pattern.test(tool))?.[1] ?? 'işlem yapma';
  return `${onHost(hostLabel)}${noun} izni verdim.`;
};

/** One line for the approvals that came while the last one was still fresh. */
export const formatAutoApprovalGroup = ({ hostLabel, count }) => `${onHost(hostLabel)}${COUNT_WORDS[count] ?? count} işleme daha izin verdim.`;
