'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** How close to the bottom (px) counts as "still at the latest". */
const NEAR = 80;

/**
 * Stick the message list to the latest only while the reader is already near the bottom.
 * A user scroll (wheel, touch, or moving more than NEAR px away) turns follow off and
 * keeps it off until they jump to latest or scroll back to the bottom themselves.
 * Programmatic scrolls never flip that state. Auto-follow is instant, not smooth,
 * so iPhone momentum scrolling isn't yanked mid-flick.
 */
export function useStickToLatest(listRef: RefObject<HTMLElement | null>, deps: unknown[]) {
  const sticky = useRef(true);
  const userScrolling = useRef(false);
  const ignoreUntil = useRef(0);
  const settleTimer = useRef(0);
  const [away, setAway] = useState(false);

  const nearBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;
  }, [listRef]);

  const pinToBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    // Ignore the scroll event this assignment fires, and any late iOS echo of it.
    ignoreUntil.current = performance.now() + 100;
    el.scrollTop = el.scrollHeight;
  }, [listRef]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    const markUser = () => {
      userScrolling.current = true;
      if (settleTimer.current) window.clearTimeout(settleTimer.current);
    };

    const endUserSoon = () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current);
      // Wait out iOS momentum so a mid-flick content update can't yank the list down.
      settleTimer.current = window.setTimeout(() => {
        userScrolling.current = false;
        settleTimer.current = 0;
      }, 400);
    };

    const dropFollow = () => {
      if (!sticky.current) return;
      sticky.current = false;
      setAway(true);
    };

    const onScroll = () => {
      if (performance.now() < ignoreUntil.current) return;
      if (userScrolling.current) endUserSoon();
      const near = nearBottom();
      if (!near) {
        dropFollow();
        return;
      }
      // Only a user scroll back to the bottom turns follow back on.
      if (userScrolling.current && !sticky.current) {
        sticky.current = true;
        setAway(false);
      }
    };

    const onWheel = (e: WheelEvent) => {
      markUser();
      if (e.deltaY < 0 || !nearBottom()) dropFollow();
      endUserSoon();
    };

    const onTouchMove = () => {
      markUser();
      const node = listRef.current;
      if (node && node.scrollHeight - node.scrollTop - node.clientHeight > 0) dropFollow();
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', markUser, { passive: true });
    el.addEventListener('pointerdown', markUser, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', endUserSoon, { passive: true });
    el.addEventListener('touchcancel', endUserSoon, { passive: true });
    el.addEventListener('pointerup', endUserSoon, { passive: true });
    el.addEventListener('pointercancel', endUserSoon, { passive: true });

    return () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', markUser);
      el.removeEventListener('pointerdown', markUser);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', endUserSoon);
      el.removeEventListener('touchcancel', endUserSoon);
      el.removeEventListener('pointerup', endUserSoon);
      el.removeEventListener('pointercancel', endUserSoon);
    };
  }, [listRef, nearBottom]);

  useEffect(() => {
    if (!sticky.current || userScrolling.current) return;
    pinToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follow these chat updates only while stuck to the bottom
  }, deps);

  const jumpToLatest = useCallback((settle = false) => {
    sticky.current = true;
    setAway(false);
    const go = () => pinToBottom();
    go();
    if (settle) {
      window.setTimeout(go, 150);
      window.setTimeout(go, 400);
    }
  }, [pinToBottom]);

  return { away, jumpToLatest };
}