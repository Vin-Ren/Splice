import { Input, BlobSource, BufferSource, ALL_FORMATS, AudioBufferSink } from 'mediabunny';
import { audioAbortError } from './audioAsync.js';

const sourceOffsets = new WeakMap<AudioBuffer, number>();

export function audioBufferSourceOffset(buffer: AudioBuffer): number {
  return sourceOffsets.get(buffer) ?? 0;
}

function markSourceOffset(buffer: AudioBuffer, offset: number): AudioBuffer {
  sourceOffsets.set(buffer, offset);
  return buffer;
}

/** Reconstruct the source timeline, including leading silence and timestamp gaps. */
export async function decodeSourceAudio(
  context: AudioContext,
  source: ArrayBuffer | Blob,
  signal: AbortSignal
): Promise<AudioBuffer | null> {
  const input = new Input({
    source: source instanceof Blob ? new BlobSource(source) : new BufferSource(source),
    formats: ALL_FORMATS
  });
  // Read the whole file only when the browser's native decoder is needed.
  const decodeNative = async () => {
    if (signal.aborted) throw audioAbortError();
    const bytes = source instanceof Blob ? await source.arrayBuffer() : source.slice(0);
    if (signal.aborted) throw audioAbortError();
    return context.decodeAudioData(bytes);
  };
  let formatKnown = false;
  try {
    try {
      await input.getFormat();
      formatKnown = true;
    } catch {
      // Keep support for formats the browser can decode but the demuxer cannot.
      if (signal.aborted) throw audioAbortError();
      return await decodeNative();
    }
    const track = await input.getPrimaryAudioTrack();
    if (signal.aborted) throw audioAbortError();
    if (!track) return null;

    if (await track.canDecode()) {
      try {
        const sampleRate = await track.getSampleRate();
        const end = await track.computeDuration();
        if (!Number.isFinite(end) || end <= 0)
          throw new Error('The audio track contains no readable samples.');
        const result = new AudioBuffer({
          numberOfChannels: await track.getNumberOfChannels(),
          sampleRate,
          length: Math.max(1, Math.ceil(end * sampleRate))
        });
        let received = false;
        for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
          if (signal.aborted) throw audioAbortError();
          received = true;
          if (
            buffer.sampleRate !== result.sampleRate ||
            buffer.numberOfChannels !== result.numberOfChannels
          )
            throw new Error('The source audio format changes within the track.');
          const offset = Math.round(timestamp * result.sampleRate);
          const skip = Math.max(0, -offset);
          const dest = Math.max(0, offset);
          const count = Math.min(buffer.length - skip, result.length - dest);
          if (count <= 0) continue;
          for (let c = 0; c < result.numberOfChannels; c++) {
            result
              .getChannelData(c)
              .set(buffer.getChannelData(c).subarray(skip, skip + count), dest);
          }
        }
        if (!received) throw new Error('The audio track contains no readable samples.');
        return result;
      } catch (error) {
        if (signal.aborted) throw audioAbortError();
        // Config support probes are not always reliable (especially AAC on
        // Linux). The browser's file decoder may still be able to read it.
        console.warn('[AudioMixer] sample decoding failed; trying file decoder', error);
      }
    }

    // Some browser decoders support codecs absent from WebCodecs. Preserve the
    // track's start offset when using this fallback as well.
    const decoded = await decodeNative();
    const firstTimestamp = await track.getFirstTimestamp();
    if (signal.aborted) throw audioAbortError();
    const offset = Math.round(firstTimestamp * decoded.sampleRate);
    if (offset === 0) return decoded;
    const length = decoded.length + offset;
    if (length <= 0) throw new Error('The audio track ends before the source timeline.');
    const result = new AudioBuffer({
      numberOfChannels: decoded.numberOfChannels,
      sampleRate: decoded.sampleRate,
      length
    });
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      result
        .getChannelData(c)
        .set(decoded.getChannelData(c).subarray(Math.max(0, -offset)), Math.max(0, offset));
    }
    return result;
  } finally {
    // A rejected format probe has no demuxer to release; mediabunny's dispose()
    // would otherwise rethrow that rejection from its asynchronous cleanup.
    if (formatKnown) input.dispose();
  }
}

/** Decode only a source-time interval when the demuxer supports sample decoding. */
export async function decodeSourceAudioRange(
  context: AudioContext,
  source: ArrayBuffer | Blob,
  startTime: number,
  endTime: number,
  signal: AbortSignal
): Promise<AudioBuffer | null> {
  if (
    !Number.isFinite(startTime) ||
    !Number.isFinite(endTime) ||
    startTime < 0 ||
    endTime <= startTime
  )
    throw new Error('Invalid audio range');
  const input = new Input({
    source: source instanceof Blob ? new BlobSource(source) : new BufferSource(source),
    formats: ALL_FORMATS
  });
  let formatKnown = false;
  try {
    try {
      await input.getFormat();
      formatKnown = true;
    } catch {
      if (signal.aborted) throw audioAbortError();
      return await decodeSourceAudio(context, source, signal);
    }
    const track = await input.getPrimaryAudioTrack();
    if (signal.aborted) throw audioAbortError();
    if (!track) return null;
    if (!(await track.canDecode())) {
      return await decodeSourceAudio(context, source, signal);
    }

    try {
      const sampleRate = await track.getSampleRate();
      const trackEnd = await track.computeDuration();
      if (!Number.isFinite(trackEnd) || trackEnd <= 0)
        throw new Error('The audio track contains no readable samples.');
      const rangeStart = Math.min(startTime, trackEnd);
      const rangeEnd = Math.min(endTime, trackEnd);
      const channelCount = await track.getNumberOfChannels();
      const result = new AudioBuffer({
        numberOfChannels: channelCount,
        sampleRate,
        length: Math.max(1, Math.ceil((rangeEnd - rangeStart) * sampleRate))
      });
      if (rangeEnd <= rangeStart) return markSourceOffset(result, rangeStart);
      for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(
        rangeStart,
        rangeEnd
      )) {
        if (signal.aborted) throw audioAbortError();
        if (buffer.sampleRate !== sampleRate || buffer.numberOfChannels !== channelCount)
          throw new Error('The source audio format changes within the track.');
        const offset = Math.round((timestamp - rangeStart) * sampleRate);
        const skip = Math.max(0, -offset);
        const dest = Math.max(0, offset);
        const count = Math.min(buffer.length - skip, result.length - dest);
        if (count <= 0) continue;
        for (let channel = 0; channel < channelCount; channel++) {
          result
            .getChannelData(channel)
            .set(buffer.getChannelData(channel).subarray(skip, skip + count), dest);
        }
      }
      return markSourceOffset(result, rangeStart);
    } catch (error) {
      if (signal.aborted) throw audioAbortError();
      console.warn('[AudioMixer] range decoding failed; trying file decoder', error);
      return await decodeSourceAudio(context, source, signal);
    }
  } finally {
    if (formatKnown) input.dispose();
  }
}
