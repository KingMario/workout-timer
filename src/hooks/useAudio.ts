'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const ABSOLUTE_URL_PATTERN = /^[a-z][a-z\d+\-.]*:|^\//i;
const WORKOUT_MUSIC_PATH = 'audio/workout-bgm.mp3';
const WORKOUT_MUSIC_VOLUME = 0.35;
const WORKOUT_MUSIC_DUCKED_VOLUME = 0.07;
const RECORDED_AUDIO_START_TIMEOUT_MS = 8000;
const DING_FREQUENCY_HZ = 880;
const DING_DURATION_SECONDS = 0.5;
const DING_REPEAT_DELAY_SECONDS = 0.3;
const DING_SAMPLE_RATE = 22050;
const SERVICE_WORKER_READY_TIMEOUT_MS = 3000;
const RECORDED_AUDIO_CACHE_CONCURRENCY = 4;
const cachedAudioFetchPaths = new Set<string>();
const preloadedAudioPaths = new Set<string>();
const dingDataUrls = new Map<number, string>();

type NoSleepLike = {
  enable: () => Promise<void> | void;
  disable: () => void;
};

// Module-level NoSleep singleton — shared across all useAudio consumers
// (WorkoutTab, PeriodicTab, etc.) so a disable from any hook can cancel
// any in-flight or completed enable, regardless of which instance owns
// the underlying NoSleep object.
const noSleepModule: {
  importPromise: Promise<typeof import('nosleep.js').default> | null;
  instance: NoSleepLike | null;
  generation: number;
  desiredEnabled: boolean;
} = {
  importPromise: null,
  instance: null,
  generation: 0,
  desiredEnabled: false,
};

const loadNoSleep = () => {
  if (!noSleepModule.importPromise) {
    noSleepModule.importPromise = import('nosleep.js').then(
      (mod) => mod.default,
    );
  }
  return noSleepModule.importPromise;
};

const isAppleMobileDevice = () => {
  if (typeof navigator === 'undefined') {
    return false;
  }

  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
};

const writeAscii = (view: DataView, offset: number, value: string) => {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
};

const getDingDataUrl = (dingCount = 1) => {
  const cached = dingDataUrls.get(dingCount);
  if (cached) {
    return cached;
  }

  const totalDuration =
    DING_DURATION_SECONDS + (dingCount - 1) * DING_REPEAT_DELAY_SECONDS;
  const sampleCount = Math.floor(totalDuration * DING_SAMPLE_RATE);
  const dataSize = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, DING_SAMPLE_RATE, true);
  view.setUint32(28, DING_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < sampleCount; i += 1) {
    const time = i / DING_SAMPLE_RATE;
    let sample = 0;
    for (let dingIndex = 0; dingIndex < dingCount; dingIndex += 1) {
      const localTime = time - dingIndex * DING_REPEAT_DELAY_SECONDS;
      if (localTime < 0 || localTime > DING_DURATION_SECONDS) {
        continue;
      }
      const envelope =
        0.5 *
        Math.exp((Math.log(0.00001 / 0.5) * localTime) / DING_DURATION_SECONDS);
      sample +=
        Math.sin(2 * Math.PI * DING_FREQUENCY_HZ * localTime) * envelope;
    }
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const dataUrl = `data:audio/wav;base64,${btoa(binary)}`;
  dingDataUrls.set(dingCount, dataUrl);
  return dataUrl;
};

const playAppleMobileDing = async (audio: HTMLAudioElement, dingCount = 1) => {
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch {}
  audio.src = getDingDataUrl(dingCount);
  audio.preload = 'auto';
  audio.setAttribute?.('playsinline', 'true');
  await audio.play();
};

const waitForServiceWorkerRuntimeCache = async () => {
  if (
    process.env.NODE_ENV !== 'production' ||
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }

  const timeout = () =>
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, SERVICE_WORKER_READY_TIMEOUT_MS);
    });

  await Promise.race([
    navigator.serviceWorker.ready.then(() => undefined).catch(() => undefined),
    timeout(),
  ]);

  if (navigator.serviceWorker.controller) {
    return;
  }

  let cleanupControllerChange = () => {};
  const controllerChanged = new Promise<void>((resolve) => {
    const handleControllerChange = () => {
      cleanupControllerChange();
      resolve();
    };
    cleanupControllerChange = () => {
      navigator.serviceWorker.removeEventListener(
        'controllerchange',
        handleControllerChange,
      );
    };
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      handleControllerChange,
    );
  });

  await Promise.race([
    controllerChanged,
    timeout().then(() => {
      cleanupControllerChange();
    }),
  ]);
};

const runWithConcurrency = async (
  tasks: Array<() => Promise<void>>,
  concurrency: number,
) => {
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, tasks.length) },
    async () => {
      while (nextIndex < tasks.length) {
        const task = tasks[nextIndex];
        nextIndex += 1;
        await task();
      }
    },
  );

  await Promise.allSettled(workers);
};

const enableNoSleepModule = async () => {
  if (typeof window === 'undefined') {
    return;
  }

  const generation = ++noSleepModule.generation;
  noSleepModule.desiredEnabled = true;
  if (!noSleepModule.instance) {
    try {
      const NoSleepCtor = await loadNoSleep();
      // A disable that arrived during import — abort before creating the
      // NoSleep instance so we don't leak one.
      if (generation !== noSleepModule.generation) {
        return;
      }
      noSleepModule.instance = new NoSleepCtor();
    } catch {
      return;
    }
  }

  if (generation !== noSleepModule.generation) {
    return;
  }

  try {
    await noSleepModule.instance.enable();
    // Post-await defensive disable: if a disable arrived during
    // instance.enable(), disable() already ran synchronously and is the
    // primary fix. The rollback here covers the narrow race where
    // disable() completed before enable() actually toggled media state.
    if (
      generation !== noSleepModule.generation &&
      !noSleepModule.desiredEnabled
    ) {
      try {
        noSleepModule.instance.disable();
      } catch {}
    }
  } catch {}
};

const disableNoSleepModule = () => {
  noSleepModule.generation += 1;
  noSleepModule.desiredEnabled = false;
  if (noSleepModule.instance) {
    try {
      noSleepModule.instance.disable();
    } catch {}
  }
};

const isAbortError = (error: unknown) => {
  if (error instanceof DOMException) {
    return error.name === 'AbortError';
  }

  if (typeof error !== 'object' || error === null) {
    return false;
  }

  return 'name' in error && (error as { name?: unknown }).name === 'AbortError';
};

const resolveAudioPath = (filePath: string) => {
  if (ABSOLUTE_URL_PATTERN.test(filePath) || typeof window === 'undefined') {
    return filePath;
  }

  const nextScript = Array.from(document.scripts).find((script) =>
    script.src.includes('/_next/'),
  );
  if (nextScript) {
    const nextIndex = nextScript.src.indexOf('/_next/');
    if (nextIndex > -1) {
      return `${nextScript.src.slice(0, nextIndex)}/${filePath}`;
    }
  }

  const [basePath = ''] = window.location.pathname.split('/').filter(Boolean);
  const pathPrefix = basePath ? `/${basePath}` : '';
  return `${window.location.origin}${pathPrefix}/${filePath}`;
};

const pauseWorkoutMusic = (audio: HTMLAudioElement, reset: boolean) => {
  audio.pause();
  if (reset) {
    audio.currentTime = 0;
  }
};

export interface SpeechSegment {
  text: string;
  audio?: string | string[];
}

interface SpeechCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
}

export function useAudio(ttsEnabled = true) {
  const audioCtxRef = useRef<AudioContext | null>(null);
  const workoutMusicRef = useRef<{
    audio: HTMLAudioElement;
    source: MediaElementAudioSourceNode;
    gain: GainNode;
  } | null>(null);
  const speakTimeoutRef = useRef<number | null>(null);
  const dingTimeoutRef = useRef<number | null>(null);
  const musicCueTimeoutRef = useRef<number | null>(null);
  const endCallbackTimeoutRef = useRef<number | null>(null);
  const recordedAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackIdRef = useRef(0);
  const currentAudioCancelRef = useRef<(() => void) | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isCuePlaying, setIsCuePlaying] = useState(false);

  const clearMusicCueTimeout = useCallback(() => {
    if (musicCueTimeoutRef.current !== null) {
      clearTimeout(musicCueTimeoutRef.current);
      musicCueTimeoutRef.current = null;
    }
  }, []);

  const getRecordedAudio = useCallback(() => {
    if (typeof window === 'undefined') {
      return null;
    }

    if (!recordedAudioRef.current) {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.setAttribute?.('playsinline', 'true');
      recordedAudioRef.current = audio;
    }

    return recordedAudioRef.current;
  }, []);

  const preloadRecordedAudio = useCallback((audioPath: string | string[]) => {
    if (typeof document === 'undefined') {
      return;
    }

    const audioPaths = Array.isArray(audioPath) ? audioPath : [audioPath];
    audioPaths.filter(Boolean).forEach((path) => {
      const resolvedPath = resolveAudioPath(path);
      if (preloadedAudioPaths.has(resolvedPath)) {
        return;
      }

      preloadedAudioPaths.add(resolvedPath);
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = 'audio';
      link.href = resolvedPath;
      document.head.appendChild(link);
    });
  }, []);

  const cacheRecordedAudio = useCallback(
    async (audioPath: string | string[]) => {
      if (typeof window === 'undefined') {
        return;
      }

      const audioPaths = Array.isArray(audioPath) ? audioPath : [audioPath];
      await waitForServiceWorkerRuntimeCache();
      const fetchTasks = audioPaths.filter(Boolean).map((path) => async () => {
        const resolvedPath = resolveAudioPath(path);
        if (cachedAudioFetchPaths.has(resolvedPath)) {
          return;
        }

        cachedAudioFetchPaths.add(resolvedPath);
        await fetch(resolvedPath, { cache: 'force-cache' });
      });

      await runWithConcurrency(fetchTasks, RECORDED_AUDIO_CACHE_CONCURRENCY);
    },
    [],
  );

  const cancelCurrentAudio = useCallback(() => {
    if (currentAudioCancelRef.current) {
      currentAudioCancelRef.current();
      currentAudioCancelRef.current = null;
    }
  }, []);

  const beginPlayback = useCallback(() => {
    playbackIdRef.current += 1;
    cancelCurrentAudio();
    if (endCallbackTimeoutRef.current) {
      clearTimeout(endCallbackTimeoutRef.current);
      endCallbackTimeoutRef.current = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    return playbackIdRef.current;
  }, [cancelCurrentAudio]);

  const isCurrentPlayback = useCallback(
    (playbackId: number) => playbackIdRef.current === playbackId,
    [],
  );

  useEffect(() => {
    return () => {
      if (speakTimeoutRef.current) {
        clearTimeout(speakTimeoutRef.current);
        speakTimeoutRef.current = null;
      }
      if (dingTimeoutRef.current) {
        clearTimeout(dingTimeoutRef.current);
        dingTimeoutRef.current = null;
      }
      clearMusicCueTimeout();
      if (endCallbackTimeoutRef.current) {
        clearTimeout(endCallbackTimeoutRef.current);
        endCallbackTimeoutRef.current = null;
      }
      disableNoSleepModule();
      playbackIdRef.current += 1;
      cancelCurrentAudio();
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, [cancelCurrentAudio, clearMusicCueTimeout]);

  // Page-close fallback. The unmount cleanup above handles mode-switch
  // (page.tsx mounts tabs conditionally on the active mode). This
  // listener covers the case where the tab is closed while a hook is
  // still mounted. Listeners are removed on unmount and the body is
  // idempotent, so per-mount registration is safe.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleBeforeUnload = () => {
      disableNoSleepModule();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  const initAudio = useCallback(() => {
    if (typeof window === 'undefined' || audioCtxRef.current) {
      return;
    }
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (AudioContextClass) {
      audioCtxRef.current = new AudioContextClass();
    }
  }, []);

  const unlockAudio = useCallback(async () => {
    if (!audioCtxRef.current) {
      initAudio();
    }
    const ctx = audioCtxRef.current;
    if (ctx) {
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
      } catch {}
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      try {
        source.start(0);
      } catch {}
    }

    getRecordedAudio();
  }, [getRecordedAudio, initAudio]);

  const startWorkoutMusic = useCallback((ducked: boolean) => {
    const ctx = audioCtxRef.current;
    if (!ctx || typeof ctx.createMediaElementSource !== 'function') {
      return;
    }

    try {
      if (!workoutMusicRef.current) {
        const audio = new Audio();
        audio.loop = true;
        const source = ctx.createMediaElementSource(audio);
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(ctx.destination);
        audio.src = resolveAudioPath(WORKOUT_MUSIC_PATH);
        workoutMusicRef.current = { audio, source, gain };
      }

      const { audio, gain } = workoutMusicRef.current;
      const isCuePending = musicCueTimeoutRef.current !== null;
      if (isCuePending) {
        setIsCuePlaying(true);
      }
      gain.gain.cancelScheduledValues(ctx.currentTime);
      gain.gain.setValueAtTime(
        ducked || isCuePending
          ? WORKOUT_MUSIC_DUCKED_VOLUME
          : WORKOUT_MUSIC_VOLUME,
        ctx.currentTime,
      );
      void audio.play().catch(() => {});
    } catch {
      // Music is optional when the browser cannot set up the audio route.
    }
  }, []);

  const duckMusicForCue = useCallback(
    (duration: number) => {
      clearMusicCueTimeout();
      if (workoutMusicRef.current) {
        setIsCuePlaying(true);
      }
      musicCueTimeoutRef.current = window.setTimeout(() => {
        musicCueTimeoutRef.current = null;
        if (workoutMusicRef.current) {
          setIsCuePlaying(false);
        }
      }, duration * 1000);
      return musicCueTimeoutRef.current;
    },
    [clearMusicCueTimeout],
  );

  const stopWorkoutMusic = useCallback((reset = false) => {
    const audio = workoutMusicRef.current?.audio;
    if (audio) {
      pauseWorkoutMusic(audio, reset);
    }
  }, []);

  useEffect(() => {
    return () => {
      const music = workoutMusicRef.current;
      if (music) {
        music.audio.pause();
        music.audio.removeAttribute('src');
        music.audio.load();
        music.source.disconnect();
        music.gain.disconnect();
        workoutMusicRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const ctx = audioCtxRef.current;
    const gain = workoutMusicRef.current?.gain.gain;
    if (ctx && gain) {
      gain.cancelScheduledValues(ctx.currentTime);
      gain.setTargetAtTime(
        isSpeaking || isCuePlaying
          ? WORKOUT_MUSIC_DUCKED_VOLUME
          : WORKOUT_MUSIC_VOLUME,
        ctx.currentTime,
        0.03,
      );
    }
  }, [isCuePlaying, isSpeaking]);

  const playMobileCue = useCallback(
    async (audio: HTMLAudioElement, count: number) => {
      const duration =
        DING_DURATION_SECONDS + (count - 1) * DING_REPEAT_DELAY_SECONDS;
      const cue = duckMusicForCue(duration + 1);
      try {
        await playAppleMobileDing(audio, count);
        if (cue === musicCueTimeoutRef.current) {
          duckMusicForCue(duration);
        }
      } catch {
        if (cue === musicCueTimeoutRef.current) {
          clearMusicCueTimeout();
          setIsCuePlaying(false);
        }
      }
    },
    [clearMusicCueTimeout, duckMusicForCue],
  );

  const playDing = useCallback(async () => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      if (isAppleMobileDevice()) {
        const audio = getRecordedAudio();
        if (audio) {
          await playMobileCue(audio, 1);
        }
        return;
      }

      if (!audioCtxRef.current) {
        initAudio();
      }
      const ctx = audioCtxRef.current;
      if (!ctx) {
        return;
      }
      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          return;
        }
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.5, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.00001, ctx.currentTime + 0.5);
      duckMusicForCue(DING_DURATION_SECONDS);
      osc.start();
      osc.stop(ctx.currentTime + 0.5);
      window.setTimeout(() => {
        try {
          osc.disconnect();
        } catch {}
        try {
          gain.disconnect();
        } catch {}
      }, 800);
    } catch {
      // ignore
    }
  }, [duckMusicForCue, getRecordedAudio, initAudio, playMobileCue]);

  const tryPlayFile = useCallback(
    async (
      filePath: string,
      playbackId: number,
    ): Promise<'played' | 'failed' | 'cancelled'> => {
      return new Promise((resolve) => {
        if (!isCurrentPlayback(playbackId)) {
          resolve('cancelled');
          return;
        }

        const resolvedPath = resolveAudioPath(filePath);
        const audio = getRecordedAudio();
        if (!audio) {
          resolve('failed');
          return;
        }
        let settled = false;
        let timeoutId: number | null = null;

        const stopAudio = () => {
          try {
            audio.pause();
            audio.currentTime = 0;
          } catch {}
        };

        const onEnded = () => {
          cleanup();
          resolve(isCurrentPlayback(playbackId) ? 'played' : 'cancelled');
        };

        const onError = () => {
          cleanup();
          stopAudio();
          resolve(isCurrentPlayback(playbackId) ? 'failed' : 'cancelled');
        };

        const cleanup = () => {
          if (settled) {
            return;
          }
          settled = true;
          if (timeoutId !== null) {
            clearTimeout(timeoutId);
          }
          audio.removeEventListener('ended', onEnded);
          audio.removeEventListener('error', onError);
          if (currentAudioCancelRef.current === cancelAudio) {
            currentAudioCancelRef.current = null;
          }
        };

        const cancelAudio = () => {
          cleanup();
          stopAudio();
          resolve('cancelled');
        };

        audio.addEventListener('ended', onEnded);
        audio.addEventListener('error', onError);
        currentAudioCancelRef.current = cancelAudio;

        timeoutId = window.setTimeout(() => {
          cleanup();
          stopAudio();
          resolve(isCurrentPlayback(playbackId) ? 'failed' : 'cancelled');
        }, RECORDED_AUDIO_START_TIMEOUT_MS);

        try {
          audio.pause();
          audio.currentTime = 0;
          audio.src = resolvedPath;
        } catch {
          cleanup();
          resolve(isCurrentPlayback(playbackId) ? 'failed' : 'cancelled');
          return;
        }

        audio
          .play()
          .then(() => {
            if (settled) {
              stopAudio();
              return;
            }
            if (timeoutId !== null) {
              clearTimeout(timeoutId);
              timeoutId = null;
            }
          })
          .catch((e) => {
            const wasAbort = isAbortError(e);
            if (!wasAbort) {
              console.warn(`Failed to play audio file ${resolvedPath}:`, e);
            }
            cleanup();
            stopAudio();
            resolve(
              isCurrentPlayback(playbackId) && !wasAbort
                ? 'failed'
                : 'cancelled',
            );
          });
      });
    },
    [getRecordedAudio, isCurrentPlayback],
  );

  const tryPlayFiles = useCallback(
    async (
      filePaths: string[],
      playbackId: number,
    ): Promise<'played' | 'failed' | 'cancelled'> => {
      if (filePaths.length === 0) {
        return 'failed';
      }

      for (const filePath of filePaths) {
        const status = await tryPlayFile(filePath, playbackId);
        if (status !== 'played') {
          return status;
        }
      }

      return 'played';
    },
    [tryPlayFile],
  );

  // Function to play a pre-recorded MP3 file if available
  const playRecordedAudio = useCallback(
    async (
      audioPath: string | string[] | undefined,
      playbackId: number,
    ): Promise<'played' | 'failed' | 'cancelled'> => {
      if (typeof window === 'undefined') {
        return 'failed';
      }

      try {
        if (audioPath) {
          const audioPaths = Array.isArray(audioPath) ? audioPath : [audioPath];
          return tryPlayFiles(audioPaths.filter(Boolean), playbackId);
        }

        return 'failed';
      } catch (e) {
        console.warn('Error in playRecordedAudio:', e);
        return isCurrentPlayback(playbackId) ? 'failed' : 'cancelled';
      }
    },
    [isCurrentPlayback, tryPlayFiles],
  );

  const speakText = useCallback(async (text: string) => {
    if (!text || typeof window === 'undefined' || !window.speechSynthesis) {
      return;
    }

    await new Promise<void>((resolve) => {
      const msg = new SpeechSynthesisUtterance(text);
      msg.lang = 'zh-CN';
      msg.onend = () => resolve();
      msg.onerror = () => resolve();
      window.speechSynthesis.speak(msg);
    });
  }, []);

  const speakSegments = useCallback(
    async (segments: SpeechSegment[], callbacks: SpeechCallbacks = {}) => {
      const { onStart, onEnd } = callbacks;

      if (!ttsEnabled || typeof window === 'undefined') {
        beginPlayback();
        setIsSpeaking(false);
        if (onEnd) {
          onEnd();
        }
        return;
      }

      const playableSegments = segments.filter(
        (segment) => segment.text || segment.audio,
      );
      if (playableSegments.length === 0) {
        setIsSpeaking(false);
        if (onEnd) {
          onEnd();
        }
        return;
      }

      const playbackId = beginPlayback();
      const finishSpeaking = () => {
        if (isCurrentPlayback(playbackId)) {
          setIsSpeaking(false);
        }
      };
      setIsSpeaking(true);
      if (onStart) {
        onStart();
      }
      playableSegments.forEach((segment) => {
        if (segment.audio) {
          preloadRecordedAudio(segment.audio);
        }
      });
      for (const segment of playableSegments) {
        if (!isCurrentPlayback(playbackId)) {
          finishSpeaking();
          return;
        }

        const audioStatus = await playRecordedAudio(segment.audio, playbackId);
        if (audioStatus === 'cancelled' || !isCurrentPlayback(playbackId)) {
          finishSpeaking();
          return;
        }

        if (!segment.audio && audioStatus === 'failed') {
          await speakText(segment.text);
          if (!isCurrentPlayback(playbackId)) {
            finishSpeaking();
            return;
          }
        }
      }
      finishSpeaking();
      playDing();
      if (onEnd) {
        if (endCallbackTimeoutRef.current) {
          clearTimeout(endCallbackTimeoutRef.current);
        }
        endCallbackTimeoutRef.current = window.setTimeout(() => {
          endCallbackTimeoutRef.current = null;
          onEnd();
        }, 300);
      }
    },
    [
      beginPlayback,
      isCurrentPlayback,
      playDing,
      playRecordedAudio,
      preloadRecordedAudio,
      speakText,
      ttsEnabled,
    ],
  );

  const speak = useCallback(
    async (
      text: string,
      audioPathOrOnEnd?: string | string[] | (() => void),
      onEnd?: () => void,
    ) => {
      let actualAudioPath: string | string[] | undefined;
      let actualOnEnd = onEnd;

      if (typeof audioPathOrOnEnd === 'function') {
        actualOnEnd = audioPathOrOnEnd;
        actualAudioPath = undefined;
      } else {
        actualAudioPath = audioPathOrOnEnd;
      }

      await speakSegments([{ text, audio: actualAudioPath }], {
        onEnd: actualOnEnd,
      });
    },
    [speakSegments],
  );

  const scheduleSpeak = useCallback(
    (
      textOrSegments: string | SpeechSegment[],
      delayOrAudioPath: number | string | string[] = 1000,
      onEnd?: () => void,
      onStart?: () => void,
    ) => {
      let delay = 1000;
      let audioPath: string | string[] | undefined;

      if (
        typeof delayOrAudioPath === 'string' ||
        Array.isArray(delayOrAudioPath)
      ) {
        audioPath = delayOrAudioPath;
      } else {
        delay = delayOrAudioPath;
      }

      // if there is a pending scheduled speak, cancel it and clear speaking state
      if (speakTimeoutRef.current) {
        clearTimeout(speakTimeoutRef.current);
        speakTimeoutRef.current = null;
        setIsSpeaking(false);
      }
      // mark as speaking immediately so callers (timers) can pause while waiting
      setIsSpeaking(true);
      speakTimeoutRef.current = window.setTimeout(() => {
        if (Array.isArray(textOrSegments)) {
          speakSegments(textOrSegments, { onEnd, onStart });
        } else {
          speak(textOrSegments, audioPath, onEnd);
        }
        speakTimeoutRef.current = null;
      }, delay);
    },
    [speak, speakSegments],
  );

  const playDoubleDing = useCallback(() => {
    if (dingTimeoutRef.current) {
      clearTimeout(dingTimeoutRef.current);
      dingTimeoutRef.current = null;
    }
    if (isAppleMobileDevice()) {
      const audio = getRecordedAudio();
      if (audio) {
        void playMobileCue(audio, 2);
      }
      return;
    }
    playDing();
    dingTimeoutRef.current = window.setTimeout(() => {
      playDing();
      dingTimeoutRef.current = null;
    }, 300);
  }, [getRecordedAudio, playDing, playMobileCue]);

  const cancelAll = useCallback(() => {
    playbackIdRef.current += 1;
    cancelCurrentAudio();
    if (speakTimeoutRef.current) {
      clearTimeout(speakTimeoutRef.current);
      speakTimeoutRef.current = null;
    }
    if (dingTimeoutRef.current) {
      clearTimeout(dingTimeoutRef.current);
      dingTimeoutRef.current = null;
    }
    if (endCallbackTimeoutRef.current) {
      clearTimeout(endCallbackTimeoutRef.current);
      endCallbackTimeoutRef.current = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
    clearMusicCueTimeout();
    setIsCuePlaying(false);
  }, [cancelCurrentAudio, clearMusicCueTimeout]);

  const enableNoSleep = useCallback(() => enableNoSleepModule(), []);

  const disableNoSleep = useCallback(() => {
    disableNoSleepModule();
  }, []);

  return {
    initAudio,
    unlockAudio,
    startWorkoutMusic,
    stopWorkoutMusic,
    cacheRecordedAudio,
    preloadRecordedAudio,
    playDing,
    speak,
    speakSegments,
    scheduleSpeak,
    playDoubleDing,
    cancelAll,
    enableNoSleep,
    disableNoSleep,
    isSpeaking,
  };
}

export default useAudio;
