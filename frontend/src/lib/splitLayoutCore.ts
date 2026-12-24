/** Tablet / foldable layout rules (unit-tested): chat list left, open chat right on wide windows. */

/** Window width (dp) from which Chats shows the list and the open chat side by side. */
export const SPLIT_MIN_WIDTH = 720;

export const isWideWidth = (width: number) => width >= SPLIT_MIN_WIDTH;

/** Smallest screen side (dp) of a tablet / unfolded foldable; a phone's is always below it, even in landscape. */
export const TABLET_MIN_SIDE = 600;

/** Split only on a tablet-sized screen whose window is wide enough (a landscape phone never splits). */
export const isWideLayout = (windowWidth: number, screen: { width: number; height: number }) =>
  isWideWidth(windowWidth) && Math.min(screen.width, screen.height) >= TABLET_MIN_SIDE;

/** The list pane: about 360 dp, a little more on very wide windows, never more than half the window. */
export function listPaneWidth(width: number): number {
  if (!isWideWidth(width)) return width;
  return Math.round(Math.min(Math.max(360, width * 0.32), 420, width * 0.5));
}

/** What a width change means for an open chat: folding a split with a chat open moves that chat to its own screen;
 *  unfolding with a chat screen open moves it into the split (the chat route handles that side). */
export function onWidthChange(wasWide: boolean, wide: boolean, openId: string | null): 'pushChat' | 'none' {
  return wasWide && !wide && openId ? 'pushChat' : 'none';
}

/** Android back on the split: first close the open chat (its own selection / search handle back before this). */
export const backClosesChat = (wide: boolean, openId: string | null, focused: boolean) => wide && !!openId && focused;
