import { createTempoProcessor, tempoInputBlockSize } from './audioTempo.js';

// Each playback stream owns one persistent processor. Windows drain its FIFO;
// they never reset WSOLA or flush it with silence between adjacent windows.
interface Stream {
  processor: ReturnType<typeof createTempoProcessor>;
  channels: number;
  sampleRate: number;
  input: Float32Array;
}
const streams = new Map<number, Stream>();

self.onmessage = ({ data }: MessageEvent) => {
  if (data.close !== undefined) {
    streams.delete(data.close);
    return;
  }
  const { id, streamId, config, channels, outputFrames, final } = data;
  try {
    let stream = streams.get(streamId);
    if (!stream) {
      if (!config) throw new Error('Preview audio stream is closed');
      stream = {
        processor: createTempoProcessor(config.sampleRate, config.speed, config.pitchSemitones),
        channels: channels.length,
        sampleRate: config.sampleRate,
        input: new Float32Array(tempoInputBlockSize(config.speed) * 2)
      };
      streams.set(streamId, stream);
    }
    const { processor, input } = stream;
    const blockSize = input.length / 2;
    const frames = channels[0].length;
    if (!final && frames % blockSize !== 0) throw new Error('Unaligned preview audio input');
    for (let start = 0; start < frames; start += blockSize) {
      input.fill(0);
      const count = Math.min(blockSize, frames - start);
      for (let i = 0; i < count; i++) {
        input[i * 2] = channels[0][start + i];
        input[i * 2 + 1] = (channels[1] ?? channels[0])[start + i];
      }
      processor.inputBuffer!.putSamples(input);
      processor.process();
    }
    // Only the actual source out-point may flush the processor. Bound the flush
    // so malformed requests cannot spin forever or allocate a full-length clip.
    if (final) {
      const maxFlush = Math.ceil((stream.sampleRate * 4) / blockSize);
      let flushed = 0;
      while (processor.outputBuffer!.frameCount < outputFrames && flushed++ < maxFlush) {
        input.fill(0);
        processor.inputBuffer!.putSamples(input);
        processor.process();
      }
    }
    if (processor.outputBuffer!.frameCount < outputFrames) {
      if (final) throw new Error('Preview audio processor could not finish its window');
      self.postMessage({ id, needsInput: true });
      return;
    }
    const interleaved = new Float32Array(outputFrames * 2);
    processor.outputBuffer!.extract(interleaved, 0, outputFrames);
    processor.outputBuffer!.receive(outputFrames);
    const output = Array.from({ length: stream.channels }, (_, c) => {
      const samples = new Float32Array(outputFrames);
      for (let i = 0; i < outputFrames; i++) samples[i] = interleaved[i * 2 + c];
      return samples;
    });
    self.postMessage({ id, channels: output }, { transfer: output.map((c) => c.buffer) });
  } catch (error) {
    streams.delete(streamId);
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
