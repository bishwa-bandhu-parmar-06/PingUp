import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Mic, MicOff, Phone, ScreenShare, SwitchCamera, Video, VideoOff, type LucideIcon } from 'lucide-react-native';
import { callColors } from '@/lib/callsTheme';

function Btn({ icon: Icon, on, onPress, label, danger, wide }: { icon: LucideIcon; on?: boolean; onPress: () => void; label: string; danger?: boolean; wide?: boolean }) {
  const colors = callColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={label}
      style={({ pressed }) => ({
        width: wide ? 62 : 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center',
        backgroundColor: danger ? (pressed ? '#F2555A' : colors.endCall) : on ? '#fff' : 'rgba(255,255,255,0.14)',
      })}
    >
      <Icon size={22} color={on && !danger ? '#111' : '#fff'} style={danger ? { transform: [{ rotate: '135deg' }] } : undefined} />
    </Pressable>
  );
}

/** Glass control bar for video calls: switch camera, camera, mic, screen share, (extra), end. `muted` / `camOff` /
 *  `front` make it show the call's real state (e.g. after minimising); without them it keeps its own (demo). */
export function VideoControls({ onEnd, extra, onCameraChange, onMute, onSwitchCamera, onShare, sharing: sharingProp, muted: mutedProp, camOff: camOffProp, front: frontProp }: {
  onEnd: () => void; extra?: React.ReactNode; onCameraChange?: (off: boolean) => void;
  onMute?: (muted: boolean) => void; onSwitchCamera?: () => void;
  /** live screen share (the button reflects `sharing`); without it the button only toggles locally (demo) */
  onShare?: () => void; sharing?: boolean;
  muted?: boolean; camOff?: boolean; front?: boolean;
}) {
  const [localCamOff, setCamOff] = useState(false);
  const [localMuted, setMuted] = useState(false);
  const [localSharing, setSharing] = useState(false);
  const [localFront, setFront] = useState(true);
  const camOff = camOffProp ?? localCamOff;
  const muted = mutedProp ?? localMuted;
  const sharing = sharingProp ?? localSharing;
  const front = frontProp ?? localFront;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 12, borderRadius: 30, backgroundColor: 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
      <Btn icon={SwitchCamera} label={front ? 'Switch to back camera' : 'Switch to front camera'} on={!front} onPress={() => { setFront(!front); onSwitchCamera?.(); }} />
      <Btn icon={camOff ? VideoOff : Video} label="Camera on/off" on={camOff} onPress={() => { setCamOff(!camOff); onCameraChange?.(!camOff); }} />
      <Btn icon={muted ? MicOff : Mic} label="Mute" on={muted} onPress={() => { setMuted(!muted); onMute?.(!muted); }} />
      <Btn icon={ScreenShare} label={sharing ? 'Stop sharing screen' : 'Share screen'} on={sharing} onPress={() => (onShare ? onShare() : setSharing((s) => !s))} />
      {extra}
      <Btn icon={Phone} label="End call" danger wide onPress={onEnd} />
    </View>
  );
}
