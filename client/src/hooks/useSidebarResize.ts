import { useEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';

const min = 224;

export function useSidebarResize() {
  const [viewport, setViewport] = useState(() => typeof window === 'undefined' ? 1024 : window.innerWidth);
  const [preferred, setPreferred] = useState<number>();
  const max = Math.max(min, Math.min(506, viewport - 484));
  const width = Math.min(max, preferred ?? Math.max(278, Math.round(viewport * 0.3)));

  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  function toggle() {
    setPreferred(width ? 0 : undefined);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const x = event.clientX - event.currentTarget.parentElement!.getBoundingClientRect().left;
    setPreferred(x < 150 ? 0 : Math.min(max, Math.max(min, Math.round(x))));
  }

  function onKeyDown(event: KeyboardEvent) {
    switch (event.key) {
      case 'Enter': toggle(); break;
      case 'ArrowLeft': setPreferred(width <= min ? 0 : Math.max(min, width - 16)); break;
      case 'ArrowRight': setPreferred(Math.min(max, Math.max(min, width + 16))); break;
      default: return;
    }
    event.preventDefault();
  }

  return {
    width,
    separator: {
      'aria-valuemin': 0,
      'aria-valuemax': max,
      'aria-valuenow': width,
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove,
      onDoubleClick: toggle,
      onKeyDown,
    },
  };
}
