// File: src/web/components/UserAvatar.tsx
//
// Initials in a circle, tinted with the `user` entity colour (DESIGN_LANGUAGE.md §5)
// so it reads as the same kind of thing as a PrincipalChip without repeating
// the whole name. Decorative: callers put the name in an accessible label.

import React from 'react';

/** "Alexandra Vandermeer" → "AV", "operator" → "O". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = Array.from(words[0])[0] ?? '';
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? '') : '';
  return (first + last).toUpperCase();
}

export const UserAvatar: React.FC<{ name: string; size?: 'sm' | 'lg' }> = ({ name, size = 'sm' }) => (
  <span
    aria-hidden="true"
    className={`muster-badge-entity muster-entity-user inline-flex items-center justify-center shrink-0 rounded-full border font-bold leading-none select-none ${
      size === 'lg' ? 'w-10 h-10 text-sm' : 'w-7 h-7 text-[11px]'
    }`}
  >
    {initialsOf(name)}
  </span>
);
