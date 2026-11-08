// Browser-only, opt-in experiments against the installed Mediabunny and Splice exporter.
import * as m from 'mediabunny';

const fail = (message) => {
  throw new Error(message);
};
const check = (value, message) => value || fail(message);
const elapsed = (start) => Math.round((performance.now() - start) * 100) / 100;
const heap = () => performance.memory?.usedJSHeapSize ?? null;
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const errorText = (error) => `${error.name}: ${error.message}`;

function paint(ctx, frame, width, height) {
  ctx.fillStyle = `rgb(${(frame * 17) % 256},${(frame * 7) % 256},${(frame * 3) % 256})`;
  ctx.fillRect(0, 0, width, height);
  for (let n = 0; n < 16; n++) {
    ctx.fillStyle = `rgb(${((frame + n) * 11) % 256},${n * 13},${255 - n * 11})`;
    ctx.fillRect((frame * 11 + n * 97) % width, (n * 31) % height, 80, 55);
  }
}

export function environment() {
  const canvas = new OffscreenCanvas(2, 2);
  const gl = canvas.getContext('webgl');
  const extension = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    userAgent: navigator.userAgent,
    secureContext: isSecureContext,
    crossOriginIsolated,
    logicalCores: navigator.hardwareConcurrency,
    deviceMemoryGiB: navigator.deviceMemory ?? null,
    videoEncoder: typeof VideoEncoder !== 'undefined',
    audioEncoder: typeof AudioEncoder !== 'undefined',
    savePicker: typeof showSaveFilePicker === 'function',
    opfs: typeof navigator.storage?.getDirectory === 'function',
    offlineAudioContext: typeof OfflineAudioContext !== 'undefined',
    webgpu: !!navigator.gpu,
    renderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null,
    heap: heap()
  };
}

async function validate(blob, expectedFrames, expectedWidth, expectedDuration) {
  const input = new m.Input({ source: new m.BlobSource(blob), formats: m.ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    check(track, 'missing video');
    const duration = await input.computeDuration();
    let frames = 0;
    let previous = -Infinity;
    for await (const sample of new m.VideoSampleSink(track).samples()) {
      try {
        check(sample.timestamp > previous, 'non-increasing timestamps');
        check(sample.displayWidth === expectedWidth, 'wrong dimensions');
        previous = sample.timestamp;
        frames++;
      } finally {
        sample.close();
      }
    }
    check(frames === expectedFrames, `wrong frame count: ${frames} != ${expectedFrames}`);
    check(Math.abs(duration - expectedDuration) < 0.09, `wrong duration ${duration}`);
    return { frames, duration, width: await track.getDisplayWidth(), bytes: blob.size };
  } finally {
    input.dispose();
  }
}

async function sampledPixels(blob) {
  const input = new m.Input({ source: new m.BlobSource(blob), formats: m.ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    const sink = new m.VideoSampleSink(track);
    const canvas = new OffscreenCanvas(640, 360);
    const context = canvas.getContext('2d');
    const pixels = [];
    for await (const sample of sink.samplesAtTimestamps([0.25, 2.25, 4.25, 6.25])) {
      if (!sample) throw new Error('Missing video sample at a comparison timestamp');
      try {
        sample.draw(context, 0, 0, 640, 360);
        pixels.push(context.getImageData(0, 0, 640, 360).data.slice());
      } finally {
        sample.close();
      }
    }
    return pixels;
  } finally {
    input.dispose();
  }
}

async function decodedAudio(blob) {
  const input = new m.Input({ source: new m.BlobSource(blob), formats: m.ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('Missing audio track');
    const channels = [[], []];
    for await (const { buffer } of new m.AudioBufferSink(track).buffers()) {
      for (let c = 0; c < 2; c++) channels[c].push(buffer.getChannelData(c).slice());
    }
    return channels.map((parts) => {
      const length = parts.reduce((sum, part) => sum + part.length, 0);
      const result = new Float32Array(length);
      let offset = 0;
      for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
      }
      return result;
    });
  } finally {
    input.dispose();
  }
}

export async function encodeVideo({
  codec = 'vp8',
  preference = 'no-preference',
  width = 640,
  height = 360,
  frames = 60,
  fps = 30,
  bitrate = 1_000_000,
  target,
  fastStart = false,
  paceMs = 0
} = {}) {
  const start = performance.now();
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const destination = target ?? new m.BufferTarget();
  const output = new m.Output({
    format: codec === 'avc' ? new m.Mp4OutputFormat({ fastStart }) : new m.WebMOutputFormat(),
    target: destination
  });
  let packets = 0;
  let actualConfig;
  const video = new m.CanvasSource(canvas, {
    codec,
    bitrate,
    hardwareAcceleration: preference,
    onEncodedPacket: () => packets++,
    onEncoderConfig: (config) => {
      actualConfig = config;
    }
  });
  output.addVideoTrack(video, { frameRate: fps });
  try {
    await output.start();
    for (let f = 0; f < frames; f++) {
      paint(ctx, f, width, height);
      await video.add(f / fps, 1 / fps);
      if (paceMs) await new Promise((resolve) => setTimeout(resolve, paceMs));
    }
    video.close();
    const beforeFinalize = performance.now();
    await output.finalize();
    return {
      ms: elapsed(start),
      finalizeMs: elapsed(beforeFinalize),
      packets,
      actualConfig,
      blob: target
        ? null
        : new Blob([destination.buffer], { type: codec === 'avc' ? 'video/mp4' : 'video/webm' })
    };
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  }
}

export async function codecProbes() {
  const video = [];
  for (const codec of ['avc', 'vp8', 'vp9', 'av1']) {
    for (const preference of ['prefer-hardware', 'no-preference', 'prefer-software']) {
      const row = { codec, preference };
      try {
        row.advertised = await m.canEncodeVideo(codec, {
          width: 640,
          height: 360,
          bitrate: 1_000_000,
          hardwareAcceleration: preference
        });
        const { blob, ...measurement } = await encodeVideo({ codec, preference, frames: 12 });
        Object.assign(row, measurement, { validation: await validate(blob, 12, 640, 0.4) });
      } catch (error) {
        row.error = errorText(error);
      }
      video.push(row);
    }
  }
  const audio = [];
  for (const codec of ['aac', 'opus']) {
    const row = { codec };
    const output = new m.Output({
      format: codec === 'aac' ? new m.Mp4OutputFormat() : new m.WebMOutputFormat(),
      target: new m.BufferTarget()
    });
    try {
      row.advertised = await m.canEncodeAudio(codec, {
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 160000
      });
      const source = new m.AudioBufferSource({ codec, bitrate: 160000 });
      output.addAudioTrack(source);
      await output.start();
      await source.add(new AudioBuffer({ numberOfChannels: 2, length: 4800, sampleRate: 48000 }));
      source.close();
      await output.finalize();
      row.bytes = output.target.buffer.byteLength;
    } catch (error) {
      row.error = errorText(error);
      await output.cancel().catch(() => {});
    }
    audio.push(row);
  }
  return { video, audio };
}

export async function destinations() {
  const root = await navigator.storage.getDirectory();
  const folderName = `splice-research-${crypto.randomUUID()}`;
  const dir = await root.getDirectoryHandle(folderName, { create: true });
  const report = { storage: await navigator.storage.estimate(), formats: [], cancellation: [] };
  try {
    for (const [codec, fastStart] of [
      ['vp8', false],
      ['avc', false],
      ['avc', 'fragmented']
    ]) {
      const row = { codec, fastStart };
      try {
        const handle = await dir.getFileHandle(`${codec}-${fastStart}`, { create: true });
        const writable = await handle.createWritable();
        let writes = 0;
        let maxChunkBytes = 0;
        const target = new m.StreamTarget(
          new WritableStream({
            async write(chunk) {
              writes++;
              maxChunkBytes = Math.max(maxChunkBytes, chunk.data.byteLength);
              await writable.write(chunk);
            },
            close: () => writable.close(),
            abort: (reason) => writable.abort(reason)
          }),
          { chunked: true, chunkSize: 65536 }
        );
        const { blob: _blob, ...measurement } = await encodeVideo({ codec, fastStart, target });
        const file = await handle.getFile();
        // Exercise delivery from a disk-backed File without reading the whole file into an ArrayBuffer.
        const url = URL.createObjectURL(file);
        const delivered = await fetch(url).then((r) => r.blob());
        URL.revokeObjectURL(url);
        Object.assign(row, measurement, {
          writes,
          maxChunkBytes,
          validation: await validate(delivered, 60, 640, 2)
        });
      } catch (error) {
        row.error = errorText(error);
      }
      report.formats.push(row);
    }
    for (const managed of [false, true]) {
      const handle = await dir.getFileHandle(`cancel-${managed}`, { create: true });
      let writable = await handle.createWritable();
      await writable.write('ORIGINAL');
      await writable.close();
      writable = await handle.createWritable();
      let writes = 0;
      const target = new m.StreamTarget(
        managed
          ? new WritableStream({
              write: (chunk) => {
                writes++;
                return writable.write(chunk);
              },
              // The experiment owns the disk commit; target.close must not commit it.
              close: () => {}
            })
          : writable
      );
      const output = new m.Output({ format: new m.WebMOutputFormat(), target });
      const canvas = new OffscreenCanvas(64, 64);
      paint(canvas.getContext('2d'), 0, 64, 64);
      const source = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 100000 });
      output.addVideoTrack(source);
      await output.start();
      for (let f = 0; f < 5; f++) await source.add(f / 30, 1 / 30);
      await output.cancel();
      if (managed) await writable.abort();
      const file = await handle.getFile();
      const preservedOriginal = (await file.text()) === 'ORIGINAL';
      if (managed) check(preservedOriginal, 'managed cancellation overwrote original');
      report.cancellation.push({
        managed,
        writes: managed ? writes : null,
        preservedOriginal,
        bytes: file.size
      });
    }
    // Deterministic storage failure; no attempt to exhaust the actual disk/quota.
    let writes = 0;
    try {
      await encodeVideo({
        target: new m.StreamTarget(
          new WritableStream({
            write() {
              writes++;
              throw new DOMException('Injected quota failure', 'QuotaExceededError');
            }
          })
        )
      });
      report.injectedFailure = { surfaced: false, writes };
    } catch (error) {
      report.injectedFailure = { surfaced: true, writes, error: errorText(error) };
    }
    check(report.injectedFailure.surfaced, 'write error was swallowed');
    return report;
  } catch (error) {
    report.error = errorText(error);
    return report;
  } finally {
    try {
      await root.removeEntry(folderName, { recursive: true });
    } catch (error) {
      report.cleanupError = errorText(error);
    }
  }
}

let fixturePromise;
async function fixture() {
  return (fixturePromise ??= (async () => {
    const output = new m.Output({ format: new m.WebMOutputFormat(), target: new m.BufferTarget() });
    const canvas = new OffscreenCanvas(640, 360);
    const ctx = canvas.getContext('2d');
    const video = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 1_000_000 });
    const audio = new m.AudioBufferSource({ codec: 'opus', bitrate: 160000 });
    output.addVideoTrack(video);
    output.addAudioTrack(audio);
    await output.start();
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: 96000, sampleRate: 48000 });
    for (let c = 0; c < 2; c++) {
      const data = buffer.getChannelData(c);
      for (let n = 0; n < data.length; n++)
        data[n] = 0.2 * Math.sin((2 * Math.PI * 440 * n) / 48000);
    }
    for (let f = 0; f < 60; f++) {
      paint(ctx, f, 640, 360);
      await video.add(f / 30, 1 / 30);
    }
    video.close();
    await audio.add(buffer);
    audio.close();
    await output.finalize();
    return {
      file: new File([output.target.buffer], 'fixture.webm', { type: 'video/webm' }),
      buffer
    };
  })());
}

async function payloads(file) {
  const input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    const hashes = [];
    for await (const packet of new m.EncodedPacketSink(track).packets()) {
      hashes.push(
        Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', packet.data))).join(',')
      );
    }
    return hashes;
  } finally {
    input.dispose();
  }
}

async function audioRms(file) {
  const input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    check(track, 'missing audio');
    let sum = 0,
      count = 0;
    for await (const { buffer } of new m.AudioBufferSink(track).buffers()) {
      const values = buffer.getChannelData(0);
      for (const value of values) {
        sum += value * value;
        count++;
      }
    }
    return Math.sqrt(sum / count);
  } finally {
    input.dispose();
  }
}

export async function routing() {
  const { file, buffer } = await fixture();
  const { exportTimeline } = await import('/src/engine/Exporter.ts');
  const { analyzeFastConcat, fastConcatExport } = await import('/src/engine/FastConcat.ts');
  const clip = {
    clipId: 'c',
    trackId: 'v',
    assetId: 'a',
    kind: 'video',
    trackKind: 'video',
    trackIndex: 0,
    trackStart: 0,
    in: 0,
    out: 2,
    speed: 1,
    gain: 1,
    muted: false
  };
  const options = {
    clips: [clip],
    files: new Map([['a', file]]),
    totalDuration: 2,
    resolution: 'source',
    format: 'webm',
    onProgress: () => {},
    shouldCancel: () => false
  };
  const eligibility = {
    original: await analyzeFastConcat(options),
    gainChanged: await analyzeFastConcat({ ...options, clips: [{ ...clip, gain: 0.5 }] })
  };
  const referenceHashes = await payloads(file);
  const referenceRms = await audioRms(file);
  const runs = [];
  for (let trial = 0; trial < 3; trial++) {
    for (const route of trial % 2 ? ['full', 'hybrid', 'remux'] : ['remux', 'hybrid', 'full']) {
      let blob;
      const start = performance.now();
      if (route === 'remux') blob = await fastConcatExport(options);
      if (route === 'full')
        blob = await exportTimeline({
          ...options,
          clips: [{ ...clip, gain: 0.5 }],
          width: 640,
          height: 360,
          frameRate: 30,
          quality: 'medium',
          audioBuffers: new Map([['a', buffer]])
        });
      if (route === 'hybrid') {
        const input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS });
        const output = new m.Output({
          format: new m.WebMOutputFormat(),
          target: new m.BufferTarget()
        });
        try {
          const track = await input.getPrimaryVideoTrack();
          const video = new m.EncodedVideoPacketSource(await track.getCodec());
          const audio = new m.AudioBufferSource({ codec: 'opus', bitrate: 160000 });
          output.addVideoTrack(video);
          output.addAudioTrack(audio);
          await output.start();
          const mixed = new AudioBuffer({
            numberOfChannels: 2,
            length: buffer.length,
            sampleRate: 48000
          });
          for (let c = 0; c < 2; c++)
            mixed.getChannelData(c).set(buffer.getChannelData(c).map((x) => x * 0.5));
          await Promise.all([
            (async () => {
              let first = true;
              for await (const packet of new m.EncodedPacketSink(track).packets()) {
                await video.add(
                  packet,
                  first ? { decoderConfig: await track.getDecoderConfig() } : undefined
                );
                first = false;
              }
              video.close();
            })(),
            (async () => {
              await audio.add(mixed);
              audio.close();
            })()
          ]);
          await output.finalize();
          blob = new Blob([output.target.buffer], { type: 'video/webm' });
        } catch (error) {
          await output.cancel().catch(() => {});
          throw error;
        } finally {
          input.dispose();
        }
      }
      const ms = elapsed(start);
      const videoPreserved =
        JSON.stringify(await payloads(blob)) === JSON.stringify(referenceHashes);
      const gainRatio = (await audioRms(blob)) / referenceRms;
      check(route === 'full' || videoPreserved, 'copy route changed video payload');
      check(Math.abs(gainRatio - (route === 'remux' ? 1 : 0.5)) < 0.04, 'wrong audio gain');
      runs.push({
        route,
        trial,
        ms,
        videoPreserved,
        gainRatio,
        validation: await validate(blob, 60, 640, 2)
      });
    }
  }
  return {
    eligibility: Object.fromEntries(
      Object.entries(eligibility).map(([key, x]) => [
        key,
        { eligible: x.eligible, reason: x.reason }
      ])
    ),
    runs
  };
}

export async function decodeEncode({ direct = false, layers = 1, parallel = false } = {}) {
  const { file } = await fixture();
  const inputs = [],
    generators = [];
  const times = Array.from({ length: 60 }, (_, f) => f / 30);
  const output = new m.Output({ format: new m.WebMOutputFormat(), target: new m.BufferTarget() });
  const canvas = new OffscreenCanvas(640, 360),
    ctx = canvas.getContext('2d');
  const source = direct
    ? new m.VideoSampleSource({ codec: 'vp8', bitrate: 1_000_000 })
    : new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 1_000_000 });
  output.addVideoTrack(source);
  const start = performance.now();
  let decodeMs = 0,
    encodeMs = 0;
  try {
    for (let layer = 0; layer < layers; layer++) {
      const input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS });
      inputs.push(input);
      generators.push(
        new m.VideoSampleSink(await input.getPrimaryVideoTrack()).samplesAtTimestamps(times)
      );
    }
    await output.start();
    for (let frame = 0; frame < 60; frame++) {
      let samples = [];
      const beforeDecode = performance.now();
      // All settled ensures successfully decoded samples can be closed even on a peer failure.
      if (parallel) {
        const settled = await Promise.allSettled(generators.map((g) => g.next()));
        samples = settled.filter((x) => x.status === 'fulfilled').map((x) => x.value.value);
        const rejected = settled.find((x) => x.status === 'rejected');
        if (rejected) {
          for (const sample of samples) sample?.close();
          throw rejected.reason;
        }
      } else {
        try {
          for (const gen of generators) samples.push((await gen.next()).value);
        } catch (error) {
          for (const sample of samples) sample?.close();
          throw error;
        }
      }
      decodeMs += performance.now() - beforeDecode;
      try {
        const beforeEncode = performance.now();
        if (direct) {
          // Sparse decode selects source timestamps; output CFR must use timeline timestamps.
          samples[0].setTimestamp(frame / 30);
          samples[0].setDuration(1 / 30);
          await source.add(samples[0]);
        } else {
          for (let n = 0; n < samples.length; n++) {
            // Both layers remain visible: top layer is inset, not a redundant opaque full cover.
            const inset = n * 40;
            samples[n].draw(ctx, inset, inset, 640 - inset * 2, 360 - inset * 2);
          }
          await source.add(frame / 30, 1 / 30);
        }
        encodeMs += performance.now() - beforeEncode;
      } finally {
        for (const sample of samples) sample?.close();
      }
    }
    source.close();
    await output.finalize();
    const ms = elapsed(start);
    const blob = new Blob([output.target.buffer], { type: 'video/webm' });
    return {
      direct,
      layers,
      parallel,
      ms,
      decodeMs,
      encodeMs,
      validation: await validate(blob, 60, 640, 2)
    };
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    for (const gen of generators) await gen.return();
    for (const input of inputs) input.dispose();
  }
}

export async function throughput() {
  const runs = [];
  // Warm each decoder/encoder path, then alternate ordering across measured trials.
  const variants = [
    { direct: false },
    { direct: true },
    { layers: 2 },
    { layers: 2, parallel: true },
    { layers: 4 },
    { layers: 4, parallel: true }
  ];
  for (const variant of variants) await decodeEncode(variant);
  for (let trial = 0; trial < 5; trial++) {
    for (const variant of trial % 2 ? [...variants].reverse() : variants) {
      runs.push({ trial, ...(await decodeEncode(variant)) });
    }
  }
  return { runs, heapAfter: heap() };
}

export async function pipelineStrategyBenchmark() {
  const { file, buffer } = await fixture();
  const videoClips = Array.from({ length: 4 }, (_, index) => ({
    clipId: `video-${index}`,
    assetId: 'video',
    kind: 'video',
    trackKind: 'video',
    trackId: 'video-track',
    trackIndex: 0,
    trackStart: index * 2,
    in: 0,
    out: 2,
    speed: 1,
    gain: 1,
    muted: false
  }));
  const audioClips = Array.from({ length: 4 }, (_, index) => ({
    clipId: `audio-${index}`,
    assetId: 'audio',
    kind: 'audio',
    trackKind: 'audio',
    trackId: 'audio-track',
    trackIndex: 1,
    trackStart: index * 2,
    in: 0,
    out: 2,
    speed: 1,
    gain: 0.5,
    muted: false
  }));
  const settings = {
    fps: 30,
    quality: 'low',
    format: 'webm',
    resolution: 'source',
    fastConcat: false
  };
  const { prepareExport } = await import('/src/engine/exportPlan.ts');
  const { executeExport } = await import('/src/engine/exportPipeline.ts');
  const { TransactionalDestination } = await import('/src/engine/exportDestinations.ts');
  const plan = await prepareExport({
    clips: [...videoClips, ...audioClips],
    files: new Map([['video', file]]),
    decodedAudioIds: ['audio'],
    settings,
    width: 640,
    height: 360,
    totalDuration: 8,
    filename: 'pipeline-strategy'
  });
  check(
    plan.video === 'direct',
    `Expected sequential clips to use direct frames, got ${plan.video}`
  );
  check(plan.audio === 'encode', `Expected audio encode, got ${plan.audio}`);
  const vp8 = plan.candidates.filter((candidate) => candidate.codec === 'vp8');
  const candidates = vp8.length ? vp8 : [plan.candidates[0]];
  const modes = [
    { video: 'composite', audioWindowSeconds: 1 },
    { video: 'composite', audioWindowSeconds: 4 },
    { video: 'direct', audioWindowSeconds: 1 },
    { video: 'direct', audioWindowSeconds: 4 }
  ];
  const run = async (mode, trial, warmup = false) => {
    const logs = [];
    const started = performance.now();
    const result = await executeExport(
      { ...plan, video: mode.video, candidates },
      new TransactionalDestination(),
      {
        signal: new AbortController().signal,
        audioBuffers: new Map([
          ['audio', buffer],
          ['video', buffer]
        ]),
        worker: false,
        audioWindowSeconds: mode.audioWindowSeconds,
        onProgress() {},
        onLog: (message) => logs.push(message)
      }
    );
    return {
      trial,
      warmup,
      video: mode.video,
      audioWindowSeconds: mode.audioWindowSeconds,
      totalMs: performance.now() - started,
      stages: Object.fromEntries(
        logs
          .map((message) => message.match(/^(.*): (\d+) ms$/))
          .filter(Boolean)
          .map((match) => [match[1], Number(match[2])])
      ),
      bytes: result.sizeBytes,
      blob: result.blob
    };
  };
  const warmups = [];
  for (const mode of modes) warmups.push(await run(mode, -1, true));
  const runs = [];
  for (let trial = 0; trial < 3; trial++) {
    const ordered = trial % 2 ? [...modes].reverse() : modes;
    for (const mode of ordered) runs.push(await run(mode, trial));
  }

  const representatives = new Map();
  for (const mode of modes) {
    const matching = runs.filter(
      (row) => row.video === mode.video && row.audioWindowSeconds === mode.audioWindowSeconds
    );
    const representative = matching[1];
    representative.validation = await validate(representative.blob, 240, 640, 8);
    representatives.set(`${mode.video}-${mode.audioWindowSeconds}`, representative.blob);
    delete representative.blob;
  }
  const compositePixels = await sampledPixels(representatives.get('composite-1'));
  const directPixels = await sampledPixels(representatives.get('direct-1'));
  let pixelDifference = 0,
    pixelCount = 0;
  for (let frame = 0; frame < compositePixels.length; frame++)
    for (let index = 0; index < compositePixels[frame].length; index += 4)
      for (let channel = 0; channel < 3; channel++) {
        pixelDifference += Math.abs(
          compositePixels[frame][index + channel] - directPixels[frame][index + channel]
        );
        pixelCount++;
      }
  const compositeAudio = await decodedAudio(representatives.get('composite-1'));
  const largerWindowAudio = await decodedAudio(representatives.get('composite-4'));
  let audioDifference = 0,
    audioSamples = 0;
  for (let channel = 0; channel < 2; channel++) {
    const length = Math.min(compositeAudio[channel].length, largerWindowAudio[channel].length);
    for (let index = 0; index < length; index++) {
      audioDifference += (compositeAudio[channel][index] - largerWindowAudio[channel][index]) ** 2;
      audioSamples++;
    }
  }
  const validation = {
    videoRouteMeanAbsolutePixelDifference: pixelDifference / Math.max(1, pixelCount),
    audioWindowRmsDifference: Math.sqrt(audioDifference / Math.max(1, audioSamples)),
    audioComparedSamples: audioSamples
  };
  check(
    validation.videoRouteMeanAbsolutePixelDifference <= 4,
    `Direct video differed from composited output by ${validation.videoRouteMeanAbsolutePixelDifference} mean 8-bit levels`
  );
  check(
    validation.audioWindowRmsDifference <= 1e-4,
    `Audio window outputs differed by RMS ${validation.audioWindowRmsDifference}`
  );
  return {
    environment: environment(),
    currentPlan: { video: plan.video, audio: plan.audio, codec: candidates[0]?.codec },
    warmupMs: warmups.map(({ video, audioWindowSeconds, totalMs }) => ({
      video,
      audioWindowSeconds,
      totalMs
    })),
    runs: runs.map(({ blob: _blob, ...row }) => row),
    validation,
    note: 'Synthetic repeated two-second source, four sequential video/audio segments, 640x360 WebM/VP8. Timing excludes planner setup and output inspection.'
  };
}

export async function mp4PipelineBenchmark() {
  const { file, buffer } = await fixture();
  const { prepareExport } = await import('/src/engine/exportPlan.ts');
  const { executeExport } = await import('/src/engine/exportPipeline.ts');
  const { TransactionalDestination } = await import('/src/engine/exportDestinations.ts');
  const clip = {
    clipId: 'mp4-video',
    assetId: 'mp4-source',
    kind: 'video',
    trackKind: 'video',
    trackId: 'video-track',
    trackIndex: 0,
    trackStart: 0,
    in: 0,
    out: 2,
    speed: 1,
    gain: 1,
    muted: false
  };
  const plan = await prepareExport({
    clips: [clip],
    files: new Map([['mp4-source', file]]),
    decodedAudioIds: ['mp4-source'],
    settings: {
      fps: 30,
      quality: 'low',
      format: 'mp4',
      resolution: 'source',
      fastConcat: false
    },
    width: 640,
    height: 360,
    totalDuration: 2,
    filename: 'splice-mp4-baseline'
  });
  const environmentInfo = environment();
  const root = await navigator.storage.getDirectory();
  const folderName = `splice-mp4-benchmark-${crypto.randomUUID()}`;
  const dir = await root.getDirectoryHandle(folderName, { create: true });
  const modes = ['memory-download', 'opfs-committed-file'];
  const run = async (mode, trial, warmup = false) => {
    let writes = 0;
    let writtenBytes = 0;
    let writeWaitMs = 0;
    let handle;
    let destination;
    if (mode === 'opfs-committed-file') {
      handle = await dir.getFileHandle(`${mode}-${trial}-${crypto.randomUUID()}.mp4`, {
        create: true
      });
      const fileHandle = {
        name: handle.name,
        async createWritable() {
          const writable = await handle.createWritable();
          return {
            async write(chunk) {
              writes++;
              const data = chunk?.data ?? chunk;
              if (data?.byteLength) writtenBytes += data.byteLength;
              const start = performance.now();
              await writable.write(chunk);
              writeWaitMs += performance.now() - start;
            },
            close: () => writable.close(),
            abort: (reason) => writable.abort(reason)
          };
        }
      };
      destination = new TransactionalDestination(fileHandle);
    } else {
      destination = new TransactionalDestination();
    }
    const logs = [];
    const started = performance.now();
    const result = await executeExport(plan, destination, {
      signal: new AbortController().signal,
      audioBuffers: new Map([['mp4-source', buffer]]),
      worker: false,
      onProgress() {},
      onLog: (message) => logs.push(message)
    });
    const totalMsThroughCommit = performance.now() - started;
    let validation;
    let output;
    if (result.kind === 'download') {
      output = result.blob;
    } else {
      output = await handle.getFile();
    }
    validation = await validate(output, 60, 640, 2);
    validation.audioRms = await audioRms(output);
    check(validation.audioRms > 0, 'MP4 output audio is silent');
    return {
      mode,
      trial,
      warmup,
      kind: result.kind,
      totalMsThroughCommit,
      bytes: result.sizeBytes,
      writes: mode === 'opfs-committed-file' ? writes : null,
      writtenBytes: mode === 'opfs-committed-file' ? writtenBytes : null,
      writeWaitMs: mode === 'opfs-committed-file' ? writeWaitMs : null,
      logs,
      validation
    };
  };
  const warmups = [];
  const runs = [];
  try {
    for (const mode of modes) warmups.push(await run(mode, -1, true));
    for (let trial = 0; trial < 5; trial++) {
      const ordered = trial % 2 ? [...modes].reverse() : modes;
      for (const mode of ordered) runs.push(await run(mode, trial));
    }
    return {
      environment: environmentInfo,
      fixture: {
        source: 'synthetic 2 second 640x360 WebM/VP8 clip with Opus audio',
        output: 'MP4/AVC with AAC audio',
        fps: 30,
        frames: 60
      },
      plan: {
        video: plan.video,
        audio: plan.audio,
        candidate: plan.candidates[0],
        reasons: plan.reasons
      },
      warmups,
      runs,
      note: 'Timing ends when the export destination commits. OPFS validates a committed browser-storage file; this does not verify a user-visible browser download.'
    };
  } finally {
    await root.removeEntry(folderName, { recursive: true }).catch(() => {});
  }
}

async function heartbeatDuring(fn) {
  const started = performance.now();
  let previous = performance.now();
  const intervals = [];
  const id = setInterval(() => {
    const now = performance.now();
    intervals.push(now - previous);
    previous = now;
  }, 10);
  try {
    const result = await fn();
    intervals.push(performance.now() - previous);
    return {
      ...result,
      endToEndMs: elapsed(started),
      heartbeat: {
        count: intervals.length,
        medianMs: median(intervals),
        maxMs: Math.max(...intervals)
      }
    };
  } finally {
    clearInterval(id);
  }
}

export async function softwareAndCancellation() {
  const { file, buffer } = await fixture();
  const { exportTimeline, ExportCanceled } = await import('/src/engine/Exporter.ts');
  const opts = {
    width: 320,
    height: 180,
    frameRate: 30,
    quality: 'low',
    format: 'mp4',
    totalDuration: 2,
    files: new Map([['a', file]]),
    audioBuffers: new Map([['a', buffer]]),
    clips: [
      {
        clipId: 'c',
        trackId: 'v',
        assetId: 'a',
        kind: 'video',
        trackKind: 'video',
        trackIndex: 0,
        trackStart: 0,
        in: 0,
        out: 2,
        speed: 1,
        gain: 0.5,
        muted: false
      }
    ],
    forceSoftwareH264: true,
    onProgress: () => {},
    shouldCancel: () => false
  };
  const start = performance.now();
  const blob = await exportTimeline(opts);
  check(blob.type === 'video/mp4', 'software fallback did not produce MP4');
  const result = { ms: elapsed(start), validation: await validate(blob, 60, 320, 2) };
  let canceled = false;
  try {
    await exportTimeline({
      ...opts,
      format: 'webm',
      shouldCancel: () => canceled,
      onProgress: (pct) => {
        if (pct >= 20) canceled = true;
      }
    });
    fail('cancellation did not reject');
  } catch (error) {
    check(error instanceof ExportCanceled, `unexpected cancellation error ${error}`);
    result.canceled = true;
  }
  return result;
}

export async function workerComparison() {
  const runs = [];
  for (let trial = 0; trial < 3; trial++) {
    for (const execution of trial % 2 ? ['worker', 'main'] : ['main', 'worker']) {
      const measured = await heartbeatDuring(async () => {
        if (execution === 'main') {
          const { blob, ...result } = await encodeVideo({
            width: 1280,
            height: 720,
            frames: 90,
            bitrate: 3_000_000
          });
          return { ...result, validation: await validate(blob, 90, 1280, 3) };
        }
        const moduleUrl = new URL('/scripts/research-export-browser.mjs', location.origin).href;
        const workerCode = `import { encodeVideo } from ${JSON.stringify(moduleUrl)};
          try { const { blob, ...result } = await encodeVideo({ width:1280, height:720, frames:90, bitrate:3000000 });
            postMessage({ result, blob, offlineAudioContext: typeof OfflineAudioContext !== 'undefined' });
          } catch(error) { postMessage({error: String(error)}); }`;
        const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
        const worker = new Worker(url, { type: 'module' });
        try {
          const received = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('worker timed out')), 60000);
            worker.onmessage = ({ data }) => {
              clearTimeout(timeout);
              if (data.error) reject(new Error(data.error));
              else resolve(data);
            };
            worker.onerror = (event) => {
              clearTimeout(timeout);
              reject(new Error(event.message));
            };
          });
          return {
            ...received.result,
            offlineAudioContext: received.offlineAudioContext,
            validation: await validate(received.blob, 90, 1280, 3)
          };
        } finally {
          worker.terminate();
          URL.revokeObjectURL(url);
        }
      });
      runs.push({ trial, execution, ...measured });
    }
  }
  return { runs };
}

export async function backpressure() {
  const runs = [];
  for (const delayMs of [0, 2]) {
    let writes = 0,
      bytes = 0,
      active = 0,
      maxActive = 0;
    const start = performance.now();
    const target = new m.StreamTarget(
      new WritableStream({
        async write(chunk) {
          writes++;
          bytes += chunk.data.byteLength;
          active++;
          maxActive = Math.max(maxActive, active);
          if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
          active--;
        }
      })
    );
    const { blob: _blob, ...measurement } = await encodeVideo({ target });
    runs.push({ delayMs, writes, bytes, maxActive, totalMs: elapsed(start), ...measurement });
  }
  return {
    runs,
    note: 'Discarding positional sink tests writer pressure; no output playback assertion here.'
  };
}

export async function lifecycleProbe() {
  const events = [];
  const record = (event) =>
    events.push({ type: event.type, at: performance.now(), visibility: document.visibilityState });
  document.addEventListener('freeze', record);
  document.addEventListener('resume', record);
  document.addEventListener('visibilitychange', record);
  const start = performance.now();
  try {
    const { blob, ...measurement } = await encodeVideo({ frames: 90, paceMs: 10 });
    return {
      ...measurement,
      wallMs: elapsed(start),
      events,
      validation: await validate(blob, 90, 640, 3)
    };
  } finally {
    document.removeEventListener('freeze', record);
    document.removeEventListener('resume', record);
    document.removeEventListener('visibilitychange', record);
  }
}
