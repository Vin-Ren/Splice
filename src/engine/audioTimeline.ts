export interface AudioTiming {
  trackStart: number;
  in: number;
  out: number;
  speed: number;
  gain: number;
  leftGain?: number;
  rightGain?: number;
  muted: boolean;
  pitchSemitones?: number;
}

/** Only audible clips intersecting this timeline window need decoding/processing. */
export function audibleClips<T extends AudioTiming>(clips: T[], start = 0, end = Infinity): T[] {
  return clips.filter((clip) => {
    if (clip.muted || clip.gain === 0) return false;
    if (
      !Number.isFinite(clip.trackStart) ||
      !Number.isFinite(clip.in) ||
      !Number.isFinite(clip.out) ||
      clip.in < 0 ||
      !Number.isFinite(clip.speed) ||
      clip.speed <= 0 ||
      [clip.leftGain, clip.rightGain].some(
        (v) => v !== undefined && (!Number.isFinite(v) || v < 0 || v > 2)
      ) ||
      !Number.isFinite(clip.gain) ||
      clip.gain < 0 ||
      !Number.isFinite(clip.pitchSemitones ?? 0) ||
      Math.abs(clip.pitchSemitones ?? 0) > 12
    )
      throw new Error('A clip has invalid audio timing, speed or gain.');
    return (
      clip.out > clip.in &&
      clip.trackStart < end &&
      clip.trackStart + (clip.out - clip.in) / clip.speed > start
    );
  });
}
