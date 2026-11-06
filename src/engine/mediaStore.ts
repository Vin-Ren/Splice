/**
 * Raw imported File objects kept on the main thread, keyed by assetId.
 *
 * The Exporter re-opens these with mediabunny for frame-accurate decode during
 * export (the worker holds demuxed samples for playback, but export runs on the
 * main thread where OfflineAudioContext is available). Files are cheap to retain
 * (the browser already holds the blob); they repopulate on re-import after reload.
 */
export const fileStore = new Map<string, File>();

export interface AudioMeterLevels {
  rms: [number, number];
  peak: [number, number];
}

/**
 * Live audio meter reader, set by App once the AudioMixer exists. Preview polls it
 * for real RMS and sample peak levels after monitor gain.
 */
export let meterReader: () => AudioMeterLevels = () => ({ rms: [0, 0], peak: [0, 0] });
export function setMeterReader(fn: () => AudioMeterLevels) {
  meterReader = fn;
}

/**
 * Releases decoded audio buffers held by the AudioMixer, keyed by assetId (or all
 * when called with no args). Set by App; called by the document store when assets are
 * removed or a project is switched, so mixer buffers don't leak across sessions.
 */
export let bufferReleaser: (ids?: Iterable<string>) => void = () => {};
export function setBufferReleaser(fn: (ids?: Iterable<string>) => void) {
  bufferReleaser = fn;
}
