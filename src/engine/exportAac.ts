import { Output, BufferTarget, Mp4OutputFormat, AudioSampleSource, AudioSample } from 'mediabunny';

// AAC isn't reliably encodable on every browser: some Chrome builds report native AAC
// as supported but throw on encode. Register the WASM AAC encoder (which takes
// PRECEDENCE over native) lazily — `force` always installs it (used by the all-software
// fallback so it can't inherit a flaky native AAC), otherwise only when native is absent.
let softwareAacReady: Promise<void> | null = null;
function registerSoftwareAac(): Promise<void> {
  return (softwareAacReady ??= (async () => {
    try {
      (await import('@mediabunny/aac-encoder')).registerAacEncoder();
    } catch (e) {
      console.warn('[Exporter] AAC encoder registration failed', e);
    }
  })());
}
// A REAL encode probe. canEncodeAudio — even WITH a bitrate — reports configs as supported
// that then throw on the FIRST sample (e.g. Chrome accepting native mp4a.40.2 @ 256 kbps in
// the abstract but rejecting it at encode time). Pushing one tiny buffer through the actual
// encoder is the only reliable test. It costs ~1 ms, so we run it UP FRONT (before the
// multi-second frame render) and never discover a dead audio path only AFTER encoding every
// frame, as a bare canEncodeAudio probe did.
async function aacEncodes(bitrate: number): Promise<boolean> {
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget()
  });
  try {
    const audio = new AudioSampleSource({ codec: 'aac', bitrate });
    output.addAudioTrack(audio);
    await output.start();
    const sample = new AudioSample({
      format: 'f32-planar',
      data: new Float32Array(9600),
      numberOfChannels: 2,
      sampleRate: 48000,
      timestamp: 0
    });
    try {
      await audio.add(sample);
    } finally {
      sample.close();
    }
    audio.close();
    await output.finalize();
    return true;
  } catch {
    return false;
  } finally {
    if (output.state !== 'finalized') await output.cancel().catch(() => {});
  }
}

/**
 * Ensure an AAC encoder that ACTUALLY works is registered, throwing if none can be. Callers
 * MUST invoke this BEFORE their frame loop so a dead audio path fails fast — the encoder
 * chain then falls back to WebM/Opus immediately instead of after a wasted full render.
 * `force` installs the WASM encoder unconditionally (the all-software fallback, which must
 * not inherit a flaky native AAC); otherwise probe native first and only register the WASM
 * encoder (which takes precedence) when native genuinely can't encode the config.
 */
export async function ensureAac(force: boolean, bitrate = 256_000): Promise<void> {
  if (!force && (await aacEncodes(bitrate))) return; // native really works
  await registerSoftwareAac(); // install WASM AAC (takes precedence)
  if (!(await aacEncodes(bitrate)))
    throw new Error(
      'no working AAC audio encoder (native rejected the config and the software AAC encoder could not be loaded)'
    );
}
