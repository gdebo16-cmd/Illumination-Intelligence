'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** How close to the bottom (px) counts as "still at the latest". */
const NEAR = 80;

/**
 * Stick the message list to the latest only while the reader is already near the bottom.
 * Scrolling up stops the follow; jumpToLatest() smooth-scrolls down and starts following again.
 * Ignores auto-scroll while a finger or pointer is dragging, so iPhone scrolling isn't yanked.
 */
export function useStickToLatest(listRef: RefObject<HTMLElement | null>, deps: unknown[]) {
  const sticky = useRef(true);
  const pointing = useRef(false);
  const [away, setAway] = useState(false);

  const nearBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;
  }, [listRef]);

  const sync = useCallback(() => {
    const near = nearBottom();
    sticky.current = near;
    setAway(!near);
  }, [nearBottom]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onScroll = () => sync();
    const down = () => { pointing.current = true; };
    const up = () => { pointing.current = false; sync(); };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('touchstart', down, { passive: true });
    el.addEventListener('pointerdown', down, { passive: true });
    el.addEventListener('touchend', up, { passive: true });
    el.addEventListener('touchcancel', up, { passive: true });
    el.addEventListener('pointerup', up, { passive: true });
    el.addEventListener('pointercancel', up, { passive: true });
    sync();
    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('touchstart', down);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('touchend', up);
      el.removeEventListener('touchcancel', up);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  }, [listRef, sync]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || !sticky.current || pointing.current) return;
    el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follow these chat updates only while stuck to the bottom
  }, deps);

  const jumpToLatest = useCallback((settle = false) => {
    sticky.current = true;
    setAway(false);
    const go = () => {
      const el = listRef.current;
      if (!el) return;
      if (settle) el.scrollTop = el.scrollHeight;
      else el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    };
    go();
    if (settle) {
      window.setTimeout(go, 150);
      window.setTimeout(go, 400);
    }
  }, [listRef]);

  return { away, jumpToLatest };
}