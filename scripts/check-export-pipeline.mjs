import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  closeCheckHarness
} from './check-harness.mjs';
const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  page.on('console', (message) => {
    if (message.type() === 'log') console.log(message.text());
  });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(server.resolvedUrls.local[0]);
  const results = await page.evaluate(async () => {
    const m = await import('/node_modules/.vite/deps/mediabunny.js');
    const { prepareExport } = await import('/src/engine/exportPlan.ts');
    const { executeExport } = await import('/src/engine/exportPipeline.ts');
    const { TransactionalDestination } = await import('/src/engine/exportDestinations.ts');
    const canvas = new OffscreenCanvas(320, 180),
      context = canvas.getContext('2d');
    const output = new m.Output({ target: new m.BufferTarget(), format: new m.WebMOutputFormat() });
    const video = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 300000 });
    output.addVideoTrack(video, { frameRate: 15 });
    await output.start();
    for (let f = 0; f < 30; f++) {
      context.fillStyle = `rgb(${f * 8},50,100)`;
      context.fillRect(0, 0, 320, 180);
      await video.add(f / 15, 1 / 15);
    }
    video.close();
    await output.finalize();
    const file = new File([output.target.buffer], 'source.webm');
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: 96000, sampleRate: 48000 });
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < buffer.length; i++)
        buffer.getChannelData(c)[i] = Math.sin((i / 48000) * 2 * Math.PI * 440) * 0.2;
    const ao = new m.Output({ target: new m.BufferTarget(), format: new m.WebMOutputFormat() });
    const as = new m.AudioBufferSource({ codec: 'opus', bitrate: 96000 });
    ao.addAudioTrack(as);
    await ao.start();
    await as.add(buffer);
    as.close();
    await ao.finalize();
    const audioFile = new File([ao.target.buffer], 'audio.webm');
    const clip = {
      clipId: 'v',
      assetId: 'v',
      kind: 'video',
      trackKind: 'video',
      trackId: 'v',
      trackIndex: 0,
      trackStart: 0,
      in: 0,
      out: 2,
      speed: 1,
      gain: 1,
      muted: false
    };
    const audioClip = {
      ...clip,
      clipId: 'a',
      assetId: 'a',
      kind: 'audio',
      trackKind: 'audio',
      trackId: 'a',
      gain: 0.5
    };
    const settings = {
      fps: 30,
      quality: 'low',
      format: 'webm',
      resolution: 'source',
      fastConcat: true
    };
    const snapshot = {
      clips: [clip, audioClip],
      files: new Map([
        ['v', file],
        ['a', audioFile]
      ]),
      settings,
      width: 320,
      height: 180,
      totalDuration: 2,
      filename: 'pipeline'
    };
    async function hashes(blob) {
      const input = new m.Input({ source: new m.BlobSource(blob), formats: m.ALL_FORMATS });
      try {
        const track = await input.getPrimaryVideoTrack();
        const out = [];
        for await (const p of new m.EncodedPacketSink(track).packets())
          out.push(
            Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', p.data))).join(',')
          );
        return out;
      } finally {
        input.dispose();
      }
    }
    async function inspect(blob) {
      const input = new m.Input({ source: new m.BlobSource(blob), formats: m.ALL_FORMATS });
      try {
        const track = await input.getPrimaryVideoTrack();
        let frames = 0,
          previous = -Infinity;
        for await (const sample of new m.VideoSampleSink(track).samples()) {
          if (sample.timestamp <= previous) throw new Error('Frame timestamps did not advance');
          previous = sample.timestamp;
          frames++;
          sample.close();
        }
        const audio = await input.getPrimaryAudioTrack();
        let sum = 0,
          count = 0;
        if (audio)
          for await (const { buffer } of new m.AudioBufferSink(audio).buffers())
            for (const v of buffer.getChannelData(0)) {
              sum += v * v;
              count++;
            }
        return {
          frames,
          duration: await input.computeDuration(),
          rms: count ? Math.sqrt(sum / count) : null
        };
      } finally {
        input.dispose();
      }
    }
    async function inspectTransform(blob) {
      const input = new m.Input({ source: new m.BlobSource(blob), formats: m.ALL_FORMATS });
      try {
        const track = await input.getPrimaryVideoTrack();
        const sample = await new m.VideoSampleSink(track).getSample(0);
        if (!sample) throw new Error('Transformed export had no first video frame');
        const canvas = new OffscreenCanvas(320, 180),
          context = canvas.getContext('2d');
        sample.draw(context, 0, 0, 320, 180);
        sample.close();
        const pixel = (x, y) => Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
        return {
          frames: 1,
          duration: await input.computeDuration(),
          inside: pixel(80, 90),
          outside: pixel(240, 90)
        };
      } finally {
        input.dispose();
      }
    }
    const results = [];
    function checkTimings(logs, stages) {
      for (const stage of [
        ...stages,
        'Render attempt wall time',
        'Destination commit/download preparation'
      ]) {
        if (!logs.some((line) => line.startsWith(stage) && /: \d+\.\d ms$/.test(line)))
          throw new Error(`Missing render timing: ${stage}\n${logs.join('\n')}`);
      }
    }
    for (const worker of [false, true]) {
      const plan = await prepareExport({
        ...snapshot,
        settings: { ...settings, quality: 'source' }
      });
      const start = performance.now();
      const result = await executeExport(plan, new TransactionalDestination(), {
        signal: new AbortController().signal,
        audioBuffers: new Map([['a', buffer]]),
        worker,
        onProgress() {}
      });
      results.push({
        test: 'hybrid',
        worker,
        video: plan.video,
        reasons: plan.reasons,
        audio: plan.audio,
        hashesPreserved:
          JSON.stringify(await hashes(result.blob)) === JSON.stringify(await hashes(file)),
        ...(await inspect(result.blob)),
        ms: performance.now() - start
      });
    }
    for (const worker of [false, true]) {
      const plan = await prepareExport({
        ...snapshot,
        clips: [clip],
        settings: { ...settings, fastConcat: false }
      });
      const result = await executeExport(plan, new TransactionalDestination(), {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        worker,
        onProgress() {}
      });
      results.push({ test: 'direct', worker, route: plan.video, ...(await inspect(result.blob)) });
    }
    for (const worker of [false, true]) {
      const transformedClip = {
        ...clip,
        transform: {
          x: 0.25,
          y: 0.5,
          scaleX: 0.5,
          scaleY: 0.5,
          rotation: 30,
          flipX: false,
          flipY: false
        }
      };
      const plan = await prepareExport({
        ...snapshot,
        clips: [transformedClip],
        settings: { ...settings, fastConcat: false }
      });
      const logs = [];
      const result = await executeExport(plan, new TransactionalDestination(), {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        worker,
        onProgress() {},
        onLog: (line) => logs.push(line)
      });
      results.push({
        test: 'transformed-output',
        worker,
        workerUsed: logs.some((line) => line.startsWith('Worker (including startup):')),
        route: plan.video,
        ...(await inspectTransform(result.blob))
      });
    }
    const softwareClip = {
      ...clip,
      transform: {
        x: 0.25,
        y: 0.5,
        scaleX: 0.5,
        scaleY: 0.5,
        rotation: 30,
        flipX: false,
        flipY: false
      }
    };
    const softwareBase = await prepareExport({
      ...snapshot,
      clips: [softwareClip],
      settings: { ...settings, format: 'mp4', fastConcat: false }
    });
    const transformedSoftwarePlan = {
      ...softwareBase,
      candidates: softwareBase.candidates.filter((candidate) => candidate.software)
    };
    if (!transformedSoftwarePlan.candidates.length)
      throw new Error('No forced software H.264 candidate');
    const softwareResult = await executeExport(
      transformedSoftwarePlan,
      new TransactionalDestination(),
      {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        onProgress() {}
      }
    );
    results.push({
      test: 'transformed-software-output',
      route: transformedSoftwarePlan.video,
      ...(await inspectTransform(softwareResult.blob))
    });

    const imageCanvas = new OffscreenCanvas(320, 180),
      imageContext = imageCanvas.getContext('2d');
    imageContext.fillStyle = 'rgb(37,99,235)';
    imageContext.fillRect(0, 0, 320, 180);
    const imageFile = new File(
      [await imageCanvas.convertToBlob({ type: 'image/png' })],
      'still.png'
    );
    const imageClip = { ...softwareClip, clipId: 'still', assetId: 'still', kind: 'image' };
    const imagePlan = await prepareExport({
      ...snapshot,
      clips: [imageClip],
      files: new Map([...snapshot.files, ['still', imageFile]]),
      settings: { ...settings, fastConcat: false }
    });
    const imageResult = await executeExport(imagePlan, new TransactionalDestination(), {
      signal: new AbortController().signal,
      audioBuffers: new Map(),
      onProgress() {}
    });
    results.push({
      test: 'transformed-image-output',
      route: imagePlan.video,
      ...(await inspectTransform(imageResult.blob))
    });
    const sequencePlan = await prepareExport({
      ...snapshot,
      clips: [clip, { ...clip, clipId: 'v-2', trackStart: 2 }],
      totalDuration: 4,
      settings: { ...settings, fastConcat: false }
    });
    const sequenceResult = await executeExport(sequencePlan, new TransactionalDestination(), {
      signal: new AbortController().signal,
      audioBuffers: new Map([['v', buffer]]),
      worker: false,
      onProgress() {}
    });
    results.push({
      test: 'direct-sequence',
      route: sequencePlan.video,
      ...(await inspect(sequenceResult.blob))
    });
    // Rebase exactly 100 complete Opus packets to exercise unchanged audio copying.
    const sourceAudio = new m.Input({
      source: new m.BlobSource(audioFile),
      formats: m.ALL_FORMATS
    });
    const sourceTrack = await sourceAudio.getPrimaryAudioTrack(),
      sourceConfig = await sourceTrack.getDecoderConfig();
    const aligned = new m.Output({ target: new m.BufferTarget(), format: new m.Mp4OutputFormat() });
    const copied = new m.EncodedAudioPacketSource('opus');
    aligned.addAudioTrack(copied);
    await aligned.start();
    let n = 0;
    for await (const packet of new m.EncodedPacketSink(sourceTrack).packets()) {
      if (n >= 100) break;
      await copied.add(
        packet.clone({ timestamp: n * 0.02, duration: 0.02 }),
        n === 0 ? { decoderConfig: sourceConfig } : undefined
      );
      n++;
    }
    copied.close();
    await aligned.finalize();
    sourceAudio.dispose();
    const alignedFile = new File([aligned.target.buffer], 'aligned.mp4');
    for (const sourcePreserving of [true, false]) {
      const plan = await prepareExport({
        ...snapshot,
        files: new Map([
          ['v', file],
          ['a', alignedFile]
        ]),
        clips: [clip, { ...audioClip, gain: 1 }],
        settings: { ...settings, fastConcat: sourcePreserving }
      });
      const result = await executeExport(plan, new TransactionalDestination(), {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        worker: true,
        onProgress() {}
      });
      results.push({
        test: 'audio-copy',
        sourcePreserving,
        video: plan.video,
        audio: plan.audio,
        ...(await inspect(result.blob))
      });
    }
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('splice-pipeline-test.webm', { create: true });
    const sentinel = new Uint8Array([1, 2, 3, 4]);
    const writable = await handle.createWritable();
    await writable.write(sentinel);
    await writable.close();
    const controller = new AbortController();
    const plan = await prepareExport(snapshot);
    try {
      await executeExport(plan, new TransactionalDestination(handle), {
        signal: controller.signal,
        audioBuffers: new Map([['a', buffer]]),
        worker: true,
        onProgress(pct) {
          if (pct > 10) controller.abort();
        }
      });
    } catch {
      /* Expected cancellation; the sentinel check below verifies abort. */
    }
    const preserved =
      Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer())).join(',') ===
      '1,2,3,4';
    const saved = await executeExport(plan, new TransactionalDestination(handle), {
      signal: new AbortController().signal,
      audioBuffers: new Map([['a', buffer]]),
      worker: true,
      onProgress() {}
    });
    results.push({
      test: 'disk',
      preserved,
      kind: saved.kind,
      ...(await inspect(await handle.getFile()))
    });
    await root.removeEntry('splice-pipeline-test.webm');
    for (const worker of [false, true]) {
      const limitedPlan = await prepareExport({
        ...snapshot,
        clips: [clip],
        settings: { ...settings, fastConcat: false }
      });
      let code;
      try {
        await executeExport(limitedPlan, new TransactionalDestination(undefined, 1000), {
          signal: new AbortController().signal,
          audioBuffers: new Map(),
          worker,
          onProgress() {}
        });
      } catch (error) {
        code = error.code;
      }
      results.push({ test: 'encoded-limit', worker, code });
    }
    for (const decodeConcurrency of [1, 2, 4]) {
      const logs = [];
      const layered = [0, 1, 2, 3].map((index) => ({
        ...clip,
        clipId: `layer-${index}`,
        trackId: `layer-${index}`,
        trackIndex: index
      }));
      const plan = await prepareExport(
        { ...snapshot, clips: layered, settings: { ...settings, fastConcat: false } },
        undefined,
        { decodeConcurrency }
      );
      const result = await executeExport(plan, new TransactionalDestination(), {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        worker: true,
        onLog: (line) => logs.push(line),
        onProgress() {}
      });
      checkTimings(logs, [
        'Source frame decode wait',
        'Canvas composition',
        'Video encoder/mux admission',
        'Mux finalization'
      ]);
      results.push({ test: 'decode-trials', decodeConcurrency, ...(await inspect(result.blob)) });
    }
    const slowPlan = await prepareExport({
      ...snapshot,
      clips: [clip],
      settings: { ...settings, fastConcat: false }
    });
    let activeWrites = 0,
      maxActiveWrites = 0,
      maxChunk = 0,
      closed = false;
    const slowHandle = {
      name: 'slow.webm',
      async createWritable() {
        return {
          async write({ data }) {
            activeWrites++;
            maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
            maxChunk = Math.max(maxChunk, data.byteLength);
            await new Promise((resolve) => setTimeout(resolve, 2));
            activeWrites--;
          },
          async close() {
            await new Promise((resolve) => setTimeout(resolve, 2));
            closed = true;
          },
          async abort() {}
        };
      }
    };
    await executeExport(slowPlan, new TransactionalDestination(slowHandle), {
      signal: new AbortController().signal,
      audioBuffers: new Map(),
      worker: true,
      onProgress() {}
    });
    results.push({ test: 'backpressure', maxActiveWrites, maxChunk, closed });
    let opens = 0,
      aborted = false;
    const quotaHandle = {
      name: 'quota.webm',
      async createWritable() {
        opens++;
        return {
          async write() {
            throw new DOMException('Injected disk full', 'QuotaExceededError');
          },
          async close() {},
          async abort() {
            aborted = true;
          }
        };
      }
    };
    let quotaCode;
    try {
      await executeExport(slowPlan, new TransactionalDestination(quotaHandle), {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        worker: true,
        onProgress() {}
      });
    } catch (error) {
      quotaCode = error.code;
    }
    results.push({ test: 'quota', opens, aborted, code: quotaCode });
    const mp4Plan = await prepareExport({
      ...snapshot,
      clips: [clip],
      settings: { ...settings, format: 'mp4', fastConcat: false }
    });
    const mp4Handle = await root.getFileHandle('splice-pipeline-test.mp4', { create: true });
    const mp4Result = await executeExport(mp4Plan, new TransactionalDestination(mp4Handle), {
      signal: new AbortController().signal,
      audioBuffers: new Map(),
      worker: true,
      onProgress() {}
    });
    results.push({
      test: 'mp4-disk',
      kind: mp4Result.kind,
      ...(await inspect(await mp4Handle.getFile()))
    });
    const mp4MixedPlan = await prepareExport({
      ...snapshot,
      settings: { ...settings, format: 'mp4', fastConcat: false }
    });
    const mp4Mixed = await executeExport(mp4MixedPlan, new TransactionalDestination(mp4Handle), {
      signal: new AbortController().signal,
      audioBuffers: new Map([['a', buffer]]),
      worker: true,
      onProgress() {}
    });
    results.push({
      test: 'mp4-mixed-disk',
      kind: mp4Mixed.kind,
      ...(await inspect(await mp4Handle.getFile()))
    });
    await root.removeEntry('splice-pipeline-test.mp4');
    const softwarePlan = await prepareExport({
      ...snapshot,
      files: new Map([
        ['v', file],
        ['a', alignedFile]
      ]),
      clips: [clip, { ...audioClip, gain: 1 }],
      settings: { ...settings, format: 'mp4', fastConcat: false }
    });
    const softwareLogs = [];
    const software = await executeExport(
      { ...softwarePlan, candidates: softwarePlan.candidates.filter((c) => c.software) },
      new TransactionalDestination(),
      {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        worker: false,
        onLog: (line) => softwareLogs.push(line),
        onProgress() {}
      }
    );
    checkTimings(softwareLogs, [
      'Source frame decode wait',
      'Canvas composition',
      'Canvas pixel readback',
      'Software video encoding',
      'Software encoder finalization',
      'Audio encoder/mux admission',
      'Mux finalization'
    ]);
    results.push({
      test: 'software-audio-copy',
      audio: softwarePlan.audio,
      ...(await inspect(software.blob))
    });
    const { disposeExportWorker } = await import('/src/engine/exportWorker.ts');
    disposeExportWorker();
    const NativeWorker = globalThis.Worker;
    globalThis.Worker = class {
      constructor() {
        throw new Error('Worker startup failure injected');
      }
    };
    try {
      const fallback = await executeExport(mp4Plan, new TransactionalDestination(), {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        worker: true,
        onProgress() {}
      });
      results.push({ test: 'worker-fallback', ...(await inspect(fallback.blob)) });
    } finally {
      globalThis.Worker = NativeWorker;
      disposeExportWorker();
    }
    const { mixAudio } = await import('/src/engine/Exporter.ts');
    const { exportAudioWindows } = await import('/src/engine/exportAudio.ts');
    for (const config of [
      { channels: 1, sampleRate: 44100, speed: 1, pitch: 0, start: -0.15 },
      { channels: 2, sampleRate: 48000, speed: 2, pitch: 7, start: 0.2 },
      { channels: 6, sampleRate: 44100, speed: 0.75, pitch: -3, start: -0.2 }
    ]) {
      const source = new AudioBuffer({
        numberOfChannels: config.channels,
        length: config.sampleRate * 12,
        sampleRate: config.sampleRate
      });
      for (let c = 0; c < config.channels; c++)
        for (let n = 0; n < source.length; n++)
          source.getChannelData(c)[n] =
            0.1 * Math.sin((2 * Math.PI * (220 + c * 110) * n) / config.sampleRate);
      const clips = [
        {
          ...audioClip,
          assetId: 'reference',
          in: 0.1,
          out: 11.9,
          gain: 0.7,
          leftGain: 0.8,
          rightGain: 1.2,
          speed: config.speed,
          pitchSemitones: config.pitch,
          trackStart: config.start
        }
      ];
      const buffers = new Map([['reference', source]]);
      const reference = await mixAudio(clips, buffers, 10);
      for (const windowSeconds of [1, 4]) {
        const channels = [new Float32Array(480000), new Float32Array(480000)];
        let offset = 0,
          maxWindow = 0;
        for await (const window of exportAudioWindows(
          clips,
          buffers,
          10,
          new AbortController().signal,
          windowSeconds
        )) {
          maxWindow = Math.max(maxWindow, window.length);
          channels.forEach((c, i) => c.set(window.getChannelData(i), offset));
          offset += window.length;
        }
        let squared = 0;
        for (let c = 0; c < 2; c++)
          for (let n = 0; n < 480000; n++)
            squared += (channels[c][n] - reference.getChannelData(c)[n]) ** 2;
        results.push({
          test: 'audio-windows',
          config,
          windowSeconds,
          differenceRms: Math.sqrt(squared / 960000),
          maxWindow,
          samples: offset
        });
      }
    }
    return results;
  });
  assert.deepEqual(pageErrors, [], 'Unexpected global browser errors');
  console.log(JSON.stringify(results, null, 2));
  if (process.argv[2])
    await fs.writeFile(
      process.argv[2],
      JSON.stringify(
        {
          date: new Date().toISOString(),
          browser: browser.version(),
          environment:
            'Linux headless Chromium, software graphics; synthetic export fixtures and 10-second audio continuity cases.',
          results
        },
        null,
        2
      ) + '\n'
    );
  for (const result of results) {
    if (result.test === 'hybrid') {
      assert.equal(result.audio, 'encode');
      if (result.video === 'copy') assert.equal(result.hashesPreserved, true);
      assert.ok(Math.abs(result.rms - 0.0707) < 0.008);
      assert.equal(result.frames, result.video === 'copy' ? 30 : 60);
    }
    if (result.test === 'direct') {
      assert.equal(result.route, 'direct');
      assert.equal(result.frames, 60);
    }
    if (result.test === 'transformed-output') {
      assert.equal(result.route, 'composite');
      if (result.worker) assert.equal(result.workerUsed, true);
      assert.ok(result.inside[2] > 40, `transformed media missing at expected position: ${result}`);
      assert.ok(result.outside[2] < 35, `unscaled media leaked outside its transform: ${result}`);
    }
    if (
      result.test === 'transformed-software-output' ||
      result.test === 'transformed-image-output'
    ) {
      assert.equal(result.route, 'composite');
      assert.ok(
        result.inside[2] > 40,
        `transformed source missing at expected position: ${result}`
      );
      assert.ok(result.outside[2] < 35, `transformed source leaked outside its bounds: ${result}`);
    }
    if (result.test === 'direct-sequence') {
      assert.equal(result.route, 'direct');
      assert.equal(result.frames, 120);
      assert.ok(Math.abs(result.duration - 4) < 0.1);
    }
    if (result.test === 'audio-copy') {
      assert.equal(result.audio, 'copy');
      assert.ok(['copy', 'direct', 'composite'].includes(result.video));
    }
    if (result.test === 'software-audio-copy') {
      assert.equal(result.audio, 'copy');
      assert.ok(result.rms > 0.1);
    }
    if (result.test === 'mp4-mixed-disk') {
      assert.equal(result.kind, 'saved');
      assert.ok(Math.abs(result.rms - 0.0707) < 0.008);
      assert.equal(result.frames, 60);
    }
    if (result.test === 'mp4-disk') assert.equal(result.kind, 'saved');
    if (result.test === 'disk') {
      assert.equal(result.preserved, true);
      assert.equal(result.kind, 'saved');
    }
    if (result.test === 'decode-trials') assert.equal(result.frames, 60);
    if (result.test === 'backpressure') {
      assert.equal(result.maxActiveWrites, 1);
      assert.ok(result.maxChunk <= 1024 ** 2);
      assert.equal(result.closed, true);
      continue;
    }
    if (result.test === 'quota') {
      assert.equal(result.code, 'destination');
      assert.equal(result.opens, 1);
      assert.equal(result.aborted, true);
      continue;
    }
    if (result.test === 'encoded-limit') {
      assert.equal(result.code, 'size-limit');
      continue;
    }
    if (result.test === 'audio-windows') {
      assert.ok(result.differenceRms < 0.003, JSON.stringify(result));
      assert.equal(result.maxWindow, result.windowSeconds * 48000);
      assert.equal(result.samples, 480000);
    } else if (result.test !== 'direct-sequence') assert.ok(Math.abs(result.duration - 2) < 0.1);
  }
} finally {
  await closeCheckHarness(server, browser);
}
