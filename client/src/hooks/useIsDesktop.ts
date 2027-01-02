import { useSyncExternalStore } from 'react';

// Same width as --breakpoint-desktop in app.css.
const query = '(min-width: 49.375rem)';

function subscribe(onChange: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export function useIsDesktop() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => true);
}
