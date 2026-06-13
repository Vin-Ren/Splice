import { describe, it, expect } from 'vitest';
import { avcCNeedsFix, rebuildAvcC } from './avcFix.js';

// Build an avcC box body (the bytes that go in VideoDecoderConfig.description).
function makeAvcC(sps: number[][], pps: number[][]): Uint8Array {
  const first = sps[0];
  const out: number[] = [1, first[1], first[2], first[3], 0xff, 0xe0 | (sps.length & 0x1f)];
  for (const s of sps) out.push((s.length >> 8) & 0xff, s.length & 0xff, ...s);
  out.push(pps.length & 0xff);
  for (const p of pps) out.push((p.length >> 8) & 0xff, p.length & 0xff, ...p);
  return new Uint8Array(out);
}

// A well-formed High-profile SPS (0x67 header) and PPS (0x68 header).
const CLEAN_SPS = [0x67, 0x64, 0x00, 0x1e, 0xac, 0xd9];
const CLEAN_PPS = [0x68, 0xce, 0x3c, 0x80];
// Firefox's defect: the leading NAL-header byte is duplicated in each parameter set.
const FF_SPS = [0x67, ...CLEAN_SPS];
const FF_PPS = [0x68, ...CLEAN_PPS];

function parseParamSets(avcc: Uint8Array) {
  let p = 5;
  const numSPS = avcc[p] & 0x1f;
  p++;
  const sps: number[][] = [];
  for (let i = 0; i < numSPS; i++) {
    const len = (avcc[p] << 8) | avcc[p + 1];
    p += 2;
    sps.push([...avcc.subarray(p, p + len)]);
    p += len;
  }
  const numPPS = avcc[p];
  p++;
  const pps: number[][] = [];
  for (let i = 0; i < numPPS; i++) {
    const len = (avcc[p] << 8) | avcc[p + 1];
    p += 2;
    pps.push([...avcc.subarray(p, p + len)]);
    p += len;
  }
  return { sps, pps };
}

describe('avcCNeedsFix', () => {
  it('returns false for a well-formed avcC (Chrome/Safari)', () => {
    expect(avcCNeedsFix(makeAvcC([CLEAN_SPS], [CLEAN_PPS]))).toBe(false);
  });

  it('returns true when SPS/PPS have a duplicated leading byte (Firefox)', () => {
    expect(avcCNeedsFix(makeAvcC([FF_SPS], [FF_PPS]))).toBe(true);
  });

  it('detects the defect even if only the SPS is duplicated', () => {
    expect(avcCNeedsFix(makeAvcC([FF_SPS], [CLEAN_PPS]))).toBe(true);
  });

  it('ignores non-avcC / too-short buffers', () => {
    expect(avcCNeedsFix(new Uint8Array([0, 1, 2]))).toBe(false);
    expect(avcCNeedsFix(new Uint8Array([2, 0x64, 0, 0, 0xff, 0xe1]))).toBe(false); // version != 1
  });
});

describe('rebuildAvcC', () => {
  it('strips the duplicated byte and yields a clean, consistent avcC', () => {
    const fixed = rebuildAvcC(makeAvcC([FF_SPS], [FF_PPS]));
    expect(avcCNeedsFix(fixed)).toBe(false);
    const { sps, pps } = parseParamSets(fixed);
    expect(sps[0]).toEqual(CLEAN_SPS);
    expect(pps[0]).toEqual(CLEAN_PPS);
  });

  it('recomputes the avcC profile/level from the fixed SPS', () => {
    const fixed = rebuildAvcC(makeAvcC([FF_SPS], [FF_PPS]));
    expect(fixed[0]).toBe(1); // configurationVersion
    expect(fixed[1]).toBe(CLEAN_SPS[1]); // AVCProfileIndication (0x64 = High)
    expect(fixed[3]).toBe(CLEAN_SPS[3]); // AVCLevelIndication
  });

  it('round-trips an already-clean avcC unchanged in structure', () => {
    const clean = makeAvcC([CLEAN_SPS], [CLEAN_PPS]);
    const out = rebuildAvcC(clean);
    expect(parseParamSets(out)).toEqual({ sps: [CLEAN_SPS], pps: [CLEAN_PPS] });
  });
});
