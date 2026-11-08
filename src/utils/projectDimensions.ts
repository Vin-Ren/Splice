import {
  RESOLUTION_HEIGHTS,
  type CanvasAspectRatio,
  type ExportResolution,
  type ExportSettings
} from './helpers.js';

export interface ProjectDimensions {
  width: number;
  height: number;
}

const fixedRatios: Partial<Record<CanvasAspectRatio, number>> = {
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '1:1': 1,
  '4:3': 4 / 3,
  '3:2': 3 / 2
};

export function evenDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(2, Math.round(value / 2) * 2) : 2;
}

/** Preserve source sizing without exceeding its pixel dimensions. */
export function evenFloorDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(2, Math.floor(value / 2) * 2) : 2;
}

export function aspectRatioValue(
  aspect: CanvasAspectRatio | undefined,
  source: ProjectDimensions,
  customWidth = 1920,
  customHeight = 1080
): number {
  if (aspect === 'custom') return customWidth / Math.max(1, customHeight);
  if (aspect && fixedRatios[aspect]) return fixedRatios[aspect]!;
  return source.width / Math.max(1, source.height);
}

export function formatAspectRatio(dimensions: ProjectDimensions): string {
  if (
    !Number.isFinite(dimensions.width) ||
    !Number.isFinite(dimensions.height) ||
    dimensions.width <= 0 ||
    dimensions.height <= 0
  )
    return '—';
  const ratio = dimensions.width / Math.max(1, dimensions.height);
  const commonRatios: [string, number][] = [
    ['16:9', 16 / 9],
    ['9:16', 9 / 16],
    ['4:3', 4 / 3],
    ['3:2', 3 / 2],
    ['1:1', 1]
  ];
  const common = commonRatios.find(([, value]) => Math.abs(value - ratio) < 0.005);
  if (common) return common[0];

  let a = Math.round(dimensions.width),
    b = Math.round(dimensions.height);
  while (b !== 0) [a, b] = [b, a % b];
  const divisor = Math.max(1, a);
  return `${dimensions.width / divisor}:${dimensions.height / divisor}`;
}

export function resolveProjectDimensions(
  settings: Pick<ExportSettings, 'resolution' | 'aspectRatio' | 'customWidth' | 'customHeight'>,
  sourceDimensions: ProjectDimensions | null
): ProjectDimensions {
  const source =
    sourceDimensions && sourceDimensions.width > 0 && sourceDimensions.height > 0
      ? sourceDimensions
      : { width: 1280, height: 720 };
  const resolution = settings.resolution ?? 'source';
  const aspect = settings.aspectRatio ?? (resolution === 'custom' ? 'custom' : 'source');
  const customWidth = settings.customWidth ?? 1920;
  const customHeight = settings.customHeight ?? 1080;

  if (resolution === 'source' && aspect === 'source')
    return {
      width: evenFloorDimension(source.width),
      height: evenFloorDimension(source.height)
    };
  if (resolution === 'custom' && aspect === 'custom')
    return { width: evenDimension(customWidth), height: evenDimension(customHeight) };

  const targetHeight =
    resolution === 'source'
      ? source.height
      : resolution === 'custom'
        ? customHeight
        : RESOLUTION_HEIGHTS[resolution as Exclude<ExportResolution, 'source' | 'custom'>];
  const ratio = aspectRatioValue(aspect, source, customWidth, customHeight);
  return { width: evenDimension(targetHeight * ratio), height: evenDimension(targetHeight) };
}
