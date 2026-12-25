// What a voice service answers when the account is the problem: its key, its credit or its plan. Waiting does not help.
const PAID = /paid_plan_required|payment_required|\b402\b/i;
const KEY = /auth_error|invalid_api_key|missing_permissions|unaccepted_terms|api key not valid|api_key_invalid|api keys are not supported|unauthenticated|unauthorized|permission.denied|\b40[13]\b/i;
// ElevenLabs also answers 429 while too many connections are open or its servers are busy; that passes by itself.
const BUSY = /concurrent|system_busy/i;
// Out of credit is answered with 401 too, so its words count before the number.
const QUOTA = /quota|insufficient_credits/i;
const TOO_MANY = /\b429\b/;

const kindOf = (detail) => {
  if (PAID.test(detail)) return 'paid';
  if (QUOTA.test(detail)) return 'quota';
  if (KEY.test(detail)) return 'key';
  if (TOO_MANY.test(detail) && !BUSY.test(detail)) return 'quota';
  return 'drop';
};

const REASONS = {
  ElevenLabs: {
    paid: 'ElevenLabs bu ses için ücretli plan istiyor',
    key: 'ElevenLabs anahtarı kabul edilmedi',
    quota: 'ElevenLabs kotası bitti',
    drop: 'ElevenLabs cevap vermiyor',
  },
  Google: {
    paid: 'Google ödeme istiyor',
    key: 'Google anahtarı kabul edilmedi',
    quota: 'Google kotası bitti',
    drop: 'Google cevap vermiyor',
  },
};

/** A failure of ElevenLabs or Google: `account` ones last until the user acts, the others pass. `reason` is for the screen. */
export class VoiceServiceError extends Error {
  constructor(service, detail) {
    const kind = kindOf(detail);
    super(`${service}: ${detail}`);
    this.name = 'VoiceServiceError';
    this.account = kind !== 'drop';
    this.reason = REASONS[service][kind];
  }
}

/** Removes a key from what a service or a socket library says about a failure. */
export const withoutKey = (text, key) => (key ? String(text).split(key).join('***').split(encodeURIComponent(key)).join('***') : String(text));
