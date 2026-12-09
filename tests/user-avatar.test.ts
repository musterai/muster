import { describe, expect, it } from 'vitest';
import { initialsOf } from '../src/web/components/UserAvatar.js';

describe('initialsOf', () => {
  it('takes the first and last word', () => {
    expect(initialsOf('Alexandra Vandermeer')).toBe('AV');
    expect(initialsOf('Jan van der Berg')).toBe('JB');
  });

  it('uses one letter for a single word', () => {
    expect(initialsOf('operator')).toBe('O');
  });

  it('ignores extra whitespace and keeps whole characters', () => {
    expect(initialsOf('  Émile   Zola ')).toBe('ÉZ');
    expect(initialsOf('😀 Smile')).toBe('😀S');
  });

  it('falls back to a question mark for an empty name', () => {
    expect(initialsOf('   ')).toBe('?');
  });
});
