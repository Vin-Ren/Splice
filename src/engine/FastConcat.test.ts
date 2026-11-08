import { describe, expect, it } from 'vitest';
import { analyzeFastConcat, type FastConcatOptions } from './FastConcat.js';

describe('FastConcat transform eligibility', () => {
  it('rejects nonidentity spatial transforms before opening source media', async () => {
    const options = {
      clips: [
        {
          clipId: 'clip',
          assetId: 'asset',
          trackId: 'video',
          trackKind: 'video',
          trackStart: 0,
          in: 0,
          out: 2,
          speed: 1,
          gain: 1,
          muted: false,
          transform: {
            x: 0.6,
            y: 0.5,
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            flipX: false,
            flipY: false
          }
        }
      ],
      files: new Map(),
      resolution: 'source',
      format: 'auto',
      onProgress: () => {},
      shouldCancel: () => false
    } satisfies FastConcatOptions;
    await expect(analyzeFastConcat(options)).resolves.toMatchObject({
      eligible: false,
      reason: 'spatial transforms require video composition'
    });
  });
});
