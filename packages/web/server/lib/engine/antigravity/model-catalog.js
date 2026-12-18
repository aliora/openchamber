export const DEFAULT_MODEL = 'default';

export const DEFAULT_ENTRY = { id: DEFAULT_MODEL, name: 'Antigravity default', efforts: [] };

export const AGY_FALLBACK_CATALOG = {
  models: [DEFAULT_ENTRY, { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', family: 'gemini-flash' }],
  defaultModel: DEFAULT_MODEL,
};
