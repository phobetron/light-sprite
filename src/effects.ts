/** Optional soft halo around a marker. */
export interface GlowOptions {
  /** World-space radius; default is 2.5 times the marker's widest extent. */
  radius?: number;
  /** Additive halo strength. Default: 0.6. */
  intensity?: number;
  /** Radial fading coefficient, greater values fade faster. Default: 4. */
  falloff?: number;
}
/** Seeded brightness variation, advanced explicitly in seconds. */
export interface FlickerOptions {
  /** Maximum dimming from steady brightness, in [0, 1]. Default: 0.35. */
  depth?: number;
  /** Smooth random keyframes per second. Default: 2. */
  speed?: number;
  /** Random full-brightness interval in seconds between dips. Null restores continuous flicker. */
  steadyDuration?: readonly [minSeconds: number, maxSeconds: number] | null;
  /** Unsigned 32-bit seed for repeatable flicker. Defaults to 1 or group insertion order. */
  seed?: number;
}
export interface ResolvedGlow {
  enabled: boolean;
  radius: number;
  intensity: number;
  falloff: number;
}
export interface ResolvedFlicker {
  enabled: boolean;
  depth: number;
  speed: number;
  steadyDuration?: readonly [minSeconds: number, maxSeconds: number];
  seed: number;
}

function float32(value: number, name: string, positive: boolean): void {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || (positive ? value <= 0 || Math.fround(value) <= 0 : value < 0)) {
    throw new RangeError(`${name} must be a finite ${positive ? 'positive' : 'nonnegative'} float32 number`);
  }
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

/** Undefined disables; objects enable and merge; booleans preserve numeric settings. */
export function resolveFlicker(input: boolean | FlickerOptions | undefined, previous?: ResolvedFlicker, seed = 1): ResolvedFlicker {
  optionObject(input, 'flicker');
  const base = previous ?? { enabled: false, depth: 0.35, speed: 2, seed };
  const options = typeof input === 'object' ? input : undefined;
  const result: ResolvedFlicker = {
    enabled: input !== undefined && input !== false,
    depth: options?.depth ?? base.depth,
    speed: options?.speed ?? base.speed,
    seed: options?.seed ?? base.seed,
  };
  if (!Number.isFinite(result.depth) || result.depth < 0 || result.depth > 1) throw new RangeError('flicker.depth must be between zero and one');
  const range = options?.steadyDuration === undefined ? previous?.steadyDuration : options.steadyDuration;
  if (range != null) {
    if (!Array.isArray(range) || range.length !== 2 || !(range[0] < range[1])) {
      throw new RangeError('flicker.steadyDuration must be an increasing pair of seconds');
    }
    float32(range[0], 'flicker.steadyDuration', false);
    float32(range[1], 'flicker.steadyDuration', true);
    result.steadyDuration = Object.freeze([range[0], range[1]] as const);
  }
  float32(result.speed, 'flicker.speed', true);
  if (!Number.isInteger(result.seed) || result.seed < 0 || result.seed > 0xffffffff) throw new RangeError('flicker.seed must be an unsigned 32-bit integer');
  return result;
}

const PERIOD = 0x100000000;
function noise(node: number, seed: number): number {
  // Node zero starts fully bright and makes the bounded phase periodic.
  if (node === 0) return 0;
  let hash = (node ^ seed) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0xffffffff;
}

function ease(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

// A bounded seeded sequence lets very large time jumps skip whole cycles.
const GAP_PERIOD = 4096;

/**
 * With a steady interval, negative phase counts down the remaining hold in
 * keyframes. A dip runs from phase 0 to 2 with its minimum at 1.
 */
export class FlickerClock {
  private options: ResolvedFlicker;
  private phase = 0;
  private compensation = 0;
  private index = 0;

  constructor(options: ResolvedFlicker) {
    this.options = resolveFlicker(options.enabled ? options : false, options);
    this.phase = -this.gap(0);
  }

  private gap(index: number): number {
    const { steadyDuration, speed, seed } = this.options;
    if (!steadyDuration) return 0;
    const [min, max] = steadyDuration;
    // Separate timing from depth and decorrelate neighbouring group seeds.
    return (min + (max - min) * noise(index + 1, Math.imul(seed, 0x9e3779b1) + 1)) * speed;
  }

  get active(): boolean { return this.options.enabled && this.options.depth > 0; }

  get brightness(): number {
    if (!this.active || this.phase <= 0) return 1;
    const { steadyDuration, seed, depth } = this.options;
    if (steadyDuration) {
      const strength = 0.5 + 0.5 * noise(this.index + 1, seed);
      return 1 - depth * strength * Math.min(1, ease(1 - Math.abs(1 - this.phase)));
    }
    const node = Math.floor(this.phase);
    const first = noise(node, seed);
    const second = noise((node + 1) % PERIOD, seed);
    return Math.max(1 - depth, Math.min(1, 1 - depth * (first + (second - first) * ease(this.phase - node))));
  }

  set(options: ResolvedFlicker): void {
    const next = resolveFlicker(options.enabled ? options : false, options);
    const old = this.options;
    const reset = !this.active || next.seed !== old.seed ||
      next.steadyDuration?.[0] !== old.steadyDuration?.[0] || next.steadyDuration?.[1] !== old.steadyDuration?.[1];
    this.options = next;
    if (reset || !this.active) {
      this.index = 0;
      this.phase = -this.gap(0);
      this.compensation = 0;
    } else if (this.phase < 0 && next.speed !== old.speed) {
      // Changing dip speed must preserve the remaining steady time in seconds.
      this.phase *= next.speed / old.speed;
      this.compensation = 0;
    }
  }

  update(deltaSeconds: number): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new RangeError('deltaSeconds must be finite and nonnegative');
    if (!this.active || deltaSeconds === 0) return;
    const advance = deltaSeconds * this.options.speed;
    if (!Number.isFinite(advance)) throw new RangeError('deltaSeconds times flicker.speed must be finite');
    const range = this.options.steadyDuration;
    // Compensated accumulation avoids cadence-dependent drift.
    const adjusted = (range ? advance : advance % PERIOD) - this.compensation;
    let sum = this.phase + adjusted;
    this.compensation = (sum - this.phase) - adjusted;
    if (range) {
      // Only scan a full sequence when the caller could have skipped one.
      // Ordinary updates sample a new hold only when the current dip ends.
      if (sum >= GAP_PERIOD * (2 + range[0] * this.options.speed)) {
        let cycle = 0;
        for (let i = 0; i < GAP_PERIOD; i++) cycle += 2 + this.gap(i);
        sum %= cycle;
      }
      while (sum >= 2) {
        this.index = (this.index + 1) % GAP_PERIOD;
        sum -= 2 + this.gap(this.index);
      }
      this.phase = sum;
    } else {
      this.phase = sum >= PERIOD ? sum - PERIOD : sum < 0 ? sum + PERIOD : sum;
    }
  }
}
