import { useCallback, useState } from 'react';

export type BoardViewMode = 'default' | 'swimlanes' | 'list';

const MODES: readonly BoardViewMode[] = ['default', 'swimlanes', 'list'];

export function useBoardViewMode(): [BoardViewMode, (mode: BoardViewMode) => void] {
  const [mode, setModeState] = useState<BoardViewMode>(() => {
    try {
      const saved = localStorage.getItem('muster_board_view_mode');
      return MODES.find((mode) => mode === saved) ?? 'default';
    } catch {
      return 'default';
    }
  });

  const setMode = useCallback((nextMode: BoardViewMode) => {
    setModeState(nextMode);
    try {
      localStorage.setItem('muster_board_view_mode', nextMode);
    } catch (error) {
      console.error('Failed to save board view mode preference:', error);
    }
  }, []);

  return [mode, setMode];
}
