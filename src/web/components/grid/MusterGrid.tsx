// File: src/web/components/grid/MusterGrid.tsx
//
// The one place Muster configures Stramien. Every table in the app renders
// this component, so the feature set, the look and the defaults stay the same
// everywhere and a Stramien upgrade is reviewed here.
//
// It uses Stramien's modular entry with only the features Muster uses, which
// keeps the lazily loaded grid chunk well below the full build. Import grid
// helpers (column presets, types) from '@stramien/react/modular' too: mixing
// in '@stramien/react' would bundle the full build a second time.

import '@stramien/core/styles.css';
import './grid-theme.css';
import React from 'react';
import {
  StramienGrid,
  columnMenuModule,
  filterPopoverModule,
  masterDetailModule,
  type ColDef,
  type GridModule,
  type StramienGridProps,
} from '@stramien/react/modular';
import { useTheme } from '../../ThemeContext.js';

/**
 * Header filter popovers (filter: 'text' | 'set'), the column menu (sort,
 * pin, hide, column summary) and expandable detail rows. Read once, when a
 * grid is created.
 */
// Typed `any` so one module list serves grids of every row type: Stramien
// types a module list per row type (GridModule<TData>), and the exported
// modules are GridModule<unknown>, which a typed grid does not accept.
const MODULES: GridModule<any>[] = [filterPopoverModule, columnMenuModule, masterDetailModule];

const DEFAULT_COL_DEF: Partial<ColDef<any>> = { sortable: true, resizable: true, movable: true };

const FILL = { height: '100%' };

export type MusterGridProps<TData> = Omit<StramienGridProps<TData>, 'modules' | 'theme'>;

export function MusterGrid<TData>(props: MusterGridProps<TData>) {
  const { theme } = useTheme();
  return (
    <StramienGrid<TData>
      modules={MODULES}
      theme={theme.mode}
      density="compact"
      // The UI is English; numbers and the search syntax follow it instead
      // of the browser's language.
      locale="en-US"
      defaultColDef={DEFAULT_COL_DEF}
      // No fitColumns: since Stramien 0.21 it only widens columns, so a narrow
      // screen scrolls sideways. Each grid gives its main text column flex: 1
      // instead, which takes the room that is left and shrinks to its minWidth.
      columnChooser
      style={FILL}
      {...props}
    />
  );
}
