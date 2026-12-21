import { useMemo, useState } from 'react';
import { PanResponder, type PanResponderInstance } from 'react-native';
import { useLatest } from '@/components/editor/EditCanvas';
import { dragStep } from '@/lib/chatLists';

/**
 * Drag ≡ to reorder rows of a fixed height (Edit list, Reorder lists): past half a row the dragged
 * item swaps with its neighbour and carries on from there. `keys` is the current order; `onChange`
 * gets the new order on every swap. Spread `handlers(key)` on the ≡ handle; `drag` says which row is
 * moving and by how much (translateY), so the list can lift it and stop scrolling meanwhile.
 */
export function useDragReorder(keys: string[], onChange: (next: string[]) => void, rowHeight: number) {
  const [drag, setDrag] = useState<{ key: string; offset: number } | null>(null);
  const latest = useLatest({ keys, onChange });
  const keySig = keys.slice().sort().join('|');
  const responders = useMemo(() => {
    const make = (key: string) => {
      // `cur`: the order after this drag's last swap (the next render may not have happened yet)
      const g: { shift: number; cur: string[] | null } = { shift: 0, cur: null };
      return PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => { g.shift = 0; g.cur = null; setDrag({ key, offset: 0 }); },
        onPanResponderMove: (_, s) => {
          const { keys, onChange: change } = latest();
          const cur = g.cur ?? keys;
          const step = dragStep(cur, key, s.dy, g.shift, rowHeight);
          g.shift = step.shift;
          if (step.keys !== cur) {
            g.cur = step.keys;
            change(step.keys);
          }
          setDrag({ key, offset: step.offset });
        },
        onPanResponderRelease: () => setDrag(null),
        onPanResponderTerminate: () => setDrag(null),
      });
    };
    return new Map<string, PanResponderInstance>(keySig.split('|').filter(Boolean).map((k) => [k, make(k)]));
  }, [keySig, latest, rowHeight]);
  return { drag, handlers: (key: string) => responders.get(key)?.panHandlers ?? {} };
}
