import { useDrag } from "@use-gesture/react";
import { useSpring } from "@react-spring/web";
import { useCallback, useRef } from "react";

export const MAGSTRIPE_CARD_CENTER_OFFSET = 20;
export const MAGSTRIPE_GROOVE_ENTRY_PX = 44;

function intersects(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function getCardRect(baseRect, x, y) {
  return {
    left: baseRect.left + x,
    right: baseRect.right + x,
    top: baseRect.top + y,
    bottom: baseRect.bottom + y
  };
}

export function useMagstripeSwipe({
  enabled,
  cardRef,
  slotRef,
  trackRef,
  onDragStart,
  onDragEnd,
  onSwipeComplete
}) {
  const [springs, api] = useSpring(() => ({
    x: 0,
    y: 0,
    config: { mass: 0.8, tension: 260, friction: 26 }
  }));
  const slotOriginRef = useRef(null);
  const gestureRef = useRef(null);
  const lockedRef = useRef(false);
  const callbacksRef = useRef({ onDragStart, onDragEnd, onSwipeComplete });
  callbacksRef.current = { onDragStart, onDragEnd, onSwipeComplete };

  const bind = useDrag(({
    active,
    first,
    last,
    movement: [movementX, movementY],
    cancel
  }) => {
    if (!enabled || lockedRef.current) {
      cancel();
      return;
    }

    const card = cardRef.current;
    const slot = slotRef.current;
    const track = trackRef.current;
    if (!card || !slot || !track) return;

    if (first) {
      const cardRect = card.getBoundingClientRect();
      gestureRef.current = {
        baseRect: {
          ...cardRect,
          left: cardRect.left - springs.x.get(),
          right: cardRect.right - springs.x.get(),
          top: cardRect.top - springs.y.get(),
          bottom: cardRect.bottom - springs.y.get()
        },
        baseX: springs.x.get(),
        baseY: springs.y.get(),
        mode: "approach",
        startMovementX: 0,
        startX: 0,
        maxDistance: 0
      };
      callbacksRef.current.onDragStart?.();
    }

    const gesture = gestureRef.current;
    if (!gesture) return;

    let targetX = gesture.baseX + movementX;
    let targetY = gesture.baseY + movementY;
    const slotRect = slot.getBoundingClientRect();

    if (gesture.mode === "approach") {
      const approachingRect = getCardRect(gesture.baseRect, targetX, targetY);
      const overlapsSlot = intersects(approachingRect, slotRect);
      const nearSlotCenter = Math.abs(
        (approachingRect.top + approachingRect.bottom) / 2
        - (slotRect.top + slotRect.bottom) / 2
      ) <= Math.max(20, slotRect.height * 2);

      const nearReaderEntry = Math.abs(approachingRect.right - slotRect.right) < MAGSTRIPE_GROOVE_ENTRY_PX;
      if ((overlapsSlot && nearSlotCenter) || nearReaderEntry) {
        // Centre card on the groove, offset upward so only the bottom edge sits under
        // the lower housing faceplate — never so low the top gets covered.
        targetY += (slotRect.top + slotRect.bottom - approachingRect.top - approachingRect.bottom) / 2
          - MAGSTRIPE_CARD_CENTER_OFFSET;
        const alignedRect = getCardRect(gesture.baseRect, targetX, targetY);
        const trackRect = track.getBoundingClientRect();
        gesture.mode = "track";
        gesture.startMovementX = movementX;
        gesture.startX = targetX;
        gesture.maxDistance = Math.max(0, alignedRect.right - trackRect.left);
        slotOriginRef.current = { x: targetX, y: targetY };
      }
    } else {
      const distance = Math.max(0, Math.min(gesture.maxDistance, gesture.startMovementX - movementX));
      targetX = gesture.startX - distance;
      targetY = slotOriginRef.current.y;
    }

    if (active) {
      api.start({ x: targetX, y: targetY, immediate: true });
    }

    if (!last) return;
    callbacksRef.current.onDragEnd?.();

    const currentDistance = gesture.mode === "track"
      ? Math.max(0, Math.min(gesture.maxDistance, gesture.startMovementX - movementX))
      : 0;
    const reachedExit = gesture.mode === "track"
      && currentDistance >= gesture.maxDistance - 2;
    const successful = reachedExit;

    if (gesture.mode === "approach") {
      gestureRef.current = null;
      return;
    }

    lockedRef.current = true;
    if (successful) {
      const exitX = gesture.startX - gesture.maxDistance;
      if (Math.abs(springs.x.get() - exitX) < 0.5) {
        lockedRef.current = false;
        callbacksRef.current.onSwipeComplete?.();
        gestureRef.current = null;
        return;
      }

      api.start({
        x: exitX,
        y: slotOriginRef.current.y,
        immediate: false,
        config: { mass: 0.8, tension: 300, friction: 28 },
        onRest: ({ finished }) => {
          if (!finished) return;
          lockedRef.current = false;
          callbacksRef.current.onSwipeComplete?.();
        }
      });
    } else {
      api.start({
        x: 0,
        y: 0,
        immediate: false,
        config: { mass: 0.55, tension: 520, friction: 20 },
        onRest: ({ finished }) => {
          if (finished) lockedRef.current = false;
        }
      });
    }
    gestureRef.current = null;
  }, {
    rubberband: false,
    filterTaps: true,
    pointer: { touch: true },
    from: () => [0, 0]
  });

  const reset = useCallback((onRest, immediate = false) => {
    lockedRef.current = !immediate;
    api.start({
      x: 0,
      y: 0,
      immediate,
      config: { mass: 0.7, tension: 360, friction: 24 },
      onRest: ({ finished }) => {
        if (!finished) return;
        lockedRef.current = false;
        slotOriginRef.current = null;
        onRest?.();
      }
    });
  }, [api]);

  return {
    bind,
    style: { x: springs.x, y: springs.y },
    reset
  };
}
