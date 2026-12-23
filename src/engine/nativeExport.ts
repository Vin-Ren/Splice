import {
  Input,
  BlobSource,
  ALL_FORMATS,
  Output,
  Mp4OutputFormat,
  WebMOutputFormat,
  CanvasSource,
  VideoSampleSource,
  VideoSampleSink,
  AudioBufferSource,
  AudioSampleSource,
  EncodedVideoPacketSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  type EncodedPacket,
  type Target,
  type VideoSample,
  type AudioSample
} from 'mediabunny';
import type { ExportClip } from './Exporter.js';
import type { ExportPlan, CopySegment } from './exportPlan.js';
import type { EncoderCandidate } from './exportCapabilities.js';
import { checkExport, ExportError } from './exportErrors.js';
import { drawTransformedMedia } from '../utils/mediaTransform.js';
import { loadTimelineImage, type ImageFrame, type TimelineImage } from './timelineImage.js';
import { avcCNeedsFix, rebuildAvcC } from './avcFix.js';
export interface NativeExecution {
  signal: AbortSignal;
  onWorkerTiming?: (stage: string, ms: number) => void;
  onTiming?: (stage: string, ms: number) => void;
  audioWindowSeconds?: 1 | 2 | 4;
  onProgress: (pct: number, eta: number | null, stage?: string) => void;
  accountPayload: (bytes: number) => void;
  audio: AsyncGenerator<AudioBuffer | AudioSample>;
}
export async function* copyPackets(
  plan: ExportPlan,
  segments: readonly CopySegment[],
  video: boolean,
  signal: AbortSignal
) {
  const files = new Map(plan.files);
  for (const segment of segments) {
    const input = new Input({
      source: new BlobSource(files.get(segment.assetId)!),
      formats: ALL_FORMATS
    });
    try {
      const track = video ? await input.getPrimaryVideoTrack() : await input.getPrimaryAudioTrack();
      if (!track) throw new ExportError('invalid-plan', 'Source track disappeared');
      const sink = new EncodedPacketSink(track);
      const config = await track.getDecoderConfig();
      let first = true;
      for await (const packet of sink.packets()) {
        checkExport(signal);
        if (packet.timestamp < segment.in - 1e-6) continue;
        if (packet.timestamp >= segment.out - 1e-6) break;
        yield {
          packet: packet.clone({ timestamp: packet.timestamp + segment.trackStart - segment.in }),
          config: first ? config : null
        };
        first = false;
      }
    } finally {
      input.dispose();
    }
  }
}
function repairMetadata(meta?: EncodedVideoChunkMetadata) {
  const description = meta?.decoderConfig?.description;
  if (!description) return;
  const bytes = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description);
  if (avcCNeedsFix(bytes)) meta!.decoderConfig!.description = rebuildAvcC(bytes);
}
/** Native rendering and muxing run unchanged in either global. Audio orchestration stays
 * on the main thread and supplies one bounded window per request. */
export async function executeNative(
  plan: ExportPlan,
  candidate: EncoderCandidate | undefined,
  target: Target,
  disk: boolean,
  execution: NativeExecution
) {
  const { signal, onProgress, accountPayload } = execution;
  const timing = {
    setup: 0,
    packetRead: 0,
    imageDecode: 0,
    audioMix: 0,
    audioAdmission: 0,
    sourceDecode: 0,
    composition: 0,
    videoAdmission: 0,
    finalize: 0
  };
  const windowSeconds = execution.audioWindowSeconds ?? 1;
  const { width, height, totalDuration, clips } = plan.snapshot;
  const output = new Output({
    target,
    format:
      plan.container === 'mp4'
        ? new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' })
        : new WebMOutputFormat()
  });
  const inputs: Input[] = [],
    images = new Map<string, TimelineImage>();
  const sinks = new Map<string, VideoSampleSink>();
  const imageLoads = new Map<string, Promise<TimelineImage>>();
  const iterators = new Map<string, AsyncGenerator<VideoSample | null>>();
  const vPackets = copyPackets(plan, plan.videoSegments, true, signal),
    aPackets = copyPackets(plan, plan.audioSegments, false, signal);
  const canvas = plan.video === 'composite' ? new OffscreenCanvas(width, height) : null;
  const context = canvas?.getContext('2d');
  let payloadFailure: unknown;
  const failOutput = (error: unknown) => {
    payloadFailure ??= error;
    void Promise.resolve()
      .then(() => output.cancel())
      .catch(() => {});
  };
  const accountEncoded = (packet: EncodedPacket) => {
    if (payloadFailure) return;
    try {
      accountPayload(
        packet.byteLength +
          (packet.sideData.alphaByteLength ?? packet.sideData.alpha?.byteLength ?? 0)
      );
    } catch (error) {
      failOutput(error);
      // WebCodecs output callbacks must not throw globally. Cancel admission and
      // propagate the original typed limit failure through the awaited producer.
    }
  };
  const config = {
    codec: candidate?.codec ?? plan.videoCodec,
    bitrate: plan.videoBitrate,
    hardwareAcceleration: candidate?.hardware
      ? ('prefer-hardware' as const)
      : ('no-preference' as const),
    onEncodedPacket: (packet: EncodedPacket, meta?: EncodedVideoChunkMetadata) => {
      accountEncoded(packet);
      if ((candidate?.codec ?? plan.videoCodec) === 'avc') {
        try {
          repairMetadata(meta);
        } catch (cause) {
          failOutput(new ExportError('codec', 'Invalid AVC decoder configuration', { cause }));
        }
      }
    }
  };
  const video =
    plan.video === 'copy'
      ? new EncodedVideoPacketSource(plan.videoCodec)
      : canvas
        ? new CanvasSource(canvas, config)
        : new VideoSampleSource(config);
  // AudioSampleSource works in workers (AudioBuffer is main-thread only).
  const inWorker = typeof OfflineAudioContext === 'undefined';
  const audio =
    plan.audio === 'omit'
      ? null
      : plan.audio === 'copy'
        ? new EncodedAudioPacketSource(plan.audioCodec!)
        : inWorker
          ? new AudioSampleSource({
              codec: plan.audioCodec!,
              bitrate: plan.audioBitrate,
              onEncodedPacket: accountEncoded
            })
          : new AudioBufferSource({
              codec: plan.audioCodec!,
              bitrate: plan.audioBitrate,
              onEncodedPacket: accountEncoded
            });
  output.addVideoTrack(
    video,
    plan.video === 'copy'
      ? plan.sourceFrameRate
        ? { frameRate: plan.sourceFrameRate }
        : {}
      : { frameRate: plan.snapshot.settings.fps }
  );
  if (audio) output.addAudioTrack(audio);
  const admit = async (operation: () => Promise<unknown>) => {
    try {
      if (payloadFailure) throw payloadFailure;
      await operation();
      if (payloadFailure) throw payloadFailure;
    } catch (error) {
      if (payloadFailure) throw payloadFailure;
      if (error instanceof ExportError) throw error;
      throw new ExportError('codec', `Encoder or muxer failed: ${String(error)}`, { cause: error });
    }
  };
  let success = false;
  try {
    const setupStarted = performance.now();
    checkExport(signal);
    if (plan.video !== 'copy') {
      const files = new Map(plan.files);
      for (const clip of clips.filter((c) => c.trackKind === 'video')) {
        if (sinks.has(clip.assetId) || images.has(clip.assetId)) continue;
        checkExport(signal);
        if (clip.kind !== 'image') {
          const input = new Input({
            source: new BlobSource(files.get(clip.assetId)!),
            formats: ALL_FORMATS
          });
          inputs.push(input);
          const track = await input.getPrimaryVideoTrack();
          if (!track || !(await track.canDecode()))
            throw new ExportError('unavailable-codec', 'Source video cannot be decoded');
          sinks.set(clip.assetId, new VideoSampleSink(track));
        }
      }
    }
    await output.start();
    timing.setup += performance.now() - setupStarted;
    async function nextPacket<T>(iterator: AsyncGenerator<T>) {
      const started = performance.now();
      try {
        return await iterator.next();
      } finally {
        timing.packetRead += performance.now() - started;
      }
    }
    const ordered = clips
      .filter((c) => c.trackKind === 'video')
      .slice()
      .sort((a, b) => b.trackIndex - a.trackIndex);
    let vNext = plan.video === 'copy' ? await nextPacket(vPackets) : null;
    let aNext = plan.audio === 'copy' ? await nextPacket(aPackets) : null;
    let f = 0;
    const t0 = performance.now();
    for (let windowStart = 0; windowStart < totalDuration; windowStart += windowSeconds) {
      checkExport(signal);
      const end = Math.min(totalDuration, windowStart + windowSeconds);
      if (audio instanceof EncodedAudioPacketSource) {
        while (aNext && !aNext.done && aNext.value.packet.timestamp < end) {
          checkExport(signal);
          const { packet, config } = aNext.value;
          accountPayload(
            packet.byteLength +
              (packet.sideData.alphaByteLength ?? packet.sideData.alpha?.byteLength ?? 0)
          );
          const started = performance.now();
          try {
            await admit(() =>
              audio.add(
                packet,
                config ? { decoderConfig: config as AudioDecoderConfig } : undefined
              )
            );
          } finally {
            timing.audioAdmission += performance.now() - started;
          }
          aNext = await nextPacket(aPackets);
        }
      } else if (audio) {
        const mixStarted = performance.now();
        let next: IteratorResult<AudioBuffer | AudioSample>;
        try {
          next = await execution.audio.next();
        } finally {
          timing.audioMix += performance.now() - mixStarted;
        }
        if (!next.done) {
          const sample = next.value;
          try {
            checkExport(signal);
            const started = performance.now();
            try {
              if (audio instanceof AudioBufferSource)
                await admit(() => audio.add(sample as AudioBuffer));
              else await admit(() => audio.add(sample as AudioSample));
            } finally {
              timing.audioAdmission += performance.now() - started;
            }
          } finally {
            if ('close' in sample) sample.close();
          }
        }
      }
      if (video instanceof EncodedVideoPacketSource) {
        while (vNext && !vNext.done && vNext.value.packet.timestamp < end) {
          checkExport(signal);
          const { packet, config } = vNext.value;
          accountPayload(
            packet.byteLength +
              (packet.sideData.alphaByteLength ?? packet.sideData.alpha?.byteLength ?? 0)
          );
          const started = performance.now();
          try {
            await admit(() =>
              video.add(
                packet,
                config ? { decoderConfig: config as VideoDecoderConfig } : undefined
              )
            );
          } finally {
            timing.videoAdmission += performance.now() - started;
          }
          vNext = await nextPacket(vPackets);
        }
      } else {
        while (f < plan.totalFrames && f * plan.frameDuration < end - 1e-9) {
          checkExport(signal);
          const timestamp = f * plan.frameDuration;
          if (context) {
            const started = performance.now();
            context.fillStyle = '#000';
            context.fillRect(0, 0, width, height);
            timing.composition += performance.now() - started;
          }
          const samples: VideoSample[] = [];
          const imageFrames: ImageFrame[] = [];
          try {
            const decode = async (
              clip: ExportClip
            ): Promise<{ image?: ImageFrame; sample?: VideoSample } | null> => {
              const start = Math.max(0, Math.ceil(clip.trackStart / plan.frameDuration - 1e-9));
              const stop = Math.min(
                plan.totalFrames,
                Math.ceil(
                  (clip.trackStart + (clip.out - clip.in) / clip.speed) / plan.frameDuration - 1e-9
                )
              );
              if (f < start || f >= stop) return null;
              if (clip.kind === 'image') {
                const started = performance.now();
                try {
                  let image = images.get(clip.assetId);
                  if (!image) {
                    let loading = imageLoads.get(clip.assetId);
                    if (!loading) {
                      loading = loadTimelineImage(new Map(plan.files).get(clip.assetId)!);
                      imageLoads.set(clip.assetId, loading);
                    }
                    image = await loading;
                    images.set(clip.assetId, image);
                    imageLoads.delete(clip.assetId);
                  }
                  const sourceTime = clip.in + (timestamp - clip.trackStart) * clip.speed;
                  return { image: await image.frameAt(sourceTime) };
                } finally {
                  timing.imageDecode += performance.now() - started;
                }
              }
              let iterator = iterators.get(clip.clipId);
              if (!iterator) {
                const sink = sinks.get(clip.assetId)!;
                // Keep one decoder and timestamp iterator for the whole clip. Restarting
                // samplesAtTimestamps every few frames makes it seek back to the preceding
                // keyframe and decode that GOP again. Mediabunny bounds its decoded sample
                // queue internally, so lazy timestamps keep memory bounded without restarts.
                function* times() {
                  for (let index = start; index < stop; index++)
                    yield Math.max(
                      0,
                      clip.in + (index * plan.frameDuration - clip.trackStart) * clip.speed
                    );
                }
                iterator = sink.samplesAtTimestamps(times());
                iterators.set(clip.clipId, iterator);
              }
              const started = performance.now();
              let next: IteratorResult<VideoSample | null>;
              try {
                next = await iterator.next();
              } finally {
                timing.sourceDecode += performance.now() - started;
              }
              if (!next.value)
                throw new ExportError('codec', 'Decoder returned no frame for the output timeline');
              const sample = next.value;
              return { sample };
            };
            const draws: { image?: ImageFrame; sample?: VideoSample; clip: ExportClip }[] = [];
            for (let index = 0; index < ordered.length; index += plan.budgets.decodeConcurrency) {
              const batch = ordered.slice(index, index + plan.budgets.decodeConcurrency);
              const results = await Promise.allSettled(batch.map(decode));
              for (let ri = 0; ri < results.length; ri++) {
                const result = results[ri];
                if (result.status === 'fulfilled' && result.value) {
                  if (result.value.sample) samples.push(result.value.sample);
                  if (result.value.image) imageFrames.push(result.value.image);
                  draws.push({ ...result.value, clip: batch[ri] });
                }
              }
              const failure = results.find((result) => result.status === 'rejected');
              if (failure?.status === 'rejected') throw failure.reason;
            }
            for (const draw of draws) {
              if (draw.image && context) {
                const started = performance.now();
                drawTransformedMedia(
                  context,
                  draw.image.bitmap,
                  width,
                  height,
                  draw.clip.transform
                );
                timing.composition += performance.now() - started;
              } else if (draw.sample) {
                const sample = draw.sample;
                if (video instanceof VideoSampleSource) {
                  sample.setTimestamp(timestamp);
                  sample.setDuration(plan.frameDuration);
                  const started = performance.now();
                  try {
                    await admit(() => video.add(sample));
                  } finally {
                    timing.videoAdmission += performance.now() - started;
                  }
                } else if (context) {
                  const started = performance.now();
                  drawTransformedMedia(
                    context,
                    { width: sample.displayWidth, height: sample.displayHeight },
                    width,
                    height,
                    draw.clip.transform,
                    () =>
                      sample.draw(
                        context,
                        -sample.displayWidth / 2,
                        -sample.displayHeight / 2,
                        sample.displayWidth,
                        sample.displayHeight
                      )
                  );
                  timing.composition += performance.now() - started;
                }
              }
            }
            if (video instanceof CanvasSource) {
              const started = performance.now();
              try {
                await admit(() => video.add(timestamp, plan.frameDuration));
              } finally {
                timing.videoAdmission += performance.now() - started;
              }
            }
          } finally {
            for (const sample of samples) sample.close();
            for (const frame of imageFrames) frame.close();
          }
          for (const [id, image] of images) {
            if (
              !ordered.some(
                (c) =>
                  c.assetId === id &&
                  c.trackStart <= timestamp + plan.frameDuration &&
                  c.trackStart + (c.out - c.in) / c.speed > timestamp + plan.frameDuration
              )
            ) {
              image.close();
              images.delete(id);
            }
          }
          f++;
          const now = performance.now();
          onProgress(
            Math.min(98, Math.round((f / plan.totalFrames) * 98)),
            f ? ((now - t0) / 1000 / f) * (plan.totalFrames - f) : null,
            plan.video === 'direct' ? 'Encoding frames' : 'Compositing'
          );
          // Give cancellation and worker RPC a turn even with immediately resolved admissions.
          if (f % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
      if (plan.video === 'copy')
        onProgress(
          Math.min(98, Math.round((end / totalDuration) * 98)),
          null,
          'Copying source video'
        );
    }
    video.close();
    audio?.close();
    checkExport(signal);
    onProgress(99, null, 'Finalizing');
    const finalizeStarted = performance.now();
    try {
      await admit(() => output.finalize());
    } finally {
      timing.finalize += performance.now() - finalizeStarted;
    }
    checkExport(signal);
    success = true;
  } finally {
    if (!success) await output.cancel().catch(() => {});
    await Promise.allSettled([...iterators.values()].map((i) => i.return(undefined)));
    await vPackets.return(undefined);
    await aPackets.return(undefined);
    await execution.audio.return(undefined);
    for (const input of inputs) input.dispose();
    for (const image of images.values()) image.close();
    const labels: Record<keyof typeof timing, string> = {
      setup: 'Source/encoder/mux setup',
      packetRead: 'Source packet read wait',
      imageDecode: 'Image decode wait (summed)',
      audioMix: 'Audio window preparation',
      audioAdmission: 'Audio encoder/mux admission',
      sourceDecode: 'Source frame decode wait (summed)',
      composition: 'Canvas composition (draw calls)',
      videoAdmission: 'Video encoder/mux admission',
      finalize: 'Mux finalization'
    };
    for (const [stage, ms] of Object.entries(timing) as [keyof typeof timing, number][]) {
      if (ms > 0) {
        try {
          execution.onTiming?.(`${labels[stage]} (includes waits/backpressure)`, ms);
        } catch {
          // Diagnostics must not change the export result.
        }
      }
    }
  }
}
