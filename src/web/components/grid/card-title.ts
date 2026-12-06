// File: src/web/components/grid/card-title.ts

/**
 * Gives a column's text two lines when it is a card's title on a phone. The
 * grid sizes every card alike and reserves a second title line only for a
 * subtitle below it; an empty one reserves the line, and grid-theme.css lets
 * the title wrap into it. In the table it changes nothing.
 */
export const TWO_LINE_CARD_TITLE = { cellSubtitle: () => null, cellSubtitlePosition: 'below' as const };
