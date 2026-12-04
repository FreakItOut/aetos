import { useEffect, useState } from 'react';

export const COARSE_POINTER_QUERY = '(hover: none), (pointer: coarse)';

function matches(query: string): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches
  );
}

/** Touch-Geräte ohne zuverlässigen Hover (auch Stylus/Coarse Pointer). */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(() => matches(COARSE_POINTER_QUERY));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(COARSE_POINTER_QUERY);
    const update = (): void => setCoarse(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);

  return coarse;
}
