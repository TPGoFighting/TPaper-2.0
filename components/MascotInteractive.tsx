'use client';

import React from 'react';
import { AnimatePresence, motion, useReducedMotion, useSpring } from 'framer-motion';

const poses = {
  idle: 'greet',
  greet: 'greet',
  uploading: 'greet',
  understanding: 'think',
  think: 'think',
  designing: 'spark',
  notes: 'notes',
  generating: 'notes',
  focus: 'focus',
  qa: 'focus',
  ready: 'like',
  like: 'like',
  spark: 'spark',
  read: 'read',
  phone: 'phone',
  error: 'think',
} as const;

const sizeClasses = {
  sm: 'size-16',
  md: 'size-24 sm:size-28',
  lg: 'size-36 sm:size-44',
};

const poseSpring = { type: 'spring', stiffness: 320, damping: 24 } as const;

interface MascotProps {
  state?: keyof typeof poses;
  size?: keyof typeof sizeClasses;
  showSpeech?: boolean;
  speechText?: string;
}

export function MascotInteractive({
  state = 'idle',
  size = 'md',
  showSpeech = true,
  speechText,
}: MascotProps) {
  const reducedMotion = useReducedMotion();
  const tilt = useSpring(0, poseSpring);
  const pose = poses[state];
  const speech = speechText;

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (reducedMotion || event.pointerType !== 'mouse') return;

    const { left, width } = event.currentTarget.getBoundingClientRect();
    tilt.set(((event.clientX - left) / width - 0.5) * 8);
  }

  return (
    <div className="inline-flex select-none flex-col items-center">
      {showSpeech && speech && (
        <p className="mb-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-center text-xs font-semibold text-ink-secondary">
          {speech}
        </p>
      )}

      <div
        className={sizeClasses[size]}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => tilt.set(0)}
      >
        <motion.div className="size-full" style={{ rotate: reducedMotion ? 0 : tilt }}>
          <div className="mascot-float relative size-full">
            <AnimatePresence initial={false}>
              <motion.picture
                key={pose}
                className="absolute inset-0"
                initial={reducedMotion ? false : { opacity: 0, transform: 'translateY(4px) scale(0.96)' }}
                animate={{ opacity: 1, transform: 'translateY(0px) scale(1)' }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, transform: 'translateY(-4px) scale(0.96)' }}
                transition={reducedMotion ? { duration: 0 } : poseSpring}
              >
                <source srcSet={`/brand/mascot-${pose}.webp`} type="image/webp" />
                <img
                  src={`/brand/mascot-${pose}.png`}
                  alt=""
                  loading="eager"
                  decoding="async"
                  className="size-full object-contain"
                />
              </motion.picture>
            </AnimatePresence>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
