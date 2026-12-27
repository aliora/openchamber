// The Turkish words the phone shows for a machine's own choices. An id that is not here still shows: a mode under its
// tier's word, an effort under its own id.

const TIERS = { read: 'Yalnız okur', ask: 'Sorarak çalışır', edits: 'Düzenlemeleri sormaz', auto: 'Kendi karar verir' };
const RISKY = 'Sormadan çalış';

const MODES = {
  'claude.manual': ['Değişiklikten önce sor', 'Dosya düzenlemeden ve komut çalıştırmadan önce sorar.'],
  'claude.acceptEdits': ['Düzenlemeleri kabul et', 'Dosyaları sormadan düzenler, diğer komutlardan önce sorar.'],
  'claude.plan': ['Yalnız planla', 'Okur ve plan yapar, hiçbir şeyi değiştirmez.'],
  'claude.auto': ['Otomatik', 'Sıradan işler sürer, riskli olanlar engellenir.'],
  'claude.dontAsk': ['Yalnız izinli araçlar', 'Ayarlarında izin verilen araçları kullanır, kalanını sormadan reddeder.'],
  'claude.bypassPermissions': [RISKY, 'Dosya silen komutlar dahil hiçbir şeyi sormaz.'],
  'codex.read-only': ['Salt okunur', 'Dosyaları okur, yazmadan ve komut çalıştırmadan önce sorar.'],
  'codex.untrusted': ['Komuttan önce sor', 'Güvenli okumalar dışında her komuttan önce sorar.'],
  'codex.on-request': ['Gerekince sor', 'Projenin içinde çalışır, dışına çıkmadan önce sorar.'],
  'codex.never': ['Projede sormadan', 'Projenin içinde sormadan çalışır, dışına çıkamaz.'],
  'codex.full-access': [RISKY, 'Bütün bilgisayarda her komutu sormadan çalıştırır.'],
  'antigravity.default': ['Salt okunur', 'Projeyi okur, düzenleme ve komutları sormadan reddeder.'],
  'antigravity.accept-edits': ['Düzenlemelere izin ver', 'Dosyaları düzenler, komutlar ayarlarındaki izne bağlıdır.'],
  'antigravity.auto': ['Otomatik', 'Güvenli bulduğu işleri yapar, geri alınamayanı reddeder.'],
  'antigravity.dangerously-skip-permissions': [RISKY, 'Her aracı sormadan çalıştırır.'],
  'opencode.manual': ['Onay iste', 'OpenCode izin kurallarını kullanır, gerekince sorar.'],
  'opencode.bypass': [RISKY, 'İzin isteklerini kendiliğinden onaylar.'],
};

const EFFORTS = { none: 'Kapalı', minimal: 'En az', low: 'Düşük', medium: 'Orta', high: 'Yüksek', xhigh: 'Çok yüksek', max: 'En yüksek' };
const ENGINES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };

/** A mode that asks nobody before anything. One whose machine does not say what it allows counts as such. */
export const isRiskyMode = ({ dangerous, tier }) => dangerous === true || tier === 'full' || (dangerous === undefined && tier === undefined);

export const describeMode = (engine, mode) => {
  const isRisky = isRiskyMode(mode);
  const [label, detail] = MODES[`${engine}.${mode.id}`] ?? [isRisky ? RISKY : (TIERS[mode.tier] ?? mode.id)];
  return { id: mode.id, label, detail, isRisky };
};
export const effortLabel = (id) => EFFORTS[id] ?? id;
export const engineLabel = (id) => ENGINES[id] ?? id;
