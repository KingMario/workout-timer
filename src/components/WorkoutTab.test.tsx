import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { BUILT_IN_PLANS } from '../schemas';
import WorkoutTab from './WorkoutTab';

const { mockNoSleepEnable, mockNoSleepDisable } = vi.hoisted(() => ({
  mockNoSleepEnable: vi.fn(),
  mockNoSleepDisable: vi.fn(),
}));

vi.mock('nosleep.js', () => ({
  default: class NoSleep {
    enable = mockNoSleepEnable;
    disable = mockNoSleepDisable;
  },
}));

// Access the global mocks setup in vitest.setup.ts
const mockSpeak = window.speechSynthesis.speak as unknown as Mock;
const mockCancel = window.speechSynthesis.cancel as unknown as Mock;
const mockFetch = vi.fn();
const mockAudioSources: string[] = [];
const mockDataAudioSources: string[] = [];
const mockAudioInstances: AudioMock[] = [];
let mockMusic: AudioMock | undefined;
const mockMusicSetGain = vi.fn();
const mockMusicRampGain = vi.fn();
let mockAudioMode: 'abort' | 'error' | 'play-success' | 'slow-start' = 'error';
let mockDingStartCount = 0;
let mockDataAudioPlayCount = 0;
let mockAudioContextState: AudioContextState = 'running';
let mockAudioContextResume: () => Promise<void> = () => Promise.resolve();

const mockNavigatorAudioPlatform = ({
  userAgent,
  platform,
  maxTouchPoints,
}: {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}) => {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: userAgent,
    configurable: true,
  });
  Object.defineProperty(window.navigator, 'platform', {
    value: platform,
    configurable: true,
  });
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    value: maxTouchPoints,
    configurable: true,
  });
};

class AudioContextMock {
  state = mockAudioContextState;
  currentTime = 0;
  destination = {};
  resume = vi.fn(() => mockAudioContextResume());
  createMediaElementSource = vi.fn((audio: AudioMock) => {
    mockMusic = audio;
    mockAudioInstances.splice(mockAudioInstances.indexOf(audio), 1);
    return { connect: vi.fn(), disconnect: vi.fn() };
  });
  createBuffer = vi.fn(() => ({}));
  createBufferSource = vi.fn(() => ({
    buffer: null,
    connect: vi.fn(),
    start: vi.fn(),
  }));
  createOscillator = vi.fn(() => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(() => {
      mockDingStartCount += 1;
    }),
    stop: vi.fn(),
    type: '',
    frequency: { setValueAtTime: vi.fn() },
  }));
  createGain = vi.fn(() => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: {
      setValueAtTime: mockMusicSetGain,
      setTargetAtTime: mockMusicRampGain,
      cancelScheduledValues: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    },
  }));
}

class AudioMock {
  private currentSrc = '';
  currentTime = 0;
  muted = false;
  loop = false;
  preload = '';
  listeners = new Map<string, () => void>();
  play = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn();
  load = vi.fn();
  setAttribute = vi.fn();
  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') {
      this.src = '';
    }
  });
  resolvePlay: (() => void) | null = null;

  constructor(src = '') {
    this.src = src;
    this.play.mockImplementation(() => {
      if (this.src.startsWith('data:audio/')) {
        mockDataAudioPlayCount += 1;
      }

      if (mockAudioMode === 'abort') {
        return Promise.reject(
          new DOMException('The operation was aborted.', 'AbortError'),
        );
      }

      if (mockAudioMode === 'slow-start') {
        return new Promise<void>((resolve) => {
          this.resolvePlay = resolve;
        });
      }

      return Promise.resolve();
    });
    mockAudioInstances.push(this);
  }

  get src() {
    return this.currentSrc;
  }

  set src(value: string) {
    this.currentSrc = value;
    if (value.startsWith('data:audio/')) {
      mockDataAudioSources.push(value);
    } else if (value && this !== mockMusic) {
      mockAudioSources.push(value);
    }
  }

  addEventListener(event: string, callback: () => void) {
    this.listeners.set(event, callback);
    if (event === 'error') {
      if (mockAudioMode === 'error') {
        queueMicrotask(callback);
      }
    }
  }

  removeEventListener(event: string) {
    this.listeners.delete(event);
  }

  finish() {
    this.listeners.get('ended')?.();
  }
}

const createDeferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
};

describe('WorkoutTab', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    mockSpeak.mockClear();
    mockCancel.mockClear();
    mockFetch.mockClear();
    mockFetch.mockResolvedValue(new Response('', { status: 200 }));
    mockNoSleepEnable.mockClear();
    mockNoSleepDisable.mockClear();
    mockAudioSources.length = 0;
    mockDataAudioSources.length = 0;
    mockAudioInstances.length = 0;
    mockMusic = undefined;
    mockMusicSetGain.mockClear();
    mockMusicRampGain.mockClear();
    mockDingStartCount = 0;
    mockDataAudioPlayCount = 0;
    mockAudioMode = 'error';
    mockAudioContextState = 'running';
    mockAudioContextResume = () => Promise.resolve();
    mockNavigatorAudioPlatform({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    });
    vi.stubGlobal('Audio', AudioMock);
    vi.stubGlobal('fetch', mockFetch);
    const audioWindow = window as unknown as {
      AudioContext: typeof AudioContext;
      webkitAudioContext: typeof AudioContext;
    };
    audioWindow.AudioContext =
      AudioContextMock as unknown as typeof AudioContext;
    audioWindow.webkitAudioContext =
      AudioContextMock as unknown as typeof AudioContext;
    // Reset implementations to default (empty mock)
    mockSpeak.mockImplementation(() => {});
  });

  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    // Flush any pending timers inside React's act() to avoid
    // "not wrapped in act(...)" warnings from state updates
    act(() => {
      vi.runOnlyPendingTimers();
    });
    // Flush any in-flight async chains from this test before the next
    // beforeEach clears shared mocks.
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    vi.useRealTimers();
  });

  // Helper to trigger speech completion
  const finishSpeech = async () => {
    let index = 0;
    while (index < mockSpeak.mock.calls.length) {
      const utterance = mockSpeak.mock.calls[index][0];
      if (utterance.onend) {
        act(() => {
          utterance.onend(new Event('end'));
        });
      }
      index += 1;
      await act(async () => {});
    }
  };

  const finishInitialRecordedSpeech = async () => {
    await act(async () => {
      mockAudioInstances[0]?.finish();
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      mockAudioInstances[0]?.finish();
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      mockAudioInstances[0]?.finish();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };

  const flushAsyncAudioCallbacks = async () => {
    for (let i = 0; i < 10; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
  };

  it('ducks looping music during recorded speech and preserves position on pause', async () => {
    mockAudioMode = 'play-success';
    vi.stubGlobal('requestIdleCallback', vi.fn());
    const { unmount } = render(<WorkoutTab />);
    expect(mockMusic).toBeUndefined();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '开始' }));
    });

    expect(mockMusic?.src).toMatch(/\/audio\/workout-bgm\.mp3$/);
    expect(mockMusic?.loop).toBe(true);
    expect(mockMusic?.play).toHaveBeenCalledTimes(1);
    expect(mockMusicSetGain).toHaveBeenCalledWith(0.07, 0);
    await finishInitialRecordedSpeech();
    expect(mockMusicRampGain).toHaveBeenLastCalledWith(0.07, 0, 0.03);
    act(() => vi.advanceTimersByTime(500));
    expect(mockMusicRampGain).toHaveBeenLastCalledWith(0.35, 0, 0.03);

    mockMusic!.currentTime = 12;
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    expect(mockMusic?.pause).toHaveBeenCalledTimes(1);
    expect(mockMusic?.currentTime).toBe(12);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '开始' }));
    });
    expect(mockMusic?.play).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '背景音乐' }));
    expect(mockMusic?.pause).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '背景音乐' }));
    expect(mockMusic?.play).toHaveBeenCalledTimes(3);

    unmount();
    expect(mockMusic?.pause).toHaveBeenCalledTimes(3);
    expect(mockMusic?.src).toBe('');
  });

  it('preloads every MP3 in the active built-in workout plan after render', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });

    const preloadHrefs = new Set(
      Array.from(
        document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"]'),
      )
        .filter((link) => link.as === 'audio')
        .map((link) => link.href)
        .filter((href) => href.includes('/audio/built-in-plans/yunxi/')),
    );

    expect(preloadHrefs.size).toBe(48);
    expect(
      [...preloadHrefs].some((href) => href.endsWith('/planA-s1.mp3')),
    ).toBe(true);
    expect(
      [...preloadHrefs].some((href) => href.endsWith('/planA-s1-e1-name.mp3')),
    ).toBe(true);
    expect(
      [...preloadHrefs].some((href) => href.endsWith('/planA-s4-e4.mp3')),
    ).toBe(true);
  });

  it('caches every built-in plan first section preview audio after page load', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });

    expect(mockFetch).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new Event('load'));
      vi.runOnlyPendingTimers();
      await Promise.resolve();
    });
    await flushAsyncAudioCallbacks();

    const expectedPreviewAudioCount = BUILT_IN_PLANS.flatMap((plan) => {
      const section = plan.data[0];
      const firstStep = section?.steps[0];
      return [section?.audio, firstStep?.nameAudio, firstStep?.audio].filter(
        Boolean,
      );
    }).length;
    const fetchedUrls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(fetchedUrls).toHaveLength(expectedPreviewAudioCount);
    expect(
      fetchedUrls.some((url) =>
        url.endsWith('/audio/built-in-plans/yunxi/planA-s1.mp3'),
      ),
    ).toBe(true);
    expect(
      fetchedUrls.some((url) =>
        url.endsWith('/audio/built-in-plans/yunxi/planA-s1-e1-name.mp3'),
      ),
    ).toBe(true);
    expect(
      fetchedUrls.some((url) =>
        url.endsWith('/audio/built-in-plans/yunxi/planA-s1-e1.mp3'),
      ),
    ).toBe(true);
    expect(
      fetchedUrls.some((url) =>
        url.endsWith('/audio/built-in-plans/yunxi/planS-s1-e1.mp3'),
      ),
    ).toBe(true);
    expect(
      fetchedUrls.some((url) =>
        url.endsWith('/audio/built-in-plans/yunxi/planT-s1-e1.mp3'),
      ),
    ).toBe(true);
  });

  it('fetches the remaining active plan MP3s during idle time after starting the workout', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });
    mockFetch.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    await flushAsyncAudioCallbacks();

    expect(mockFetch).not.toHaveBeenCalled();

    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    await flushAsyncAudioCallbacks();

    const fetchedUrls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(fetchedUrls.length).toBeGreaterThan(0);
    expect(
      fetchedUrls.some((url) =>
        url.endsWith('/audio/built-in-plans/yunxi/planA-s1-e2-name.mp3'),
      ),
    ).toBe(true);
    expect(
      fetchedUrls.some((url) =>
        url.endsWith('/audio/built-in-plans/yunxi/planA-s4-e4.mp3'),
      ),
    ).toBe(true);
  });

  it('waits for mobile audio unlock before starting the first built-in MP3', async () => {
    mockAudioMode = 'play-success';
    mockAudioContextState = 'suspended';
    const resume = createDeferred();
    mockAudioContextResume = () => resume.promise;

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    expect(mockAudioInstances).toHaveLength(0);
    expect(
      screen.getByRole('button', { name: '取消启动' }),
    ).toBeInTheDocument();

    resume.resolve();
    await act(async () => {
      await resume.promise;
      await Promise.resolve();
    });

    expect(mockAudioInstances[0]?.play).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /暂停/ })).toBeInTheDocument();
  });

  it('cancels a pending start and ignores its late unlock', async () => {
    mockAudioMode = 'play-success';
    mockAudioContextState = 'suspended';
    const firstUnlock = createDeferred();
    const secondUnlock = createDeferred();
    mockAudioContextResume = vi
      .fn()
      .mockReturnValueOnce(firstUnlock.promise)
      .mockReturnValueOnce(secondUnlock.promise);
    vi.stubGlobal('requestIdleCallback', vi.fn());
    render(<WorkoutTab />);

    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    fireEvent.click(screen.getByRole('button', { name: '取消启动' }));
    expect(mockMusic?.pause).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '开始' }));

    await act(async () => firstUnlock.resolve());
    expect(
      screen.getByRole('button', { name: '取消启动' }),
    ).toBeInTheDocument();
    expect(
      mockAudioInstances.every((audio) => !audio.play.mock.calls.length),
    ).toBe(true);

    await act(async () => secondUnlock.resolve());
    expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument();
    expect(mockAudioInstances[0]?.play).toHaveBeenCalledTimes(1);
  });

  it('uses recorded audio without falling back to browser speech synthesis', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    expect(mockAudioInstances[0]?.play).toHaveBeenCalled();
    expect(mockSpeak).not.toHaveBeenCalled();
    expect(mockAudioSources[0]).toMatch(
      /audio\/built-in-plans\/yunxi\/planA-s1\.mp3$/,
    );

    await act(async () => {});

    await act(async () => {
      vi.advanceTimersByTime(2500);
    });

    expect(mockSpeak).not.toHaveBeenCalled();

    await act(async () => {
      mockAudioInstances[0]?.finish();
    });

    expect(mockAudioInstances[0]?.play).toHaveBeenCalledTimes(2);
    expect(mockAudioSources[1]).toMatch(
      /audio\/built-in-plans\/yunxi\/planA-s1-e1-name\.mp3$/,
    );
    expect(mockSpeak).not.toHaveBeenCalled();

    await act(async () => {
      mockAudioInstances[0]?.finish();
    });

    expect(mockAudioInstances[0]?.play).toHaveBeenCalledTimes(3);
    expect(mockAudioSources[2]).toMatch(
      /audio\/built-in-plans\/yunxi\/planA-s1-e1\.mp3$/,
    );
    expect(mockSpeak).not.toHaveBeenCalled();

    await act(async () => {
      mockAudioInstances[0]?.finish();
    });

    expect(mockDingStartCount).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /暂停/ })).toBeInTheDocument();
  });

  it('uses an HTMLAudio ding fallback on Apple mobile devices', async () => {
    mockAudioMode = 'play-success';
    mockNavigatorAudioPlatform({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
      platform: 'iPhone',
      maxTouchPoints: 5,
    });

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    await finishInitialRecordedSpeech();
    await flushAsyncAudioCallbacks();

    expect(mockDataAudioPlayCount).toBeGreaterThan(0);
    expect(mockDingStartCount).toBe(0);
    expect(mockMusicRampGain).toHaveBeenLastCalledWith(0.07, 0, 0.03);
    act(() => vi.advanceTimersByTime(499));
    expect(mockMusicRampGain).toHaveBeenLastCalledWith(0.07, 0, 0.03);
    act(() => vi.advanceTimersByTime(1));
    expect(mockMusicRampGain).toHaveBeenLastCalledWith(0.35, 0, 0.03);
  });

  it('uses one double-ding HTMLAudio fallback at step transitions on Apple mobile devices', async () => {
    mockAudioMode = 'play-success';
    mockNavigatorAudioPlatform({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
      platform: 'iPhone',
      maxTouchPoints: 5,
    });

    await act(async () => {
      render(<WorkoutTab />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    await finishInitialRecordedSpeech();
    await flushAsyncAudioCallbacks();
    const singleDingUrl = mockDataAudioSources.at(-1);
    const audioInstanceCountAfterSingleDing = mockAudioInstances.length;
    expect(singleDingUrl).toMatch(/^data:audio\/wav;base64,/);

    mockDataAudioPlayCount = 0;
    mockDataAudioSources.length = 0;

    await act(async () => {
      vi.advanceTimersByTime(60000);
    });
    await flushAsyncAudioCallbacks();

    expect(mockDataAudioPlayCount).toBe(1);
    expect(mockDataAudioSources[0]).toMatch(/^data:audio\/wav;base64,/);
    expect(mockDataAudioSources[0].length).toBeGreaterThan(
      singleDingUrl?.length ?? 0,
    );
    expect(mockAudioInstances).toHaveLength(audioInstanceCountAfterSingleDing);
    expect(mockDingStartCount).toBe(0);
  });

  it('keeps NoSleep disabled while built-in AI MP3 starts because NoSleep media can conflict on mobile Safari', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    await flushAsyncAudioCallbacks();

    // NoSleep enable is deferred until after recorded audio finishes so its
    // media element does not collide with the workout MP3 playback. A disable
    // may run here if the shared module-level NoSleep instance already exists.
    expect(mockNoSleepEnable).not.toHaveBeenCalled();

    await finishInitialRecordedSpeech();
    await flushAsyncAudioCallbacks();
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    await flushAsyncAudioCallbacks();

    expect(mockNoSleepEnable).toHaveBeenCalledTimes(1);
  });

  it('does not use browser speech when built-in recorded audio times out', async () => {
    mockAudioMode = 'slow-start';

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    expect(mockAudioSources[0]).toMatch(
      /audio\/built-in-plans\/yunxi\/planA-s1\.mp3$/,
    );

    await act(async () => {
      vi.advanceTimersByTime(8000);
    });

    expect(mockAudioInstances[0]?.pause).toHaveBeenCalled();
    expect(mockSpeak).not.toHaveBeenCalled();
  });

  it('treats aborted recorded audio playback as cancellation', async () => {
    mockAudioMode = 'abort';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    await act(async () => {});

    expect(mockAudioInstances[0]?.play).toHaveBeenCalled();
    expect(mockAudioInstances[0]?.pause).toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(mockSpeak).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText(/剩余：59"/)).toBeInTheDocument();

    warnSpy.mockRestore();
  });

  it('enables NoSleep immediately for custom TTS plans without built-in AI MP3 media', async () => {
    localStorage.setItem(
      'mario_workout_timer_active_plan',
      JSON.stringify({
        id: 'custom-plan',
        plan: [
          {
            name: '自定义阶段',
            tips: '',
            allowRounds: false,
            defaultRounds: 1,
            maxRounds: 1,
            steps: [
              {
                name: '自定义动作',
                desc: '自定义动作说明',
                duration: 10,
              },
            ],
          },
        ],
      }),
    );

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    // enableNoSleep is now async (lazy-loads nosleep.js); flush microtasks
    // so the dynamic import + constructor + enable() chain completes.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockAudioSources).toHaveLength(0);
    expect(mockSpeak).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('自定义动作') }),
    );
    expect(mockNoSleepEnable).toHaveBeenCalledTimes(1);
    expect(mockNoSleepDisable).not.toHaveBeenCalled();
    expect(mockMusicRampGain).toHaveBeenLastCalledWith(0.07, 0, 0.03);
    await finishSpeech();
    act(() => vi.advanceTimersByTime(500));
    expect(mockMusicRampGain).toHaveBeenLastCalledWith(0.35, 0, 0.03);
  });

  it('renders initial state correctly', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });
    expect(screen.getByText('💪 灵动健身 (FlexWorkout)')).toBeInTheDocument();
    expect(screen.getByText('✨ 计划库')).toBeInTheDocument();
    expect(screen.getByText('热身阶段')).toBeInTheDocument();
    // It appears in header and list, so getAll
    expect(screen.getAllByText('颈部画圆').length).toBeGreaterThan(0);
    expect(screen.getByText(/已用时：/)).toBeInTheDocument();
  });

  it('starts and pauses the timer', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });
    const toggleButton = screen.getByRole('button', { name: /开始/ });

    // Start
    await act(async () => {
      fireEvent.click(toggleButton);
    });
    expect(mockSpeak).not.toHaveBeenCalled();
    expect(
      mockAudioSources.some((source) =>
        source.endsWith('audio/built-in-plans/yunxi/planA-s1.mp3'),
      ),
    ).toBe(true);

    // Check if icon changed to pause (aria-label becomes '暂停')
    expect(screen.getByRole('button', { name: /暂停/ })).toBeInTheDocument();

    // Advance time by 1s
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    // Pause
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /暂停/ }));
    });
    expect(screen.getByRole('button', { name: /开始/ })).toBeInTheDocument();
    expect(mockCancel).toHaveBeenCalled();
  });

  it('handles item transition with ding and speech delay', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    // Finish initial recorded speech to start timer
    await finishInitialRecordedSpeech();

    mockSpeak.mockClear();
    mockAudioSources.length = 0;

    // Fast forward to end of first item (60s)
    await act(async () => {
      vi.advanceTimersByTime(60000);
    });

    // Now timeLeft is 0. handleNextStep triggered.
    // It calls playDoubleDing()...
    // AND it schedules setTimeout(speak, 1000)

    // Wait for the delay
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });

    expect(mockSpeak).not.toHaveBeenCalled();
    expect(
      mockAudioSources.some((source) =>
        source.endsWith('audio/built-in-plans/yunxi/planA-s1-e2-name.mp3'),
      ),
    ).toBe(true);
  });

  it('catches up on return from the background without skipping the next exercise', async () => {
    mockAudioMode = 'play-success';
    await act(async () => {
      render(<WorkoutTab />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    await finishInitialRecordedSpeech();

    await act(async () => {
      vi.setSystemTime(Date.now() + 120_000);
      fireEvent(document, new Event('visibilitychange'));
    });
    expect(document.querySelector('.current-step')).toHaveTextContent(
      '肩部时钟',
    );

    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(
      mockAudioSources.some((source) =>
        source.endsWith('audio/built-in-plans/yunxi/planA-s1-e2-name.mp3'),
      ),
    ).toBe(true);
  });

  it('resets the timer', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    await finishInitialRecordedSpeech();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /重置/ }));
    });
    expect(screen.getByRole('button', { name: /开始/ })).toBeInTheDocument();
  });

  it('toggles TTS', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });
    const ttsBtn = screen.getByRole('button', { name: /语音播报/ });

    await act(async () => {
      fireEvent.click(ttsBtn);
    });
    // Now disabled

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    expect(mockSpeak).not.toHaveBeenCalled();
  });

  it('allows jumping to a step', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });
    // Find step 2 in the list. List items have text "2." and "肩部时钟"
    const step2Name = screen
      .getAllByText('肩部时钟')
      .find(
        (el) => el.tagName === 'SPAN' && el.className.includes('font-medium'),
      );

    if (step2Name) {
      await act(async () => {
        fireEvent.click(step2Name);
      });
    } else {
      // Fallback if structure is different
      const allSteps = screen.getAllByText('肩部时钟');
      await act(async () => {
        fireEvent.click(allSteps[allSteps.length - 1]);
      });
    }

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    expect(
      mockAudioSources.some((source) =>
        source.endsWith('audio/built-in-plans/yunxi/planA-s1-e2-name.mp3'),
      ),
    ).toBe(true);
    expect(mockSpeak).not.toHaveBeenCalled();
  });

  it('cancels the current recorded audio queue when jumping to another step', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    const firstAudio = mockAudioInstances[0];
    expect(firstAudio.src).toMatch(/planA-s1\.mp3$/);

    await act(async () => {});

    const step2Name = screen
      .getAllByText('肩部时钟')
      .find(
        (el) => el.tagName === 'SPAN' && el.className.includes('font-medium'),
      );

    await act(async () => {
      fireEvent.click(step2Name ?? screen.getAllByText('肩部时钟')[0]);
    });

    expect(firstAudio.pause).toHaveBeenCalled();
    expect(mockAudioSources.at(-1)).toMatch(/planA-s1-e2-name\.mp3$/);

    await act(async () => {
      firstAudio.finish();
    });

    expect(
      mockAudioSources.some((source) =>
        source.endsWith('planA-s1-e1-name.mp3'),
      ),
    ).toBe(false);
    expect(mockDingStartCount).toBe(0);
    expect(screen.getAllByText('肩部时钟').length).toBeGreaterThan(0);
  });

  it('manual jump pauses timer until speech ends', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });

    // Start playback and finish initial speech
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    await finishInitialRecordedSpeech();

    // Advance 2s to let timer decrement
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });

    const remainingEl = screen.getByText(/剩余：/);
    const parseLeftSec = (text: string) => {
      // parse the left side (current step timeLeft)
      const parts = (text || '').split('/');
      const target = parts[0] || '';
      const m = target.match(/(\d+)'/);
      const s = target.match(/(\d+)"/);
      const minutes = m ? parseInt(m[1], 10) : 0;
      const seconds = s ? parseInt(s[1], 10) : 0;
      return minutes * 60 + seconds;
    };

    // Click another step while playing -> should speak and PAUSE countdown
    const stepEls = screen.getAllByText('肩部时钟');
    await act(async () => {
      fireEvent.click(stepEls[0]);
    });

    // capture the left-side time immediately after click
    const afterClick = parseLeftSec(remainingEl.textContent || '');

    // Advance time while recorded audio is ongoing.
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });

    const during = parseLeftSec(remainingEl.textContent || '');
    expect(during).toBe(afterClick);

    // Finish recorded speech and advance, timer should resume
    await act(async () => {
      mockAudioInstances[0]?.finish();
    });
    await act(async () => {
      mockAudioInstances[0]?.finish();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });

    const after = parseLeftSec(remainingEl.textContent || '');
    expect(after).toBeLessThan(during);
  });

  it('auto transition pauses during scheduled speech and resumes immediately after', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });

    // Start playback and finish initial speech
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });
    await finishSpeech();

    // Fast forward to the end of the first item (60s)
    await act(async () => {
      vi.advanceTimersByTime(60000);
    });

    // After transition, a speech is scheduled. Grab remaining now.
    const remainingEl = screen.getByText(/剩余：/);
    const parseSec = (text: string) => {
      const parts = (text || '').split('/');
      const target = parts[1] || parts[0] || '';
      const m = target.match(/(\d+)'/);
      const s = target.match(/(\d+)"/);
      const minutes = m ? parseInt(m[1], 10) : 0;
      const seconds = s ? parseInt(s[1], 10) : 0;
      return minutes * 60 + seconds;
    };

    const before = parseSec(remainingEl.textContent || '');

    // While speech hasn't ended, timer must be paused
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    const during = parseSec(remainingEl.textContent || '');
    expect(during).toBe(before);

    // Finish speech and then timer should resume
    await finishSpeech();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    const after = parseSec(remainingEl.textContent || '');
    expect(after).toBeLessThan(during);
  });

  it('adjusts rounds', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });
    const selects = screen.getAllByRole('combobox');

    await act(async () => {
      fireEvent.change(selects[0], { target: { value: '1' } });
    });

    expect(screen.getByRole('button', { name: /开始/ })).toBeInTheDocument();
  });

  it('completes the workout', async () => {
    await act(async () => {
      render(<WorkoutTab />);
    });

    const items = screen.getAllByText('腹式深呼吸');
    await act(async () => {
      fireEvent.click(items[items.length - 1]);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /开始/ }));
    });

    // Finish initial speech
    await finishSpeech();
    mockMusic!.currentTime = 12;

    // Finish duration (30s)
    await act(async () => {
      vi.advanceTimersByTime(30000);
    });

    // Transition to finish
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });

    expect(screen.getByText(/恭喜完成锻炼/)).toBeInTheDocument();
    expect(mockMusic?.pause).toHaveBeenCalled();
    expect(mockMusic?.currentTime).toBe(0);
  });

  it('supports keyboard shortcuts (Space to toggle, Esc to reset)', async () => {
    mockAudioMode = 'play-success';

    await act(async () => {
      render(<WorkoutTab />);
    });

    // 1. Space to Start
    await act(async () => {
      fireEvent.keyDown(window, { code: 'Space' });
    });
    expect(screen.getByRole('button', { name: /暂停/ })).toBeInTheDocument();
    expect(mockAudioSources[0]).toMatch(
      /audio\/built-in-plans\/yunxi\/planA-s1\.mp3$/,
    );

    await finishInitialRecordedSpeech();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    // 2. Space to Pause
    await act(async () => {
      fireEvent.keyDown(window, { code: 'Space' });
    });
    expect(screen.getByRole('button', { name: /开始/ })).toBeInTheDocument();

    // 3. Resume and advance
    await act(async () => {
      fireEvent.keyDown(window, { code: 'Space' });
    });
    await finishInitialRecordedSpeech();
    // Advance enough to move to next step or deplete timer
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });

    // 4. Esc to Reset
    await act(async () => {
      fireEvent.keyDown(window, { code: 'Escape' });
    });
    // Should be paused and reset
    expect(screen.getByRole('button', { name: /开始/ })).toBeInTheDocument();
    // Timer should be reset check?
    // "已用时：0""
    expect(screen.getByText(/已用时：0"/)).toBeInTheDocument();

    // 5. Verify ignored when focused on input/select
    const selects = screen.getAllByRole('combobox');
    if (selects.length > 0) {
      const select = selects[0];
      select.focus(); // Focus the select element

      // Press Space while focused on select
      await act(async () => {
        fireEvent.keyDown(select, { code: 'Space', bubbles: true });
      });

      // Should still be paused (Start button visible), i.e. togglePlay NOT called
      expect(screen.getByRole('button', { name: /开始/ })).toBeInTheDocument();
    }
  });
});
