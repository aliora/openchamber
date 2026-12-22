import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { GROUNDED_TOOLS, correctionText, systemQuestionLevel, words } from './grounding.js';

const CORPUS = JSON.parse(fs.readFileSync(new URL('./grounding-corpus.json', import.meta.url), 'utf8'));
const CONTEXT = {
  hostLabels: ['MacBook-Air', 'Pi5', 'MSI'],
  projectNames: ['zone', 'gate', 'lens', 'pixel', 'openchamber', 'modaerp', 'ashbound', 'retina_app', 'istaypark', 'dash-peak', 'jetflash', 'parkbiz', 'telegram-bots', 'kripto-bot', 'shorts-lab'],
};
const MAX_FALSE_NEGATIVE = 0.1;
// Only a strong verdict cuts Gemini off, so its false positives are what interrupts small talk; a weak one is only logged.
const MAX_STRONG_FALSE_POSITIVE_PER_SET = 0.05;
const MAX_STRONG_FALSE_POSITIVE = 0.03;

const isSystemQuestion = (text, context = CONTEXT) => systemQuestionLevel(text, context) !== null;

const measure = (entries) => {
  const system = entries.filter((entry) => entry.label === 'system');
  const general = entries.filter((entry) => entry.label === 'general');
  const falseNegatives = system.filter((entry) => !isSystemQuestion(entry.text)).map((entry) => entry.text);
  const strongFalsePositives = general.filter((entry) => systemQuestionLevel(entry.text, CONTEXT) === 'strong').map((entry) => entry.text);
  return {
    system: system.length,
    general: general.length,
    falseNegatives,
    strongFalsePositives,
    strongFalsePositiveRate: strongFalsePositives.length / general.length,
    falseNegativeRate: falseNegatives.length / system.length,
  };
};

describe('isSystemQuestion', () => {
  it('keeps a labelled corpus of at least 40 system and 40 general sentences', () => {
    expect(CORPUS.filter((entry) => entry.label === 'system').length).toBeGreaterThanOrEqual(40);
    expect(CORPUS.filter((entry) => entry.label === 'general').length).toBeGreaterThanOrEqual(40);
  });

  it.each([...new Set(CORPUS.map((entry) => entry.set))])('misses at most 10%% and calls at most 5%% of small talk strong on %s', (set) => {
    const result = measure(CORPUS.filter((entry) => entry.set === set));
    expect(result.falseNegativeRate, result.falseNegatives.join(' | ')).toBeLessThanOrEqual(MAX_FALSE_NEGATIVE);
    expect(result.strongFalsePositiveRate, result.strongFalsePositives.join(' | ')).toBeLessThanOrEqual(MAX_STRONG_FALSE_POSITIVE_PER_SET);
  });

  it('calls at most 3% of all small talk strong', () => {
    const result = measure(CORPUS);
    expect(result.strongFalsePositiveRate, result.strongFalsePositives.join(' | ')).toBeLessThanOrEqual(MAX_STRONG_FALSE_POSITIVE);
  });

  it('is strong when a host, project or past work is named and weak on softer signals alone', () => {
    expect(systemQuestionLevel("Pi5'te gate durumu ne?", CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('dün ne yaptık', CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('bana gelen son bildirimleri bi okusana', CONTEXT)).toBe('weak');
    expect(systemQuestionLevel('merhaba nasılsın', CONTEXT)).toBeNull();
  });

  it('never calls a question about Vega herself or general know-how strong', () => {
    expect(systemQuestionLevel('vega sen offline çalışabiliyo musun yoksa hep internet mi lazım', CONTEXT)).not.toBe('strong');
    expect(systemQuestionLevel('nginx tarafında reverse proxy yaparken websocket kopmasını önlemek için hangi başlıklar şart', CONTEXT)).toBeNull();
    expect(systemQuestionLevel('what port does postgres listen on by default', CONTEXT)).not.toBe('strong');
    expect(systemQuestionLevel('sunucu ayakta mı', CONTEXT)).toBe('strong');
  });

  it('knows the configured hosts, projects and followed jobs', () => {
    expect(isSystemQuestion('Pi5 nasıl?')).toBe(true);
    expect(isSystemQuestion('pi beşin sıcaklığı kaç')).toBe(true);
    expect(isSystemQuestion('em es ay açık mı')).toBe(true);
    expect(isSystemQuestion('moda erp tarafında ne var')).toBe(true);
    expect(isSystemQuestion('Pi5 nasıl?', { hostLabels: [] })).toBe(false);
    expect(isSystemQuestion('fatura raporu çıktı mı', { jobTitles: ['Fatura raporu hazırla'] })).toBe(true);
  });

  it('never fires on greetings, thanks or talk about Vega herself', () => {
    for (const text of ['Merhaba nasılsın', 'teşekkürler', 'Sen nasıl çalışıyorsun?', 'iyi geceler vega yarın kaldığımız yerden devam ederiz', 'saat kaç', '']) {
      expect(isSystemQuestion(text), text).toBe(false);
    }
  });

  it('does not take "maç" for the Mac or "air" from the hostname for a machine', () => {
    expect(isSystemQuestion('akşamki maç saat kaçta başlıyor')).toBe(false);
    expect(isSystemQuestion("Mac'te disk ne durumda")).toBe(true);
    expect(isSystemQuestion('air fryer tavuk kaç dakika')).toBe(false);
  });
});

describe('conversation recall', () => {
  it('leaves a question about this conversation with Vega to Gemini, which has it in context', () => {
    for (const text of ['Az önce ne konuştuk?', 'ne konuşmuştuk', 'Biraz önce sana ne demiştim?', 'demin ne söyledin', 'Az önce ne sordum?']) {
      expect(systemQuestionLevel(text, CONTEXT)).toBeNull();
    }
  });

  it('still grounds recall about a named machine or project, and past work', () => {
    expect(systemQuestionLevel('MSI hakkında ne konuştuk?', CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('gate için ne demiştik', CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('Dün ne yaptık?', CONTEXT)).toBe('strong');
  });

  it('keeps grounding a question about the work that only mentions the talk', () => {
    expect(systemQuestionLevel('Konuştuğumuz deploy tamamlandı mı?', CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('Sormuştum, build bitti mi?', CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('Sana dediğim testler geçti mi?', CONTEXT)).not.toBeNull();
    expect(systemQuestionLevel('Sana söylediğim işi yaptın mı', CONTEXT)).not.toBeNull();
    expect(systemQuestionLevel('Ne konuştuk, deploy bitti mi?', CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('Sunucu logları ne demiş?', CONTEXT)).not.toBeNull();
    expect(systemQuestionLevel('Az önce deploy et dedim, bitti mi?', CONTEXT)).toBe('strong');
    expect(systemQuestionLevel('Disk durumunu sormuştum, baktın mı?', CONTEXT)).not.toBeNull();
    expect(systemQuestionLevel('Docker servisi çalışıyor mu diye sordum', CONTEXT)).toBe('strong');
  });
});

describe('grounding helpers', () => {
  it('folds Turkish letters and splits a name from its suffix', () => {
    expect(words("Pi5'te ÇALIŞIYOR mu?")).toEqual(['pi5', 'te', 'calisiyor', 'mu']);
  });

  it('counts delegate and status as grounded tools, sleep not', () => {
    expect(GROUNDED_TOOLS.has('delegate')).toBe(true);
    expect(GROUNDED_TOOLS.has('status')).toBe(true);
    expect(GROUNDED_TOOLS.has('sleep')).toBe(false);
  });

  it('counts the read tools and a shown media file as grounded', () => {
    for (const name of ['list_dir', 'read_file', 'search_files', 'git_status', 'service_status', 'open_file', 'explain_file', 'show_media']) {
      expect(GROUNDED_TOOLS.has(name)).toBe(true);
    }
  });

  it('points a correction at the read tools before delegate', () => {
    const text = correctionText('zone klasöründe ne var');
    expect(text).toContain('okuma araçlarını');
    expect(text).toContain('explain_file');
    expect(text.indexOf('okuma araçlarını')).toBeLessThan(text.indexOf('delegate'));
  });

  it('repeats the question inside the correction without breaking its quotes', () => {
    const text = correctionText('gate "durumu" ne');
    expect(text.startsWith('[SİSTEM]')).toBe(true);
    expect(text).toContain("\"gate 'durumu' ne\"");
  });
});
