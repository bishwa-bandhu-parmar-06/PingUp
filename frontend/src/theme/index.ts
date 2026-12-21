export * from './colors';
export * from './palettes';
export * from './typography';

/** 4-pt spacing scale (space/4 … space/40) */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32, huge: 40 } as const;

/** Corner radii */
export const radii = {
  tail: 6,
  chip: 10,
  tile: 12,
  input: 14,
  bubble: 16,
  card: 18,
  sheet: 24,
  pill: 999,
} as const;

/** Layout constants from the frame anatomy */
export const layout = {
  appBar: 60,
  listAvatar: 52,
  touch: 44,
  gutter: 16,
} as const;
