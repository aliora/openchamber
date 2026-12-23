import { describe, expect, it } from 'vitest';

import { guardCard } from './guard-card.js';

const actionOf = (tool) => guardCard({ rule: 'send-outside', tool }).fields.find(({ label }) => label === 'İşlem')?.value;

describe('guardCard action', () => {
  it('names a known action in Turkish, however the connector spells it', () => {
    expect(actionOf('mcp__claude_ai_Gmail__send_message')).toBe('Mesaj gönderme');
    expect(actionOf('mcp__market__placeOrder')).toBe('Sipariş verme');
  });

  it('keeps the own name of an action it does not know, even next to a known one', () => {
    expect(actionOf('mcp__mail__send_message_to_all')).toBe('send message to all');
    expect(actionOf('mcp__mail__frobnicate_inbox')).toBe('frobnicate inbox');
  });

  it('has no action row for a tool outside a connector', () => {
    expect(actionOf('Bash')).toBeUndefined();
  });
});
