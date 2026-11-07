/** Route clip levels identically in preview and export. Explicit speakers upmix
 * duplicates a mono source to both ears before applying independent levels. */
export function connectStereoLevels(
  ctx: BaseAudioContext,
  input: GainNode,
  destination: AudioNode,
  left = 1,
  right = 1
): AudioNode[] {
  if (left === 1 && right === 1) {
    input.connect(destination);
    return [];
  }
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  input.channelInterpretation = 'speakers';
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  const l = ctx.createGain();
  const r = ctx.createGain();
  l.gain.value = left;
  r.gain.value = right;
  input.connect(splitter);
  splitter.connect(l, 0);
  splitter.connect(r, 1);
  l.connect(merger, 0, 0);
  r.connect(merger, 0, 1);
  merger.connect(destination);
  return [splitter, l, r, merger];
}
