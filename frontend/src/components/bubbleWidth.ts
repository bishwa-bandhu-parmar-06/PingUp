import { useWindowDimensions } from 'react-native';

/** A bubble is at most 82% of the row: its content must not be wider on a small phone. */
export function useBubbleWidth(wanted: number): number {
  const { width } = useWindowDimensions();
  return Math.min(wanted, Math.floor((width - 24) * 0.82 - 22));
}
