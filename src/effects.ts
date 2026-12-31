import { float32, range, same, Sampler, transitionTime, type TransitionOptions, uint32, unitInterval, type Range } from './math';

/** Optional soft halo around a marker. */
export interface GlowOptions {
  /** World-space radius; default is 2.5 times the marker's widest extent. */
  radius?: number;
  /** Additive halo strength. Default: 0.6. */
  intensity?: number;
  /** Radial fading coefficient, greater values fade faster. Default: 4. */
  falloff?: number;
}
export interface FlickerOptions {
  /** Fraction of light lost per dip, from 0 to 1. Default: [0.15, 0.35]. */
  depth?: Range;
  /** Seconds from full brightness to minimum brightness. Default: [0.08, 0.16]. */
  dimDuration?: Range;
  /** Seconds from minimum brightness back to full brightness. Default: [0.08, 0.16]. */
  recoveryDuration?: Range;
  /** Seconds at full brightness before a single dip or burst. Default: 0. */
  steadyDuration?: Range;
  burst?: {
    /** Chance per event, from 0 to 1. Default: 0. */
    probability?: number;
    /** Total dips in a burst, including the first. Integers from 2 to 65535. Default: [2, 4]. */
    count?: Range;
    /** Seconds at full brightness between dips in a burst. Default: 0. */
    interval?: Range;
  };
  /** Unsigned 32-bit seed. Each sprite gets a random seed unless supplied. */
  seed?: number;
}
export interface ResolvedGlow {
  enabled: boolean;
  radius: number;
  intensity: number;
  falloff: number;
}
export interface ResolvedFlicker extends Required<FlickerOptions> {
  enabled: boolean;
  burst: Readonly<Required<NonNullable<FlickerOptions['burst']>>>;
}

function optionObject(input: unknown, name: string): void {
  if (input !== undefined && typeof input !== 'boolean' && (input === null || typeof input !== 'object' || Array.isArray(input))) {
    throw new TypeError(`${name} must be a boolean or options object`);
  }
}

/** Objects enable and merge options; booleans preserve previous numeric settings. */
export function resolveGlow(input: boolean | GlowOptions | undefined, defaultRadius: number, previous?: ResolvedGlow): ResolvedGlow {
  optionObject(input, 'glow');
  const base = previous ?? { enabled: false, radius: defaultRadius, intensity: 0.6, falloff: 4 };
  const options = typeof input === 'object' ? input : undefined;
  const result = {
    enabled: input !== undefined && input !== false,
    radius: options?.radius ?? base.radius,
    intensity: options?.intensity ?? base.intensity,
    falloff: options?.falloff ?? base.falloff,
  };
  float32(result.radius, 'glow.radius', true);
  float32(result.intensity, 'glow.intensity', false);
  float32(result.falloff, 'glow.falloff', true);
  return result;
}

function count(value: number): number {
  if (!Number.isInteger(value) || value < 2 || value > 65535) throw new RangeError('burst.count must be an integer from 2 to 65535');
  return value;
}

export function resolveFlicker(input: boolean | FlickerOptions | undefined, previous?: ResolvedFlicker): ResolvedFlicker {
  optionObject(input, 'flicker');
  const {
    dimDuration = previous?.dimDuration ?? [0.08, 0.16],
    recoveryDuration = previous?.recoveryDuration ?? [0.08, 0.16],
    steadyDuration = previous?.steadyDuration ?? 0,
    depth = previous?.depth ?? [0.15, 0.35],
    seed = previous?.seed ?? Math.floor(Math.random() * 2 ** 32),
    burst = {},
  } = typeof input === 'object' ? input : {};
  if (!burst || typeof burst !== 'object' || Array.isArray(burst)) throw new TypeError('Invalid flicker.burst');
  const {
    probability = previous?.burst.probability ?? 0,
    count: dips = previous?.burst.count ?? [2, 4],
    interval = previous?.burst.interval ?? 0,
  } = burst;
  if (dimDuration === 0 && recoveryDuration === 0) throw new RangeError('A dip must take positive time');
  return {
    enabled: input !== undefined && input !== false,
    seed: uint32(seed, 'flicker.seed'),
    depth: range(depth, 'flicker.depth', unitInterval),
    dimDuration: range(dimDuration, 'dimDuration'),
    recoveryDuration: range(recoveryDuration, 'recoveryDuration'),
    steadyDuration: range(steadyDuration, 'steadyDuration'),
    burst: Object.freeze({
      probability: unitInterval(probability, 'burst.probability'),
      count: range(dips, 'burst.count', count),
      interval: range(interval, 'burst.interval'),
    }),
  };
}

const enum Phase { Steady, Dim, Recover, Interval }

/** Only phase transitions take samples. Edits take effect at the next relevant transition. */
export class FlickerClock {
  options: ResolvedFlicker;
  private readonly sampler = new Sampler(0);
  private phase = Phase.Steady;
  private remaining = 0;
  private dips = 0;
  private elapsed = 0;
  private compensation = 0;
  private duration = 0;
  private depth = 0;
  private fade?: { from: number; elapsed: number; duration: number };

  constructor(input?: boolean | FlickerOptions) {
    this.options = resolveFlicker(input);
    this.restart();
  }

  private restart(reseed = true): void {
    if (reseed) this.sampler.state = this.options.seed;
    this.phase = Phase.Steady;
    this.dips = this.elapsed = this.compensation = 0;
    this.duration = this.sampler.sample(this.options.steadyDuration);
  }

  set(input: boolean | FlickerOptions, options?: TransitionOptions): void {
    const duration = transitionTime(options);
    const old = this.options;
    const next = resolveFlicker(input, old);
    const reset = !this.enabled || old.seed !== next.seed;
    if (duration !== undefined) {
      if (same(next, old)) return;
      const from = this.brightness;
      this.options = next;
      this.restart(reset);
      this.fade = duration ? { from, elapsed: 0, duration } : undefined;
      return;
    }
    this.options = next;
    if (reset || !this.enabled) {
      this.fade = undefined;
      this.restart();
    }
  }

  private get enabled(): boolean { return this.options.enabled && this.options.depth !== 0; }
  get active(): boolean { return this.enabled || !!this.fade; }

  get brightness(): number {
    let light = 1;
    if (this.phase === Phase.Dim || this.phase === Phase.Recover) {
      const fraction = this.elapsed / this.duration;
      const t = this.phase === Phase.Dim ? fraction : 1 - fraction;
      light -= this.depth * Math.min(1, t * t * t * (t * (t * 6 - 15) + 10));
    }
    if (!this.fade) return light;
    const t = this.fade.elapsed / this.fade.duration;
    return this.fade.from + (light - this.fade.from) * t * t * (3 - 2 * t);
  }

  update(deltaSeconds: number): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new RangeError('deltaSeconds must be finite and nonnegative');
    if (this.fade && (this.fade.elapsed += deltaSeconds) >= this.fade.duration) this.fade = undefined;
    if (!this.enabled || !deltaSeconds) return;
    // Retain sub-frame rounding error across caller updates.
    const delta = deltaSeconds - this.compensation;
    let elapsed = this.elapsed + delta;
    this.compensation = (elapsed - this.elapsed) - delta;
    const { burst, dimDuration, recoveryDuration, steadyDuration, depth } = this.options;
    let cycle = 0, aligned = false;
    // Decimal durations can land a few ulps before a boundary. Instantaneous
    // transitions should still happen on that frame (e.g. 0.3 - 0.2 ≈ 0.1).
    while (elapsed >= this.duration * (1 - 1e-12)) {
      elapsed = Math.max(0, elapsed - this.duration);
      cycle += this.duration;
      if (this.phase === Phase.Dim) {
        this.phase = Phase.Recover;
        this.duration = this.sampler.sample(recoveryDuration);
      } else if (this.phase === Phase.Recover) {
        this.remaining--;
        if (this.remaining > 0) {
          this.phase = Phase.Interval;
          this.duration = this.sampler.sample(burst.interval);
        } else {
          // Finish the burst before repeating. A huge delta can skip complete
          // cycles once we have measured one from its seeded start.
          if (this.dips >= 4096) {
            if (aligned) elapsed %= cycle;
            aligned = true;
            cycle = 0;
            this.dips = 0;
            this.sampler.state = this.options.seed;
          }
          this.phase = Phase.Steady;
          this.duration = this.sampler.sample(steadyDuration);
        }
      } else {
        if (this.phase === Phase.Steady) {
          const multiple = this.sampler.chance(burst.probability);
          this.remaining = multiple ? this.sampler.sample(burst.count, true) : 1;
        }
        this.dips++;
        this.phase = Phase.Dim;
        this.duration = this.sampler.sample(dimDuration);
        this.depth = this.sampler.sample(depth);
      }
    }
    this.elapsed = elapsed;
  }
}
