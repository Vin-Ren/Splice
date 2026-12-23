import { Stretch, SoundTouch } from '@soundtouchjs/core';

export function tempoInputBlockSize(speed: number) {
  return Math.max(1, Math.min(4096, Math.round(4096 * speed)));
}

/** Shared configuration for export and continuous preview processing. */
export function createTempoProcessor(sampleRate: number, speed: number, pitchSemitones = 0) {
  const processor =
    pitchSemitones === 0
      ? new Stretch({ sampleRate, createBuffers: true })
      : new SoundTouch({ sampleRate });
  if (processor instanceof SoundTouch) {
    processor.pitchSemitones = pitchSemitones;
    // These public pipeline stages combine tempo and deliberate pitch in one
    // pass. Their rate product stays equal to the requested clip speed.
    processor.stretch.tempo = speed / processor.virtualPitch;
  } else processor.tempo = speed;
  const stretch = processor instanceof SoundTouch ? processor.stretch : processor;
  if (stretch.tempo <= 0.25) {
    // The automatic ~125 ms sequences repeat long, mostly unblended grains at
    // 4–10× stretching, turning smooth envelopes into audible pulses. Use short
    // grains with a half-window crossfade at these extreme stretch ratios.
    // Configure the shared processor so preview and export retain the same sound.
    stretch.setStretchParameters({
      sequenceMs: 40,
      seekWindowMs: 15,
      overlapMs: 20,
      quickSeek: false
    });
  } else if (stretch.tempo > 1) {
    // Long automatic sequences discard large stretches of source audio at fast
    // tempos, including entire short syllables or transients. Overlap shorter
    // grains and search for the best alignment to keep the sound continuous.
    stretch.setStretchParameters({
      sequenceMs: 24,
      seekWindowMs: 15,
      overlapMs: 12,
      quickSeek: false
    });
  }
  return processor;
}

/** Offline WSOLA tempo change. SoundTouch consumes interleaved stereo frames. */
export function* stretchAudioSteps(
  channels: Float32Array[],
  sampleRate: number,
  speed: number,
  pitchSemitones = 0
): Generator<void, Float32Array[]> {
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('Invalid audio speed');
  if (!Number.isFinite(pitchSemitones) || Math.abs(pitchSemitones) > 12)
    throw new Error('Pitch must be between -12 and +12 semitones');
  if (!Number.isFinite(sampleRate) || sampleRate < 3000 || sampleRate > 384000)
    throw new Error('Invalid audio sample rate');
  const frames = channels[0]?.length ?? 0;
  if (!frames || channels.length > 2 || channels.some((c) => c.length !== frames))
    throw new Error('Tempo processing requires equally sized mono or stereo channels');

  const outputFrames = Math.max(1, Math.round(frames / speed));
  // Prevent slow/long clips from attempting multi-gigabyte allocations. The
  // original decoded source and the stereo master buffer also need memory.
  if (!Number.isSafeInteger(outputFrames) || outputFrames * channels.length * 4 > 256 * 1024 * 1024)
    throw new Error(
      'Audio at this speed is too large to prepare. Split the clip or increase its speed.'
    );
  const output = channels.map(() => new Float32Array(outputFrames));
  const processor = createTempoProcessor(sampleRate, speed, pitchSemitones);
  const input = processor.inputBuffer!;
  const result = processor.outputBuffer!;
  const chunkSize = 4096;
  // A fixed input block can produce many seconds of output at very slow rates.
  // Bound each processing step by its output size so cancellation can yield.
  const inputChunkSize = tempoInputBlockSize(speed);
  const chunk = new Float32Array(chunkSize * 2);
  const left = channels[0];
  const right = channels[1] ?? left;
  let read = 0;
  let written = 0;

  // Zero-padding flushes the final processing window. Read exactly the requested
  // duration so slow clips cannot bleed past their out-point or into the next clip.
  const sampleReq =
    processor instanceof SoundTouch ? processor.stretch.sampleReq : processor.sampleReq;
  const maxInput = frames + Math.ceil(outputFrames * speed) + sampleReq * 8;
  while (written < outputFrames) {
    chunk.fill(0);
    const count = Math.min(inputChunkSize, Math.max(0, frames - read));
    for (let i = 0; i < count; i++) {
      chunk[2 * i] = left[read + i];
      chunk[2 * i + 1] = right[read + i];
    }
    input.putSamples(chunk, 0, inputChunkSize);
    read += inputChunkSize;
    processor.process();
    while (result.frameCount && written < outputFrames) {
      const available = Math.min(chunkSize, result.frameCount, outputFrames - written);
      result.extract(chunk, 0, available);
      result.receive(available);
      for (let c = 0; c < output.length; c++) {
        for (let i = 0; i < available; i++) output[c][written + i] = chunk[2 * i + c];
      }
      written += available;
    }
    if (written < outputFrames && read > maxInput)
      throw new Error('Audio tempo processor did not produce enough samples');
    yield;
  }
  return output;
}

export function stretchAudio(
  channels: Float32Array[],
  sampleRate: number,
  speed: number,
  pitchSemitones = 0
): Float32Array[] {
  const steps = stretchAudioSteps(channels, sampleRate, speed, pitchSemitones);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}
