"""
Second-by-Second 0-100 Video Retention Curve & Hook/Pacing/Audio Scorer.

Permissive Reference Attribution:
Multimodal hook, audio energy (0.65), visual cut/motion (0.35), and dead-air decay scoring
heuristics adapted with reference to AI-Content-Studio (MIT License).
"""

from __future__ import annotations

import math

from intel_media.models import RetentionPoint


def _clamp_pct(value: float) -> float:
    if math.isnan(value) or math.isinf(value):
        return 0.0
    return round(max(0.0, min(100.0, value)), 2)


def _sample_at(series: list[float], idx: int) -> float:
    if not series:
        return 0.0
    clamped_idx = max(0, min(len(series) - 1, idx))
    val = float(series[clamped_idx])
    if math.isnan(val) or math.isinf(val):
        return 0.0
    return max(0.0, min(1.0, val))


def _pacing_bonus(words_per_sec: float) -> float:
    wps = max(0.0, float(words_per_sec))
    if wps <= 0.05:
        return -8.0
    # Sweet spot for short-form spoken hooks is ~2.2 to 3.4 words/sec
    if 1.8 <= wps <= 3.8:
        return 10.0 - abs(wps - 2.8) * 3.0
    if wps < 1.8:
        return (wps / 1.8) * 6.0 - 4.0
    return max(-6.0, 6.0 - (wps - 3.8) * 3.0)


def compute_retention_curve(
    duration_sec: float,
    audio_rms: list[float],
    visual_motion: list[float],
    face_hook_ratio: float,
    words_per_sec: float,
) -> tuple[list[RetentionPoint], float]:
    """Predict second-by-second viewer retention [0.0, 100.0] and aggregate overall score."""
    num_seconds = max(1, int(math.ceil(max(0.5, float(duration_sec)))))
    hook_face = max(0.0, min(1.0, float(face_hook_ratio)))

    early_window = min(3, num_seconds)
    early_energy = sum(
        0.65 * _sample_at(audio_rms, i) + 0.35 * _sample_at(visual_motion, i)
        for i in range(early_window)
    ) / max(1, early_window)

    hook_strength = 0.55 * early_energy + 0.45 * hook_face
    pacing_adj = _pacing_bonus(words_per_sec)

    # Initial second-0 retention ceiling anchored by first-3-second hook strength
    current = 52.0 + 40.0 * hook_strength + pacing_adj
    points: list[RetentionPoint] = []
    dead_air_streak = 0

    for sec in range(num_seconds):
        rms = _sample_at(audio_rms, sec)
        motion = _sample_at(visual_motion, sec)
        multimodal_energy = 0.65 * rms + 0.35 * motion

        if sec == 0:
            val = current + (multimodal_energy - 0.4) * 8.0
        else:
            if rms < 0.05 and motion < 0.05:
                dead_air_streak += 1
                decay = 5.5 + 2.5 * min(dead_air_streak, 4)
            else:
                dead_air_streak = 0
                # Strong audio + motion slows natural short-form drop-off
                decay = max(0.6, 4.2 - 3.4 * multimodal_energy)
            val = current - decay + ( hook_face * 0.6 if sec < 3 else 0.0 )

        current = _clamp_pct(val)
        points.append(RetentionPoint(second=sec, retention_pct=current))

    mean_retention = sum(p.retention_pct for p in points) / len(points)
    hook_avg = sum(p.retention_pct for p in points[: min(3, len(points))]) / min(3, len(points))
    overall = _clamp_pct(0.55 * mean_retention + 0.45 * hook_avg)
    return points, overall
