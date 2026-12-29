import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import LottieView, { type AnimationObject } from 'lottie-react-native';
import { AppText } from '@/components/AppText';
import { cachedAnimation, loadAnimation } from '@/lib/animatedEmoji';

/** plays this many times when it comes on screen, then rests (saves battery in long chats) */
const PLAYS = 3;

/** one emoji sent on its own: Google's animated version, with the normal emoji until it's loaded */
export function AnimatedEmoji({ text, code, size, fontSize }: { text: string; code: string; size: number; fontSize: number }) {
  const [anim, setAnim] = useState<object | null>(() => cachedAnimation(code));
  const plays = useRef(0);
  const view = useRef<LottieView>(null);

  useEffect(() => {
    if (anim) return;
    let live = true;
    void loadAnimation(code).then((a) => { if (live && a) setAnim(a); });
    return () => { live = false; };
  }, [code, anim]);

  if (!anim) return <AppText style={{ fontSize, lineHeight: Math.round(fontSize * 1.22) }}>{text}</AppText>;
  return (
    <View accessible accessibilityLabel={text} style={{ width: size, height: size }}>
      <LottieView
        ref={view} source={anim as AnimationObject} autoPlay loop={false} style={{ width: size, height: size }}
        onAnimationFinish={(cancelled) => { if (!cancelled && ++plays.current < PLAYS) view.current?.play(); }}
      />
    </View>
  );
}
