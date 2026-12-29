#!/usr/bin/env python3
"""
Generates a clean, warm, minimal ambient soundtrack (Rhodes-style soft chords +
subtle tactile UI click/pop sounds aligned to promo video cursor interactions)
with zero external Python dependencies.
"""
import math
import struct
import sys
import wave

SAMPLE_RATE = 48000
DURATION = 26.0
NUM_SAMPLES = int(SAMPLE_RATE * DURATION)

# Subtle Apple-style chord progression: Cmaj9 -> Am9 -> Fmaj7 -> G6 (warm & calm)
CHORDS = [
    (0.0, 4.2, [261.63, 329.63, 392.00, 493.88, 587.33]),   # Cmaj9
    (4.2, 9.6, [220.00, 261.63, 329.63, 392.00, 493.88]),   # Am9
    (9.6, 15.2, [174.61, 220.00, 261.63, 329.63, 392.00]),  # Fmaj9
    (15.2, 20.0, [196.00, 246.94, 293.66, 329.63, 440.00]), # G6/9
    (20.0, 23.1, [220.00, 261.63, 329.63, 493.88]),         # Am9
    (23.1, 26.0, [261.63, 329.63, 392.00, 523.25]),         # Cmaj (resolved)
]

# Soft arpeggio plucks to give gentle forward pulse without intruding
ARP_NOTES = [
    (0.4, 523.25), (1.1, 659.25), (1.8, 587.33), (2.6, 783.99),
    (4.4, 523.25), (5.2, 659.25), (6.0, 587.33), (6.8, 493.88), (7.8, 523.25), (8.6, 659.25),
    (9.9, 523.25), (10.7, 659.25), (11.6, 783.99), (12.6, 659.25), (13.8, 523.25),
    (15.4, 587.33), (16.3, 659.25), (17.2, 783.99), (18.4, 659.25), (19.2, 587.33),
    (20.3, 523.25), (21.2, 659.25), (22.1, 783.99),
    (23.3, 523.25), (23.7, 659.25), (24.1, 783.99), (24.5, 1046.50),
]

# Exact cursor click timestamps in stage.html
CLICK_TIMES = [10.90, 12.20, 13.10, 14.40, 15.50, 18.00, 18.70]
COMPLETE_CHIME_TIME = 13.14


def render(out_path: str) -> None:
    left = [0.0] * NUM_SAMPLES
    right = [0.0] * NUM_SAMPLES

    # 1. Warm Rhodes pad chords
    for start, end, freqs in CHORDS:
        i0 = max(0, int(start * SAMPLE_RATE))
        i1 = min(NUM_SAMPLES, int((end + 0.8) * SAMPLE_RATE))
        dur = end - start
        for idx_f, f in enumerate(freqs):
            pan = 0.5 + ((idx_f - (len(freqs) - 1) / 2.0) * 0.13)
            g_l = math.cos(pan * math.pi * 0.5)
            g_r = math.sin(pan * math.pi * 0.5)
            w = 2.0 * math.pi * f / SAMPLE_RATE
            amp = 0.068 / (1.0 + 0.18 * idx_f)
            for i in range(i0, i1):
                dt = (i - i0) / SAMPLE_RATE
                # Smooth attack + gentle sustain + tail release
                if dt < 0.28:
                    env = dt / 0.28
                elif dt < dur:
                    env = 0.72 + 0.28 * math.exp(-(dt - 0.28) * 0.85)
                else:
                    env = 0.72 * math.exp(-(dt - dur) * 3.8)
                # Warm fundamental + subtle 2nd harmonic
                s = (math.sin(w * i) + 0.16 * math.sin(2.0 * w * i) * math.exp(-dt * 1.4)) * amp * env
                left[i] += s * g_l
                right[i] += s * g_r

    # 2. Delicate marimba / bell arpeggio plucks
    for onset, freq in ARP_NOTES:
        i0 = int(onset * SAMPLE_RATE)
        i1 = min(NUM_SAMPLES, i0 + int(1.3 * SAMPLE_RATE))
        w = 2.0 * math.pi * freq / SAMPLE_RATE
        pan = 0.42 if (int(onset * 10) % 2 == 0) else 0.58
        g_l = math.cos(pan * math.pi * 0.5)
        g_r = math.sin(pan * math.pi * 0.5)
        for i in range(i0, i1):
            dt = (i - i0) / SAMPLE_RATE
            env = min(1.0, dt / 0.012) * math.exp(-dt * 3.4)
            s = (math.sin(w * (i - i0)) + 0.12 * math.sin(3.0 * w * (i - i0)) * math.exp(-dt * 12.0)) * 0.048 * env
            left[i] += s * g_l
            right[i] += s * g_r

    # 3. Crisp tactile UI click pops
    for ct in CLICK_TIMES:
        i0 = int(ct * SAMPLE_RATE)
        i1 = min(NUM_SAMPLES, i0 + int(0.055 * SAMPLE_RATE))
        for i in range(i0, i1):
            dt = (i - i0) / SAMPLE_RATE
            env = math.exp(-dt * 95.0)
            freq = 920.0 + 480.0 * math.exp(-dt * 120.0)
            s = math.sin(2.0 * math.pi * freq * dt) * 0.14 * env
            left[i] += s
            right[i] += s

    # 4. Gentle two-note completion chime when checking off the task
    for offset, freq in [(0.0, 659.25), (0.08, 987.77)]:
        i0 = int((COMPLETE_CHIME_TIME + offset) * SAMPLE_RATE)
        i1 = min(NUM_SAMPLES, i0 + int(0.65 * SAMPLE_RATE))
        for i in range(i0, i1):
            dt = (i - i0) / SAMPLE_RATE
            env = min(1.0, dt / 0.008) * math.exp(-dt * 5.8)
            s = math.sin(2.0 * math.pi * freq * dt) * 0.095 * env
            left[i] += s * 0.65
            right[i] += s * 0.75

    # 5. Master fade-in / fade-out + soft limiter
    peak = max(max(abs(x) for x in left), max(abs(x) for x in right), 1e-6)
    scale = 0.72 / peak
    fade_in = int(0.55 * SAMPLE_RATE)
    fade_out = int(1.9 * SAMPLE_RATE)

    frames = bytearray()
    for i in range(NUM_SAMPLES):
        g = scale
        if i < fade_in:
            g *= i / fade_in
        elif i > NUM_SAMPLES - fade_out:
            g *= (NUM_SAMPLES - i) / fade_out
        l_val = max(-1.0, min(1.0, left[i] * g))
        r_val = max(-1.0, min(1.0, right[i] * g))
        frames += struct.pack('<hh', int(l_val * 32767), int(r_val * 32767))

    with wave.open(out_path, 'wb') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(frames)


if __name__ == '__main__':
    render(sys.argv[1])
