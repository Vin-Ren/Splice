import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import {
  closeCheckHarness,
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  createIsolatedPage
} from './check-harness.mjs';

// Run against actual Web Audio and the Vite worker bundle, without the editor UI.
// Optionally set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to a local Chromium binary.
const server = await createCheckServer();
server.middlewares.use('/__audio-check', (_request, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><title>Splice audio checks</title>');
});
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser(chromium);
  const page = await createIsolatedPage(browser);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(`${server.resolvedUrls.local[0]}__audio-check`);
  const checks = await page.evaluate(async () => {
    const { mixAudio, exportTimeline } = await import('/src/engine/Exporter.ts');
    const { AudioMixer } = await import('/src/engine/AudioMixer.ts');
    const { prepareAudioRegion, releaseAudioRegions } = await import('/src/engine/audioRegions.ts');
    const { analyzeFastConcat, fastConcatExport } = await import('/src/engine/FastConcat.ts');
    const NativeWorker = globalThis.Worker;
    const tempoWorkers = [];
    globalThis.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        tempoWorkers.push(this);
      }
    };
    const {
      Input,
      BlobSource,
      ALL_FORMATS,
      Output,
      WebMOutputFormat,
      BufferTarget,
      CanvasSource,
      AudioSampleSource,
      AudioSample
    } = await import('/node_modules/.vite/deps/mediabunny.js');
    const results = [];
    const sr = 48000;
    const check = (condition, message) => {
      if (!condition) throw new Error(message);
    };
    const waitUntil = async (condition) => {
      const deadline = Date.now() + 15000;
      while (!condition()) {
        if (Date.now() > deadline) throw new Error('Timed out waiting for preview preparation');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    const rms = (buffer, from, to, channel = 0) => {
      const samples = buffer.getChannelData(channel);
      const start = Math.max(0, Math.round(from * buffer.sampleRate));
      const end = Math.min(samples.length, Math.round(to * buffer.sampleRate));
      let energy = 0;
      for (let i = start; i < end; i++) energy += samples[i] * samples[i];
      return Math.sqrt(energy / Math.max(1, end - start));
    };
    const pitch = (buffer, from, to, channel = 0) => {
      const samples = buffer.getChannelData(channel);
      const start = Math.max(1, Math.round(from * buffer.sampleRate));
      const end = Math.min(samples.length, Math.round(to * buffer.sampleRate));
      let crossings = 0;
      for (let i = start; i < end; i++) {
        if (samples[i - 1] <= 0 && samples[i] > 0) crossings++;
      }
      return (crossings * buffer.sampleRate) / (end - start);
    };
    const tone = new AudioBuffer({ numberOfChannels: 2, length: sr * 8, sampleRate: sr });
    for (let c = 0; c < 2; c++) {
      const data = tone.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        // Loud material on either side must not leak into the selected section.
        const hz = i < sr || i >= sr * 5 ? 1200 : c === 0 ? 440 : 660;
        data[i] = 0.6 * Math.sin((2 * Math.PI * hz * i) / sr);
      }
    }
    const clip = (overrides = {}) => ({
      clipId: 'c',
      assetId: 'a',
      kind: 'audio',
      trackKind: 'audio',
      trackIndex: 0,
      trackStart: 0.25,
      in: 1,
      out: 5,
      speed: 1,
      gain: 1,
      muted: false,
      ...overrides
    });
    const buffers = new Map([['a', tone]]);

    for (const speed of [0.5, 1, 1.313333, 2, 4]) {
      const end = 0.25 + 4 / speed;
      const mixed = await mixAudio([clip({ speed })], buffers, end + 0.25);
      check(rms(mixed, 0, 0.24) < 0.00001, `${speed}×: audio starts before the clip`);
      check(rms(mixed, end + 0.01, end + 0.24) < 0.00001, `${speed}×: audio leaks past out-point`);
      check(rms(mixed, end - 0.15, end - 0.05) > 0.15, `${speed}×: missing audio at tail`);
      for (const [c, hz] of [
        [0, 440],
        [1, 660]
      ]) {
        const measured = pitch(mixed, 0.4, end - 0.15, c);
        check(Math.abs(measured - hz) < 8, `${speed}×: pitch changed (${measured} Hz)`);
      }
      results.push(`export mix ${speed}×: full duration, original pitch, exact clip boundaries`);
    }

    const mixed = await mixAudio(
      [
        clip({ clipId: 'left', speed: 2, gain: 0.5 }),
        clip({ clipId: 'muted', trackStart: 0, muted: true }),
        clip({ clipId: 'right', trackStart: 2.25, in: 1, out: 3, speed: 2, gain: 0.5 })
      ],
      buffers,
      3.5
    );
    check(rms(mixed, 0, 0.24) === 0, 'Muted clip is audible');
    check(Math.abs(rms(mixed, 0.5, 1) - (0.6 * 0.5) / Math.sqrt(2)) < 0.02, 'Gain was not applied');
    check(rms(mixed, 2.15, 2.35) > 0.15, 'Missing audio around a cut');
    results.push('mixing: muted clips, gain and adjoining cuts');
    const effect = await mixAudio([clip({ speed: 2, pitchSemitones: 12 })], buffers, 2.5);
    check(Math.abs(pitch(effect, 0.5, 2.1) - 880) < 8, 'Deliberate chipmunk pitch is not applied');
    const natural = await mixAudio([clip({ speed: 2, pitchSemitones: 0 })], buffers, 2.5);
    check(Math.abs(pitch(natural, 0.5, 2.1) - 440) < 8, 'Resetting pitch reuses the effect buffer');
    results.push(
      'pitch setting: deliberate chipmunk effect and natural reset use separate cached audio'
    );
    const surround = new AudioBuffer({ numberOfChannels: 6, length: sr, sampleRate: sr });
    surround.getChannelData(2).set(tone.getChannelData(0).subarray(sr, sr * 2));
    const surroundRegion = await prepareAudioRegion(surround, 0, 1, 2);
    check(surroundRegion.buffer.numberOfChannels === 2, 'Surround audio was not downmixed');
    check(rms(surroundRegion.buffer, 0.1, 0.4) > 0.1, 'Surround center audio disappeared');
    results.push('surround media: stereo downmix preserves center audio at changed speed');
    const canceled = await mixAudio([clip({ speed: 2 })], buffers, 3, () => true).then(
      () => false,
      (error) => error.name === 'ExportCanceled'
    );
    check(canceled, 'Audio preparation ignored export cancellation');

    const compact = new AudioBuffer({ numberOfChannels: 1, length: 44100, sampleRate: 44100 });
    for (let i = 0; i < compact.length; i++)
      compact.getChannelData(0)[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100);
    const mixedRate = await mixAudio(
      [clip({ assetId: 'b', trackStart: 0, in: 0, out: 4, speed: 2 })],
      new Map([['b', compact]]),
      2
    );
    check(
      Math.abs(pitch(mixedRate, 0.05, 0.4) - 440) < 8,
      '44.1 kHz source resampling changes pitch'
    );
    check(rms(mixedRate, 0.6, 1.9) === 0, 'A short audio track extends to match its longer video');
    const truncated = await mixAudio([clip({ speed: 0.5 })], buffers, 0.75);
    check(
      truncated.length === sr * 0.75 && rms(truncated, 0.4, 0.7) > 0.1,
      'Fixed duration truncates audio incorrectly'
    );
    check(
      (await mixAudio(
        [clip({ trackStart: 2, speed: NaN, muted: true }), clip({ gain: 0 })],
        new Map(),
        1
      )) === null,
      'Inaudible clips should not require decoding'
    );
    check(
      (await mixAudio([clip({ trackStart: 2 })], buffers, 1)) === null,
      'Audio beyond the export end is still processed'
    );
    results.push(
      'timeline windows: fixed end, zero gain, out-of-range clips, mixed sample rates and short audio tracks'
    );

    const canceledConsumer = new AbortController();
    const firstShared = prepareAudioRegion(tone, 1, 5, 1.234567, canceledConsumer.signal).then(
      () => false,
      (error) => error.name === 'AbortError'
    );
    const secondShared = prepareAudioRegion(tone, 1, 5, 1.234567);
    canceledConsumer.abort();
    check(await firstShared, 'A canceled consumer still receives prepared audio');
    const shared = await secondShared;
    check(rms(shared.buffer, 0.1, 1) > 0.1, 'Canceling one consumer also cancels another');
    check(
      (await prepareAudioRegion(tone, 1, 5, 1.234567)) === shared,
      'Prepared regions are not reused'
    );
    releaseAudioRegions(tone);
    check(
      (await prepareAudioRegion(tone, 1, 5, 1.234567)) !== shared,
      'Released regions remain cached'
    );
    results.push('shared preparation: independent cancellation, cache reuse and invalidation');

    const longSource = new AudioBuffer({ numberOfChannels: 1, length: sr * 20, sampleRate: sr });
    longSource.getChannelData(0).fill(0.2);
    const controller = new AbortController();
    const pendingLong = prepareAudioRegion(longSource, 0, 20, 0.025, controller.signal).then(
      () => false,
      (error) => error.name === 'AbortError'
    );
    // Let the expensive worker start before aborting so this exercises cancellation mid-processing.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const abortTime = performance.now();
    controller.abort();
    check(await pendingLong, 'Long tempo processing does not cancel');
    await prepareAudioRegion(tone, 1, 2, 1.876543);
    check(
      performance.now() - abortTime < 1500,
      'An abandoned worker job blocks subsequent playback'
    );
    const exportAbort = new AbortController();
    const canceledMix = mixAudio(
      [clip({ speed: 1.654321 })],
      buffers,
      4,
      () => false,
      exportAbort.signal
    ).then(
      () => false,
      (error) => error.name === 'ExportCanceled'
    );
    exportAbort.abort();
    check(await canceledMix, 'Export cannot cancel during audio preparation');
    results.push(
      'cancellation: long worker jobs and in-progress exports stop without blocking the next request'
    );

    const crashed = prepareAudioRegion(tone, 1, 5, 1.887766).then(
      () => false,
      (error) => error.message.includes('worker failed')
    );
    tempoWorkers.at(-1).onerror(new Event('error'));
    check(await crashed, 'Worker crash leaves an unresolved preparation');
    const recovered = await prepareAudioRegion(tone, 1, 5, 1.887766);
    check(
      rms(recovered.buffer, 0.1, 1) > 0.1,
      'Tempo processing does not recover after worker failure'
    );
    check(
      await prepareAudioRegion(tone, 1, 5, 1e-20).then(
        () => false,
        (error) => error.message.includes('too large')
      ),
      'Excessive audio allocation is not rejected before processing'
    );
    for (const invalid of [NaN, Infinity, -1]) {
      check(
        await prepareAudioRegion(tone, invalid, 5, 2).then(
          () => false,
          () => true
        ),
        'Invalid trim accepted'
      );
    }
    check(
      (await prepareAudioRegion(tone, 10, 11, 2)) === null,
      'An out-of-bounds trim produces audio'
    );
    results.push('failure recovery: worker restart, invalid trims and oversized output');

    // Use a real OfflineAudioContext as the mixer's context to capture exactly
    // what preview schedules, including resuming inside a sped-up clip.
    const NativeAudioContext = globalThis.AudioContext;
    let previewContext;
    globalThis.AudioContext = function () {
      previewContext = new OfflineAudioContext(2, sr * 4, sr);
      Object.defineProperty(previewContext, 'state', { get: () => 'running' });
      previewContext.close = async () => {};
      return previewContext;
    };
    const wav = (buffer) => {
      const bytes = new ArrayBuffer(44 + buffer.length * 4);
      const view = new DataView(bytes);
      const text = (offset, string) =>
        [...string].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));
      text(0, 'RIFF');
      view.setUint32(4, bytes.byteLength - 8, true);
      text(8, 'WAVE');
      text(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 2, true);
      view.setUint32(24, sr, true);
      view.setUint32(28, sr * 4, true);
      view.setUint16(32, 4, true);
      view.setUint16(34, 16, true);
      text(36, 'data');
      view.setUint32(40, buffer.length * 4, true);
      for (let i = 0; i < buffer.length; i++) {
        for (let c = 0; c < 2; c++)
          view.setInt16(44 + i * 4 + c * 2, buffer.getChannelData(c)[i] * 32767, true);
      }
      return bytes;
    };
    try {
      const mixer = new AudioMixer();
      const context = previewContext;
      await mixer.loadBuffer('a', wav(tone));
      mixer.play([clip({ speed: 2 })], 0.75, 1.5);
      check(mixer.currentTime === 0.75, 'Preview clock advances while preparing audio');
      await waitUntil(() => mixer.playing);
      const preview = await context.startRendering();
      check(
        Math.abs(pitch(preview, 0.1, 0.9) - 440) < 8,
        'Preview changes pitch at combined clip/global speed'
      );
      check(rms(preview, 0.85, 0.95) > 0.15, 'Resumed preview loses its tail');
      check(rms(preview, 1.02, 1.2) < 0.00001, 'Resumed preview exceeds clip end');
      mixer.pause();
      results.push('preview: 2× clip at 1.5× global speed, resuming inside clip');

      const pitchMixer = new AudioMixer();
      const pitchContext = previewContext;
      await pitchMixer.loadBuffer('a', wav(tone));
      pitchMixer.play([clip({ speed: 2, pitchSemitones: -12 })], 0.75, 1.5);
      await waitUntil(() => pitchMixer.playing);
      const pitchedPreview = await pitchContext.startRendering();
      check(
        Math.abs(pitch(pitchedPreview, 0.1, 0.9) - 220) < 8,
        'Preview pitch effect changes when combined with shuttle/clip speed'
      );
      results.push(
        'preview: deliberate deep-voice pitch stays independent of clip and shuttle speed'
      );

      const pausedMixer = new AudioMixer();
      const pausedContext = previewContext;
      await pausedMixer.loadBuffer('a', wav(tone));
      pausedMixer.play([clip({ speed: 1.7 })], 0);
      check(pausedMixer.preparing, 'Pending playback does not report preparation');
      pausedMixer.pause();
      check(!pausedMixer.preparing, 'Paused playback still reports preparation');
      await prepareAudioRegion(pausedMixer.getBuffer('a'), 1, 5, 1.7);
      // Allow the queued prepare callback to settle and verify it cannot restart paused audio.
      await new Promise((resolve) => setTimeout(resolve, 20));
      check(!pausedMixer.playing, 'Late audio preparation restarts a paused preview');
      check(
        rms(await pausedContext.startRendering(), 0, 4) === 0,
        'Paused preview schedules audio late'
      );
      results.push('preview: pause cancels asynchronous playback preparation');

      const rapidMixer = new AudioMixer();
      const rapidContext = previewContext;
      await rapidMixer.loadBuffer('a', wav(tone));
      rapidMixer.play([clip({ speed: 2 })], 0);
      rapidMixer.play([clip({ speed: 4 })], 0);
      await waitUntil(() => rapidMixer.playing);
      check(!rapidMixer.preparing, 'Playing mixer still reports preparation');
      const rapid = await rapidContext.startRendering();
      check(
        rms(rapid, 1.05, 1.15) > 0.1 && rms(rapid, 1.3, 2) === 0,
        'A stale play request schedules after a new speed edit'
      );
      rapidMixer.destroy();
      rapidMixer.destroy();
      check(!rapidMixer.playing, 'Destroyed mixer still reports playback');
      check(!rapidMixer.preparing, 'Destroyed mixer still reports preparation');
      results.push('preview: rapid speed edits use the latest request; destruction is idempotent');

      const releasedMixer = new AudioMixer();
      const releasedContext = previewContext;
      await releasedMixer.loadBuffer('a', wav(tone));
      releasedMixer.play([clip({ speed: 1.998877 })], 0);
      releasedMixer.releaseBuffers();
      // Leave the queued playback preparation window open to catch a late start after release.
      await new Promise((resolve) => setTimeout(resolve, 30));
      check(
        !releasedMixer.playing && rms(await releasedContext.startRendering(), 0, 4) === 0,
        'Project release allows prepared audio to start late'
      );
      results.push('preview: releasing project assets cancels pending playback');

      const seekingMixer = new AudioMixer();
      const seekingContext = previewContext;
      await seekingMixer.loadBuffer('a', wav(tone));
      seekingMixer.play([clip({ speed: 2 })], 0);
      seekingMixer.seek(0.75);
      await waitUntil(() => seekingMixer.playing);
      const sought = await seekingContext.startRendering();
      check(
        rms(sought, 1.35, 1.45) > 0.1 && rms(sought, 1.6, 2) === 0,
        'Seeking during preparation schedules the wrong source range'
      );
      results.push('preview: seeking during preparation replaces the pending request');

      const loadingMixer = new AudioMixer();
      const nativeTrack = Input.prototype.getPrimaryAudioTrack;
      let finishDecode;
      const gate = new Promise((resolve) => {
        finishDecode = resolve;
      });
      Input.prototype.getPrimaryAudioTrack = async function () {
        await gate;
        return nativeTrack.call(this);
      };
      const load = loadingMixer.loadBuffer('pending', wav(tone));
      let collected = false;
      const collecting = loadingMixer.getExportBuffers(['pending']).then((value) => {
        collected = true;
        return value;
      });
      // Keep decode blocked for an observation interval to verify export snapshots don't await it.
      await new Promise((resolve) => setTimeout(resolve, 20));
      check(!collected, 'Export does not wait for audio decode');
      finishDecode();
      check((await collecting).has('pending'), 'Export snapshot is missing newly decoded audio');
      await load;
      Input.prototype.getPrimaryAudioTrack = nativeTrack;
      await loadingMixer.loadBuffer('broken', new Uint8Array([1, 2, 3, 4]).buffer);
      const failed = await loadingMixer.getExportBuffers(['broken']).then(
        () => false,
        (error) => error.message.includes('could not be decoded')
      );
      check(failed, 'Audio decode failure is silently exported');
      loadingMixer.releaseBuffers(['broken']);
      check(
        await loadingMixer.getExportBuffers(['broken']).then(
          () => false,
          (error) => error.message.includes('unavailable')
        ),
        'Released audio is silently treated as video-only media'
      );
      results.push('import/export: waits for decode, reports failed audio, clears stale errors');

      const replacingMixer = new AudioMixer();
      let releaseOld;
      const oldGate = new Promise((resolve) => {
        releaseOld = resolve;
      });
      let entered;
      const entering = new Promise((resolve) => {
        entered = resolve;
      });
      let calls = 0;
      Input.prototype.getPrimaryAudioTrack = async function () {
        if (++calls === 1) {
          entered();
          await oldGate;
        }
        return nativeTrack.call(this);
      };
      const oldLoad = replacingMixer.loadBuffer('a', wav(tone));
      await entering;
      const snapshot = replacingMixer.getExportBuffers(['a']);
      const replacement = new AudioBuffer({ numberOfChannels: 2, length: sr, sampleRate: sr });
      for (let i = 0; i < sr; i++)
        replacement.getChannelData(0)[i] = 0.5 * Math.sin((2 * Math.PI * 880 * i) / sr);
      await replacingMixer.loadBuffer('a', wav(replacement));
      releaseOld();
      check((await oldLoad) === null, 'A stale decoder returns data to an old import');
      const latest = (await snapshot).get('a');
      check(
        Math.abs(pitch(latest, 0.1, 0.8) - 880) < 8,
        'An export snapshot uses stale audio after relinking'
      );
      Input.prototype.getPrimaryAudioTrack = nativeTrack;
      results.push(
        'relink race: old decoding cannot overwrite the replacement or its export snapshot'
      );
    } finally {
      globalThis.AudioContext = NativeAudioContext;
    }

    for (const changes of [{ gain: 0.5 }, { muted: true }]) {
      const analysis = await analyzeFastConcat({
        clips: [
          clip({
            trackId: 'v',
            trackKind: 'video',
            trackStart: 0,
            gain: 1,
            muted: false,
            ...changes
          })
        ],
        files: new Map(),
        resolution: 'source',
        format: 'auto'
      });
      check(
        !analysis.eligible && analysis.reason.includes('gain or mute'),
        'Fast remux ignores audio edits'
      );
    }
    results.push('fast remux: gain/mute edits use the audio-rendering path');
    const pitchedRemux = await analyzeFastConcat({
      clips: [clip({ trackKind: 'video', trackId: 'v', trackStart: 0, pitchSemitones: 7 })],
      files: new Map(),
      resolution: 'source',
      format: 'auto'
    });
    check(
      !pitchedRemux.eligible && pitchedRemux.reason.includes('pitch'),
      'Remux ignores pitch edits'
    );

    const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
    const canvas = new OffscreenCanvas(64, 64);
    canvas.getContext('2d').fillRect(0, 0, 64, 64);
    const video = new CanvasSource(canvas, { codec: 'vp8', bitrate: 100000 });
    output.addVideoTrack(video);
    await output.start();
    await video.add(0, 0.1);
    video.close();
    await output.finalize();
    const videoOnlyBytes = output.target.buffer;
    const videoOnlyMixer = new AudioMixer();
    await videoOnlyMixer.loadBuffer('silent-video', videoOnlyBytes);
    check(
      (await videoOnlyMixer.getExportBuffers(['silent-video'])).size === 0,
      'Video-only input incorrectly fails audio validation'
    );
    videoOnlyMixer.destroy();
    results.push('video-only media: exports without a false audio error');

    const delayedOutput = new Output({
      format: new WebMOutputFormat(),
      target: new BufferTarget()
    });
    const delayedVideo = new CanvasSource(canvas, { codec: 'vp8', bitrate: 100000 });
    const delayedAudio = new AudioSampleSource({ codec: 'opus', bitrate: 96000 });
    delayedOutput.addVideoTrack(delayedVideo);
    delayedOutput.addAudioTrack(delayedAudio);
    await delayedOutput.start();
    for (const [timestamp, duration] of [
      [0, 0.5],
      [0.5, 0.5],
      [1, 1],
      [2, 1]
    ])
      await delayedVideo.add(timestamp, duration, { keyFrame: true });
    const delayedTone = new AudioBuffer({ numberOfChannels: 2, length: sr, sampleRate: sr });
    delayedTone.getChannelData(0).set(tone.getChannelData(0).subarray(sr, sr * 2));
    delayedTone.getChannelData(1).set(delayedTone.getChannelData(0));
    for (const delayedSample of AudioSample.fromAudioBuffer(delayedTone, 1)) {
      await delayedAudio.add(delayedSample);
      delayedSample.close();
    }
    delayedAudio.close();
    delayedVideo.close();
    await delayedOutput.finalize();
    const delayedMixer = new AudioMixer();
    const delayedBuffer = await delayedMixer.loadBuffer('delayed', delayedOutput.target.buffer);
    check(
      rms(delayedBuffer, 0.1, 0.8) < 0.001,
      'A late-starting audio track was shifted to time zero'
    );
    check(rms(delayedBuffer, 1.1, 1.8) > 0.1, 'A late-starting audio track lost its content');
    delayedMixer.destroy();
    results.push('source timestamps: late-starting audio remains aligned to video');

    const remuxClip = clip({
      kind: 'video',
      trackKind: 'video',
      trackId: 'v',
      trackStart: 0,
      in: 0.5,
      out: 3
    });
    const remuxOptions = {
      clips: [remuxClip],
      files: new Map([['a', new File([delayedOutput.target.buffer], 'delayed.webm')]]),
      resolution: 'source',
      format: 'webm',
      totalDuration: 2.5,
      onProgress: () => {},
      shouldCancel: () => false
    };
    const remuxAnalysis = await analyzeFastConcat(remuxOptions);
    check(remuxAnalysis.eligible, `Delayed source cannot remux: ${remuxAnalysis.reason}`);
    const remuxed = await fastConcatExport(remuxOptions);
    const remuxInput = new Input({ source: new BlobSource(remuxed), formats: ALL_FORMATS });
    const remuxTrack = await remuxInput.getPrimaryAudioTrack();
    check(
      remuxTrack && Math.abs((await remuxTrack.getFirstTimestamp()) - 0.5) < 0.03,
      'Remux drops audio when the cut starts before the audio track'
    );
    remuxInput.dispose();
    check(
      !(await analyzeFastConcat({ ...remuxOptions, totalDuration: 1 })).eligible,
      'Remux ignores a shorter fixed sequence duration'
    );
    check(
      !(await analyzeFastConcat({ ...remuxOptions, totalDuration: 4 })).eligible,
      'Remux ignores trailing silence in a longer fixed sequence'
    );
    const packetCut = await analyzeFastConcat({
      ...remuxOptions,
      totalDuration: undefined,
      clips: [{ ...remuxClip, in: 0, out: 1.005 }]
    });
    check(
      !packetCut.eligible && packetCut.reason.includes('audio trim'),
      'Remux accepts a partial audio packet at a cut'
    );
    const smallGap = await analyzeFastConcat({
      ...remuxOptions,
      totalDuration: undefined,
      clips: [{ ...remuxClip, trackStart: 0.01 }]
    });
    check(
      !smallGap.eligible && smallGap.reason.includes('gaps'),
      'Remux ignores a small intentional audio gap'
    );
    results.push(
      'remux boundaries: delayed audio, packet-accurate trims, small gaps and fixed sequence duration'
    );

    // Exercise the complete compositor → encoder → muxer path, then decode the
    // resulting audio track and measure its second half, where the original bug cut out.
    for (const format of ['webm', 'mp4']) {
      for (const pitchSemitones of [0, 12]) {
        const blob = await exportTimeline({
          width: 64,
          height: 64,
          frameRate: 10,
          totalDuration: 2.5,
          quality: 'low',
          format,
          clips: [clip({ speed: 2, pitchSemitones })],
          files: new Map(),
          audioBuffers: buffers,
          onProgress: () => {},
          shouldCancel: () => false
        });
        check(blob.type === `video/${format}`, `${format} export fell back to another format`);
        const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
        check((await input.getPrimaryAudioTrack()) !== null, 'Rendered output has no audio track');
        input.dispose();
        const decoder = new NativeAudioContext();
        const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
        check(
          Math.abs(pitch(decoded, 0.5, 2.1) - 440 * 2 ** (pitchSemitones / 12)) < 8,
          'Encoded output has the wrong pitch'
        );
        check(rms(decoded, 2.05, 2.15) > 0.15, 'Encoded output loses the second half of audio');
        check(rms(decoded, 2.3, 2.45) < 0.001, 'Encoded output leaks audio past clip end');
        await decoder.close();
        const reimportedMixer = new AudioMixer();
        const reimported = await reimportedMixer.loadBuffer('render', await blob.arrayBuffer());
        check(
          reimported &&
            Math.abs(pitch(reimported, 0.5, 2.1) - 440 * 2 ** (pitchSemitones / 12)) < 8,
          'Re-importing rendered media changes its audio pitch or alignment'
        );
        reimportedMixer.destroy();
        results.push(
          `encoded ${format.toUpperCase()}: ${pitchSemitones === 0 ? 'natural pitch' : 'deliberate chipmunk effect'} and complete audio through the clip tail`
        );
      }
    }
    return results;
  });
  assert.ok(checks.length >= 12);
  assert.deepEqual(pageErrors, [], 'Unexpected browser errors');
  for (const check of checks) console.log(`✓ ${check}`);
} finally {
  await closeCheckHarness(server, browser);
}
