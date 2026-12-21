"""
PingUp's own notification tones, ringtones and conversation tones — synthesised here (original, no
samples, no licences to worry about). Re-run to regenerate:  python scripts/gen-tones.py

  assets/sounds/notify/pingup_*.wav   → bundled as Android raw resources (expo-notifications "sounds")
  assets/sounds/tone-in.wav / tone-out.wav → played in the open app (Settings › Notifications › Conversation tones)
"""
import os
import wave

import numpy as np

SR = 22050
ROOT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'sounds')
OUT = os.path.join(ROOT, 'notify')


def env(n, attack=0.005, decay=0.25):
    t = np.arange(n) / SR
    a = np.minimum(1.0, t / max(attack, 1e-4))
    return a * np.exp(-t / decay)


def note(freq, dur, decay=0.25, harmonics=((1, 1.0),), attack=0.005, bend=0.0):
    n = int(SR * dur)
    t = np.arange(n) / SR
    f = freq * (1 + bend * t / max(dur, 1e-3))
    phase = 2 * np.pi * np.cumsum(f) / SR
    s = sum(a * np.sin(h * phase) for h, a in harmonics)
    return s * env(n, attack, decay)


def seq(parts, total=None):
    """parts: [(start_s, signal)]"""
    end = max(st + len(sig) / SR for st, sig in parts)
    n = int(SR * (total or end + 0.05))
    out = np.zeros(n)
    for st, sig in parts:
        i = int(st * SR)
        out[i:i + len(sig)] += sig[: max(0, n - i)]
    return out


def write(name, sig, folder=OUT, peak=0.82):
    os.makedirs(folder, exist_ok=True)
    sig = sig / (np.max(np.abs(sig)) or 1) * peak
    # 4 ms fades: no clicks
    k = int(SR * 0.004)
    sig[:k] *= np.linspace(0, 1, k)
    sig[-k:] *= np.linspace(1, 0, k)
    data = (sig * 32767).astype('<i2').tobytes()
    with wave.open(os.path.join(folder, name + '.wav'), 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data)


BELL = ((1, 1.0), (2.76, 0.35), (5.4, 0.12))
MARIMBA = ((1, 1.0), (4.0, 0.25), (10.0, 0.05))
WARM = ((1, 1.0), (2, 0.3), (3, 0.12))

# ---------------- notification tones (short) ----------------
write('pingup_ping', seq([(0, note(1318.5, 0.5, 0.16, BELL)), (0.11, note(1975.5, 0.6, 0.2, BELL))]))
write('pingup_pop', note(520, 0.18, 0.05, WARM, attack=0.002, bend=0.9))
write('pingup_chime', seq([(0, note(784, 0.9, 0.35, BELL)), (0.14, note(1046.5, 0.9, 0.35, BELL)), (0.28, note(1568, 1.0, 0.4, BELL))]))
write('pingup_bubble', seq([(0, note(600, 0.12, 0.05, WARM, bend=1.2)), (0.1, note(900, 0.14, 0.06, WARM, bend=1.0))]))
write('pingup_drop', note(1400, 0.35, 0.09, ((1, 1.0), (2, 0.15)), attack=0.002, bend=-0.55))
write('pingup_bell', note(1760, 1.2, 0.45, BELL))
write('pingup_twinkle', seq([(i * 0.07, note(f, 0.4, 0.12, BELL)) for i, f in enumerate([1568, 2093, 2637, 3136])]))
write('pingup_knock', seq([(0, note(180, 0.09, 0.025, WARM, attack=0.001)), (0.13, note(170, 0.09, 0.025, WARM, attack=0.001))]))

# ---------------- ringtones (loop while it rings) ----------------
ring = []
for rep in range(2):
    base = rep * 2.0
    for i in range(10):
        ring.append((base + i * 0.05, note(880 if i % 2 == 0 else 1100, 0.06, 0.04, WARM, attack=0.002)))
write('pingup_ring', seq(ring, total=4.0))

mel = [523.3, 659.3, 784, 659.3, 880, 784, 659.3, 587.3]
write('pingup_marimba', seq([(i * 0.22, note(f, 0.5, 0.18, MARIMBA, attack=0.002)) for i, f in enumerate(mel)], total=2.6))

pulse = []
for i in range(4):
    pulse.append((i * 0.5, note(660, 0.3, 0.12, WARM)))
    pulse.append((i * 0.5 + 0.12, note(990, 0.3, 0.12, WARM)))
write('pingup_pulse', seq(pulse, total=3.0))

classic = []
for rep in range(2):
    t0 = rep * 3.0
    n = int(SR * 1.0)
    t = np.arange(n) / SR
    trill = np.sin(2 * np.pi * 440 * t) * (0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 20 * t)))
    trill += 0.6 * np.sin(2 * np.pi * 480 * t) * (0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 20 * t)))
    classic.append((t0, trill * np.minimum(1, np.minimum(t, 1.0 - t) / 0.01)))
write('pingup_classic', seq(classic, total=6.0), peak=0.7)

# ---------------- conversation tones (in the open app) ----------------
write('tone-in', seq([(0, note(988, 0.2, 0.06, BELL)), (0.06, note(1318.5, 0.25, 0.08, BELL))]), folder=ROOT, peak=0.55)
write('tone-out', note(700, 0.14, 0.04, WARM, attack=0.002, bend=0.6), folder=ROOT, peak=0.5)

print('ok')
