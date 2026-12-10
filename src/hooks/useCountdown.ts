import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

export function useCountdown(
  initialSeconds: number,
  running: boolean,
  onElapsed: () => void,
): [number, (seconds: number) => void] {
  const [seconds, setSeconds] = useState(initialSeconds);
  const [revision, setRevision] = useState(0);
  const clock = useRef({ remainingMs: initialSeconds * 1000 });
  const elapsed = useEffectEvent(onElapsed);

  const reset = useCallback((duration: number) => {
    clock.current = { remainingMs: duration * 1000 };
    setSeconds(duration);
    setRevision((previous) => previous + 1);
  }, []);

  useEffect(() => {
    if (!running) {
      return;
    }

    const countdown = clock.current;
    const deadline = Date.now() + countdown.remainingMs;
    let timeout: number;
    let finished = false;

    const tick = () => {
      if (finished || clock.current !== countdown) {
        return;
      }
      const remaining = Math.max(0, deadline - Date.now());
      setSeconds(Math.ceil(remaining / 1000));
      if (remaining === 0) {
        finished = true;
        countdown.remainingMs = 0;
        elapsed();
        return;
      }
      timeout = window.setTimeout(tick, remaining % 1000 || 1000);
    };

    const syncWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        window.clearTimeout(timeout);
        tick();
      }
    };

    timeout = window.setTimeout(
      tick,
      countdown.remainingMs % 1000 || Math.min(countdown.remainingMs, 1000),
    );
    document.addEventListener('visibilitychange', syncWhenVisible);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener('visibilitychange', syncWhenVisible);
      if (!finished) {
        countdown.remainingMs = Math.max(0, deadline - Date.now());
      }
    };
  }, [running, revision]);

  return [seconds, reset];
}
