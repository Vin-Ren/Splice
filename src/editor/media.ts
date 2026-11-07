import { assets } from '../state/document.svelte.js';
import type { Asset } from '../utils/helpers.js';

export function isClipMissing(c: { sourceId: string }): boolean {
  const a = assets.find((x: Asset) => x.id === c.sourceId);
  return !a || a.missing === true || a.loading === true;
}
