/**
 * avcFix — repair Firefox's broken WebCodecs H.264 (avc1) output.
 *
 * Firefox's VideoEncoder emits an `avcC` decoder description in which every SPS and
 * PPS has its leading NAL-header byte DUPLICATED (e.g. `67 67 64 …` instead of
 * `67 64 …`, `68 68 …` instead of `68 …`). That desyncs the parameter-set ids, so
 * decoders/ffmpeg report "sps_id out of range" and players (QuickTime, WhatsApp)
 * reject the file. See research: this is reproducible across every H.264 profile.
 *
 * The encoded slices themselves are fine — only the avcC is malformed — so we can
 * fix it losslessly: let Firefox encode FAST natively, then stream-copy the packets
 * into a fresh MP4 with a corrected avcC. This keeps native encoder speed (~200 fps)
 * instead of falling back to the ~8 fps software encoder.
 *
 * The repair is gated on actually detecting the defect, so it's a no-op (apart from a
 * cheap header parse) on Chrome/Safari output, and safe to run on any MP4.
 */
import {
  Input, BlobSource, ALL_FORMATS, EncodedPacketSink,
  Output, Mp4OutputFormat, BufferTarget,
  EncodedVideoPacketSource, EncodedAudioPacketSource,
  type VideoCodec, type AudioCodec,
} from 'mediabunny';

function toU8(d: AllowSharedBufferSource): Uint8Array {
  if (d instanceof Uint8Array) return d;
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return new Uint8Array(d as ArrayBuffer);
}

/** A parameter-set NAL whose first two bytes are an identical, known header → duplicated. */
function isDuplicatedHeader(nal: Uint8Array): boolean {
  return nal.length >= 2 && nal[0] === nal[1] && (nal[0] === 0x67 || nal[0] === 0x68 || nal[0] === 0x65);
}
function dedupe(nal: Uint8Array): Uint8Array {
  return isDuplicatedHeader(nal) ? nal.subarray(1) : nal;
}

/** True if any SPS/PPS in this avcC has a duplicated leading byte (the Firefox bug). */
export function avcCNeedsFix(b: Uint8Array): boolean {
  if (b.length < 7 || b[0] !== 1) return false;
  let p = 5;
  const numSPS = b[p] & 0x1f; p++;
  for (let i = 0; i < numSPS; i++) {
    const len = (b[p] << 8) | b[p + 1]; p += 2;
    if (isDuplicatedHeader(b.subarray(p, p + len))) return true;
    p += len;
  }
  if (p >= b.length) return false;
  const numPPS = b[p]; p++;
  for (let i = 0; i < numPPS; i++) {
    const len = (b[p] << 8) | b[p + 1]; p += 2;
    if (isDuplicatedHeader(b.subarray(p, p + len))) return true;
    p += len;
  }
  return false;
}

/** Rebuild an avcC with the duplicated leading byte stripped from each SPS/PPS. */
export function rebuildAvcC(b: Uint8Array): Uint8Array {
  let p = 5;
  const numSPS = b[p] & 0x1f; p++;
  const sps: Uint8Array[] = [];
  for (let i = 0; i < numSPS; i++) { const len = (b[p] << 8) | b[p + 1]; p += 2; sps.push(dedupe(b.subarray(p, p + len))); p += len; }
  const numPPS = b[p]; p++;
  const pps: Uint8Array[] = [];
  for (let i = 0; i < numPPS; i++) { const len = (b[p] << 8) | b[p + 1]; p += 2; pps.push(dedupe(b.subarray(p, p + len))); p += len; }

  const out: number[] = [];
  out.push(1);                              // configurationVersion
  out.push(sps[0][1], sps[0][2], sps[0][3]); // profile, compat, level from the fixed SPS
  out.push(0xff);                           // lengthSizeMinusOne = 3 (4-byte NAL lengths)
  out.push(0xe0 | (sps.length & 0x1f));
  for (const s of sps) { out.push((s.length >> 8) & 0xff, s.length & 0xff, ...s); }
  out.push(pps.length & 0xff);
  for (const pp of pps) { out.push((pp.length >> 8) & 0xff, pp.length & 0xff, ...pp); }
  return new Uint8Array(out);
}

/**
 * If `blob` is an MP4 whose H.264 avcC is malformed (Firefox), return a remuxed copy
 * with a corrected avcC (video + audio stream-copied, no re-encode). Otherwise return
 * the original blob unchanged. Never throws — on any error the original is returned.
 */
export async function fixAvcMp4IfNeeded(blob: Blob): Promise<Blob> {
  try {
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) return blob;
    const vcfg = await vt.getDecoderConfig();
    if (!vcfg?.description) return blob;
    const desc = toU8(vcfg.description as AllowSharedBufferSource);
    if (!avcCNeedsFix(desc)) return blob;

    console.warn('[avcFix] malformed H.264 avcC detected (Firefox) — repairing');
    const fixedDesc = rebuildAvcC(desc);
    const vCodec = (await vt.getCodec()) as VideoCodec;
    const at = await input.getPrimaryAudioTrack();
    const aCodec = at ? ((await at.getCodec()) as AudioCodec | null) : null;
    const aCfg = at ? await at.getDecoderConfig() : null;

    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const vsrc = new EncodedVideoPacketSource(vCodec);
    output.addVideoTrack(vsrc);
    const asrc = at && aCodec ? new EncodedAudioPacketSource(aCodec) : null;
    if (asrc) output.addAudioTrack(asrc);
    await output.start();

    const vsink = new EncodedPacketSink(vt);
    let vFirst = true;
    for await (const pkt of vsink.packets()) {
      await vsrc.add(pkt, vFirst ? { decoderConfig: { ...vcfg, description: fixedDesc } } : undefined);
      vFirst = false;
    }
    vsrc.close();

    if (asrc && at) {
      const asink = new EncodedPacketSink(at);
      let aFirst = true;
      for await (const pkt of asink.packets()) {
        await asrc.add(pkt, aFirst && aCfg ? { decoderConfig: aCfg } : undefined);
        aFirst = false;
      }
      asrc.close();
    }

    await output.finalize();
    return new Blob([(output.target as BufferTarget).buffer!], { type: 'video/mp4' });
  } catch (e) {
    console.warn('[avcFix] repair failed — keeping original file', e);
    return blob;
  }
}
