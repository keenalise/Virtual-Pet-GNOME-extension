#!/usr/bin/env python3
"""Synthesise the small sound cues bundled with Desktop Dog.

Deliberately short, soft, chiptune-flavoured cues that suit the pixel art.
Replace the generated .wav files with your own recordings if you prefer.
"""
import math, os, random, struct, wave

SR = 44100


def _env(n, attack, release):
    """Smooth attack/decay envelope (no clicks)."""
    out = []
    a = max(1, int(attack * SR))
    r = max(1, int(release * SR))
    for i in range(n):
        if i < a:
            e = i / a
        elif i > n - r:
            e = max(0.0, (n - i) / r)
        else:
            e = 1.0
        out.append(e)
    return out


def _write(path, samples, peak=0.88):
    hi = max(1e-9, max(abs(s) for s in samples))
    scale = peak / hi
    frames = b''.join(
        struct.pack('<h', int(max(-1.0, min(1.0, s * scale)) * 32767))
        for s in samples)
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(frames)
    print('wrote', path, f'({len(samples)/SR:.2f}s)')


def _yip(f_hi, f_lo, dur):
    n = int(dur * SR)
    env = _env(n, 0.005, dur * 0.55)
    out = []
    phase = 0.0
    for i in range(n):
        t = i / n
        f0 = f_hi * (1 - t) + f_lo * t        # pitch drop
        phase += 2 * math.pi * f0 / SR
        v = 0.0
        for h in range(1, 8):
            v += math.sin(phase * h) / (h * 1.25)
        v += (random.random() * 2 - 1) * 0.22 * (1 - t)
        out.append(v * env[i])
    return out


def bark():
    """Two-syllable cartoon bark - short, bright and clearly audible."""
    a = _yip(560, 300, 0.15)
    gap = [0.0] * int(0.055 * SR)
    b = _yip(500, 250, 0.18)
    return a + gap + b


def munch():
    """Two soft low crunches."""
    n = int(0.30 * SR)
    out = [0.0] * n
    for start in (0.0, 0.15):
        s = int(start * SR)
        ln = int(0.09 * SR)
        env = _env(ln, 0.004, 0.07)
        prev = 0.0
        for i in range(ln):
            raw = random.random() * 2 - 1
            prev = prev * 0.82 + raw * 0.18   # lowpass -> dull crunch
            tone = math.sin(2 * math.pi * 150 * i / SR) * 0.4
            if s + i < n:
                out[s + i] += (prev * 2.2 + tone) * env[i]
    return out


def yawn():
    """Soft descending sigh for going to sleep."""
    n = int(0.55 * SR)
    env = _env(n, 0.10, 0.25)
    out = []
    phase = 0.0
    for i in range(n):
        t = i / n
        f0 = 400 * (1 - t) + 190 * t
        f0 *= 1 + 0.012 * math.sin(2 * math.pi * 5 * i / SR)   # gentle vibrato
        phase += 2 * math.pi * f0 / SR
        v = math.sin(phase) + 0.3 * math.sin(2 * phase)
        out.append(v * env[i])
    return out


if __name__ == '__main__':
    random.seed(7)
    d = os.environ.get('OUT_DIR', 'sounds')
    os.makedirs(d, exist_ok=True)
    _write(os.path.join(d, 'bark.wav'), bark())
    _write(os.path.join(d, 'munch.wav'), munch())
    _write(os.path.join(d, 'yawn.wav'), yawn())
