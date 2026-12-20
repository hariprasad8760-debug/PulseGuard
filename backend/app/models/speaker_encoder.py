"""Pure-PyTorch Resemblyzer GE2E Speaker Verification Encoder.

Loads pre-trained Apache-2.0 Resemblyzer GE2E weights from
`backend/app/models/speaker_resemblyzer.safetensors` using only torch, numpy,
and safetensors (zero torchaudio/librosa/C-extension dependencies).
"""
import logging
import math
import os
from typing import Any, Dict, Optional, Tuple

import numpy as np

logger = logging.getLogger("pulseguard.speaker_encoder")

try:
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
    from safetensors.torch import load_file
    TORCH_AVAILABLE = True
    TORCH_IMPORT_ERROR: Optional[str] = None
except Exception as exc:  # pragma: no cover - environment DLL/import fallback
    torch = None  # type: ignore[assignment]
    nn = None  # type: ignore[assignment]
    F = None  # type: ignore[assignment]
    load_file = None  # type: ignore[assignment]
    TORCH_AVAILABLE = False
    TORCH_IMPORT_ERROR = str(exc)
    logger.warning("PyTorch unavailable for speaker encoder: %s", exc)

TARGET_SAMPLE_RATE = 16000
PARTIAL_FRAMES = 160
PARTIAL_STEP_FRAMES = round((TARGET_SAMPLE_RATE / 1.3) / 160)  # 77 frames (~0.77s hop)
MIN_COVERAGE = 0.75

DEFAULT_WEIGHTS_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "speaker_resemblyzer.safetensors",
)


def resample_audio_16k(waveform: np.ndarray, orig_sr: int) -> np.ndarray:
    """Anti-aliased float32 resampling to 16 kHz in pure NumPy / PyTorch."""
    wav = np.asarray(waveform, dtype=np.float32).reshape(-1)
    if wav.size == 0 or orig_sr <= 0:
        return np.zeros(0, dtype=np.float32)
    if orig_sr == TARGET_SAMPLE_RATE:
        return wav

    # Lowpass anti-aliasing FIR filter when downsampling
    if orig_sr > TARGET_SAMPLE_RATE:
        cutoff = 0.45 * (TARGET_SAMPLE_RATE / float(orig_sr))
        taps = 61
        n = np.arange(taps, dtype=np.float32) - (taps - 1) / 2.0
        h = np.sinc(2.0 * cutoff * n) * np.hann_window(taps) if hasattr(np, "hann_window") else (
            np.sinc(2.0 * cutoff * n) * np.hanning(taps).astype(np.float32)
        )
        h = (h / np.sum(h)).astype(np.float32)
        wav = np.convolve(wav, h, mode="same").astype(np.float32)

    out_len = max(1, int(round(wav.size * TARGET_SAMPLE_RATE / float(orig_sr))))
    if TORCH_AVAILABLE:
        t_tensor = torch.from_numpy(wav).view(1, 1, -1)
        resampled = F.interpolate(t_tensor, size=out_len, mode="linear", align_corners=False)
        return resampled.view(-1).cpu().numpy()
    orig_x = np.linspace(0.0, 1.0, wav.size, dtype=np.float64)
    target_x = np.linspace(0.0, 1.0, out_len, dtype=np.float64)
    return np.interp(target_x, orig_x, wav).astype(np.float32)


def extract_speech_segments_and_quality(
    wav_16k: np.ndarray,
    sr: int = TARGET_SAMPLE_RATE,
) -> Dict[str, Any]:
    """Analyze frame-level SNR, clipping, speech activity mask, F0 pitch, and spectral brightness."""
    if wav_16k.size < int(0.2 * sr):
        return {
            "active_waveform": np.zeros(0, dtype=np.float32),
            "total_seconds": round(wav_16k.size / float(sr), 3),
            "active_speech_seconds": 0.0,
            "speech_ratio": 0.0,
            "snr_db": 0.0,
            "clipping_ratio": 0.0,
            "rms_level": 0.0,
            "estimated_pitch_hz": None,
            "spectral_centroid_hz": None,
        }

    # Remove DC offset
    wav = wav_16k - float(np.mean(wav_16k))
    rms_all = float(np.sqrt(np.mean(np.square(wav))))
    clipping_ratio = float(np.mean(np.abs(wav) >= 0.98))

    frame_len = int(0.020 * sr)  # 20ms = 320 samples
    hop_len = int(0.010 * sr)    # 10ms = 160 samples
    n_frames = max(1, 1 + (wav.size - frame_len) // hop_len)

    frame_rms = np.zeros(n_frames, dtype=np.float32)
    voice_band_ratio = np.zeros(n_frames, dtype=np.float32)
    frame_centroids: list[float] = []
    frame_pitches: list[float] = []

    win = np.hanning(frame_len).astype(np.float32)
    freqs = np.fft.rfftfreq(frame_len, d=1.0 / sr)
    voice_band = (freqs >= 120.0) & (freqs <= 3800.0)
    full_band = freqs >= 60.0

    min_lag = max(1, int(sr / 360.0))  # ~44 samples (360 Hz)
    max_lag = max(min_lag + 2, int(sr / 70.0))  # ~228 samples (70 Hz)

    for i in range(n_frames):
        s = i * hop_len
        seg = wav[s : s + frame_len]
        if seg.size < frame_len:
            seg = np.pad(seg, (0, frame_len - seg.size))
        e = float(np.sqrt(np.mean(np.square(seg))))
        frame_rms[i] = e
        if e > 1e-4:
            spec = np.abs(np.fft.rfft(seg * win)) + 1e-12
            pwr = np.square(spec)
            tot_p = float(np.sum(pwr[full_band]))
            if tot_p > 1e-12:
                voice_band_ratio[i] = float(np.sum(pwr[voice_band])) / tot_p
                frame_centroids.append(float(np.sum(freqs * spec) / np.sum(spec)))

    noise_floor = float(np.percentile(frame_rms, 20))
    speech_energy_ref = float(np.percentile(frame_rms, 85))
    snr_db = float(20.0 * np.log10((speech_energy_ref + 1e-7) / (max(noise_floor, 1e-6))))

    thresh = max(0.006, noise_floor * 2.1)
    speech_mask = (frame_rms > thresh) & (voice_band_ratio >= 0.35)

    # Dilate speech mask slightly (+-30ms hangover) to retain soft phoneme transitions
    dilated_mask = speech_mask.copy()
    for offset in range(-3, 4):
        if offset != 0:
            shifted = np.roll(speech_mask, offset)
            if offset > 0:
                shifted[:offset] = False
            else:
                shifted[offset:] = False
            dilated_mask |= shifted

    # Estimate fundamental pitch (F0 Hz) on active speech slices
    ac_win_len = int(0.040 * sr)  # 40ms for stable 70Hz correlation
    for i in range(0, n_frames, 2):
        if not speech_mask[i]:
            continue
        s = i * hop_len
        if s + ac_win_len > wav.size:
            continue
        wseg = wav[s : s + ac_win_len]
        wseg = wseg - float(np.mean(wseg))
        norm = float(np.sum(wseg * wseg))
        if norm < 1e-5:
            continue
        ac = np.correlate(wseg, wseg, mode="full")[ac_win_len - 1 :] / norm
        search = ac[min_lag : min(max_lag, ac.size)]
        if search.size > 0:
            best_idx = int(np.argmax(search))
            if float(search[best_idx]) >= 0.38:
                frame_pitches.append(float(sr) / float(min_lag + best_idx))

    sample_mask = np.zeros(wav.size, dtype=bool)
    for i, is_active in enumerate(dilated_mask):
        if is_active:
            s = i * hop_len
            sample_mask[s : min(wav.size, s + frame_len)] = True

    active_waveform = wav[sample_mask].astype(np.float32)
    speech_ratio = float(np.mean(dilated_mask)) if n_frames > 0 else 0.0

    return {
        "active_waveform": active_waveform,
        "total_seconds": round(wav.size / float(sr), 3),
        "active_speech_seconds": round(active_waveform.size / float(sr), 3),
        "speech_ratio": round(speech_ratio, 3),
        "snr_db": round(max(0.0, snr_db), 2),
        "clipping_ratio": round(clipping_ratio, 4),
        "rms_level": round(rms_all, 5),
        "estimated_pitch_hz": round(float(np.median(frame_pitches)), 1) if frame_pitches else None,
        "spectral_centroid_hz": round(float(np.median(frame_centroids)), 1) if frame_centroids else None,
    }


if TORCH_AVAILABLE:
    class _MelFrontend(nn.Module):
        def __init__(self):
            super().__init__()
            self.register_buffer("window", torch.hann_window(400))
            self.register_buffer("mel_filters", torch.zeros(40, 201))

        def forward(self, waveform: torch.Tensor) -> torch.Tensor:
            spectrum = torch.stft(
                waveform,
                n_fft=400,
                hop_length=160,
                win_length=400,
                window=self.window,
                center=True,
                pad_mode="constant",
                return_complex=True,
            )
            return torch.matmul(self.mel_filters, spectrum.abs().square()).transpose(0, 1)


    class ResemblyzerVoiceEncoder(nn.Module):
        """Pure-PyTorch GE2E Speaker Verification Network (256-dim normalized embedding)."""

        def __init__(self, weights_path: Optional[str] = None):
            super().__init__()
            self.weights_path = weights_path or DEFAULT_WEIGHTS_PATH
            self.mel_frontend = _MelFrontend()
            self.lstm = nn.LSTM(40, 256, 3, batch_first=True, dropout=0.0)
            self.linear = nn.Linear(256, 256)
            self.is_loaded: bool = False
            self.status: str = "uninitialized"

        def load_weights(self) -> bool:
            if self.is_loaded:
                return True
            if not os.path.exists(self.weights_path):
                logger.error("Speaker verification weights not found at: %s", self.weights_path)
                self.status = "model_missing"
                return False
            try:
                state_dict = load_file(self.weights_path, device="cpu")
                # Load mel_frontend, lstm, linear cleanly while ignoring optional VAD buffers
                self.load_state_dict(state_dict, strict=False)
                self.eval()
                self.is_loaded = True
                self.status = "ready"
                logger.info("Resemblyzer GE2E speaker encoder loaded from %s", self.weights_path)
                return True
            except Exception as exc:
                logger.exception("Failed loading speaker verification weights: %s", exc)
                self.status = "error"
                self.is_loaded = False
                return False

        @staticmethod
        def _normalize_volume(waveform: torch.Tensor) -> torch.Tensor:
            rms = waveform.square().mean().sqrt()
            target = waveform.new_tensor(10 ** (-30 / 20))
            gain = target / rms.clamp_min(1e-9)
            return torch.where(rms > 0, waveform * torch.maximum(gain, waveform.new_tensor(1.0)), waveform)

        def _partial_mels(self, waveform: torch.Tensor) -> torch.Tensor:
            samples_per_frame = 160
            n_samples = waveform.shape[-1]
            n_frames = math.ceil((n_samples + 1) / samples_per_frame)
            steps = max(1, n_frames - PARTIAL_FRAMES + PARTIAL_STEP_FRAMES + 1)
            starts = list(range(0, steps, PARTIAL_STEP_FRAMES))
            coverage = (n_samples - starts[-1] * samples_per_frame) / float(PARTIAL_FRAMES * samples_per_frame)
            if coverage < MIN_COVERAGE and len(starts) > 1:
                starts.pop()
            maximum = (starts[-1] + PARTIAL_FRAMES) * samples_per_frame
            waveform = F.pad(waveform, (0, max(0, maximum - n_samples)))
            mel = self.mel_frontend(waveform)
            return mel.unfold(0, PARTIAL_FRAMES, PARTIAL_STEP_FRAMES)[: len(starts)].transpose(1, 2)

        @torch.inference_mode()
        def embed_active_speech(self, active_wav_16k: np.ndarray) -> Optional[np.ndarray]:
            """Compute L2-normalized 256-dim speaker embedding from 16 kHz voiced waveform."""
            if not self.is_loaded and not self.load_weights():
                return None
            if active_wav_16k.size < 1600:
                return None

            wav_t = torch.from_numpy(np.asarray(active_wav_16k, dtype=np.float32))
            wav_t = self._normalize_volume(wav_t)
            partials = self._partial_mels(wav_t)
            if partials.shape[0] == 0:
                return None

            _, (hidden, _) = self.lstm(partials)
            raw = F.relu(self.linear(hidden[-1]))
            part_embs = F.normalize(raw, dim=1)
            mean_emb = F.normalize(part_embs.mean(dim=0, keepdim=True), dim=1)
            return mean_emb.squeeze(0).cpu().numpy().astype(np.float32)
else:
    class ResemblyzerVoiceEncoder:  # type: ignore[no-redef]
        """Pure-NumPy Resemblyzer GE2E fallback used when PyTorch is unavailable."""

        def __init__(self, weights_path: Optional[str] = None):
            self.weights_path = weights_path or DEFAULT_WEIGHTS_PATH
            self.is_loaded: bool = False
            self.status: str = "uninitialized"
            self._window: Optional[np.ndarray] = None
            self._mel_filters: Optional[np.ndarray] = None
            self._lstm: dict = {}
            self._linear_weight: Optional[np.ndarray] = None
            self._linear_bias: Optional[np.ndarray] = None

        @staticmethod
        def _sigmoid(x: np.ndarray) -> np.ndarray:
            clipped = np.clip(x, -60.0, 60.0)
            return (1.0 / (1.0 + np.exp(-clipped))).astype(np.float32)

        @staticmethod
        def _normalize_volume(wav: np.ndarray) -> np.ndarray:
            rms = float(np.sqrt(np.mean(wav ** 2))) if wav.size else 0.0
            if rms > 0.0:
                target = 10.0 ** (-30.0 / 20.0)
                gain = target / max(rms, 1e-9)
                if gain > 1.0:
                    return (wav * gain).astype(np.float32)
            return wav.astype(np.float32)

        def load_weights(self) -> bool:
            if self.is_loaded:
                return True
            import os

            if not os.path.exists(self.weights_path):
                self.status = "missing_weights"
                self.is_loaded = False
                return False

            try:
                from safetensors.numpy import load_file as load_file_np

                tensors = load_file_np(self.weights_path)
                self._window = np.asarray(tensors["mel_frontend.window"], dtype=np.float32)
                self._mel_filters = np.asarray(tensors["mel_frontend.mel_filters"], dtype=np.float32)
                self._linear_weight = np.asarray(tensors["linear.weight"], dtype=np.float32)
                self._linear_bias = np.asarray(tensors["linear.bias"], dtype=np.float32)
                lstm_tensors = {}
                for layer_idx in range(3):
                    for key in (
                        f"weight_ih_l{layer_idx}",
                        f"weight_hh_l{layer_idx}",
                        f"bias_ih_l{layer_idx}",
                        f"bias_hh_l{layer_idx}",
                    ):
                        lstm_tensors[key] = np.asarray(tensors[f"lstm.{key}"], dtype=np.float32)
                self._lstm = lstm_tensors
                self.is_loaded = True
                self.status = "ready"
                return True
            except Exception:
                self.status = "unavailable"
                self.is_loaded = False
                return False

        def embed_active_speech(self, active_wav_16k: np.ndarray) -> Optional[np.ndarray]:
            if not self.is_loaded and not self.load_weights():
                return None

            wav = np.asarray(active_wav_16k, dtype=np.float32).reshape(-1)
            if wav.size == 0:
                return None

            wav = self._normalize_volume(wav)

            n_fft = 400
            hop = 160
            pad = n_fft // 2
            padded = np.pad(wav, (pad, pad), mode="constant")
            num_frames = (padded.shape[0] - n_fft) // hop + 1
            if num_frames <= 0:
                return None

            frame_idx = np.arange(n_fft)[None, :] + (np.arange(num_frames) * hop)[:, None]
            frames = padded[frame_idx] * self._window[None, :]
            spec = np.fft.rfft(frames, n=n_fft, axis=1)
            power = (spec.real ** 2 + spec.imag ** 2).astype(np.float32)
            mel = (power @ self._mel_filters.T).astype(np.float32)

            partial_frames = 160
            step_frames = 77
            min_coverage = 0.75
            n_frames = mel.shape[0]
            starts = list(range(0, max(1, n_frames - partial_frames + 1), step_frames))
            if n_frames > partial_frames and starts:
                next_start = starts[-1] + step_frames
                if next_start < n_frames and (n_frames - next_start) >= int(partial_frames * min_coverage):
                    starts.append(next_start)

            partials = []
            for start in starts:
                chunk = mel[start : start + partial_frames]
                if chunk.shape[0] < partial_frames:
                    chunk = np.pad(
                        chunk,
                        ((0, partial_frames - chunk.shape[0]), (0, 0)),
                        mode="constant",
                    )
                partials.append(chunk)

            if not partials:
                return None

            x = np.stack(partials, axis=0).astype(np.float32)
            hidden_size = 256
            last_h: Optional[np.ndarray] = None
            for layer_idx in range(3):
                w_ih = self._lstm[f"weight_ih_l{layer_idx}"]
                w_hh = self._lstm[f"weight_hh_l{layer_idx}"]
                b_total = self._lstm[f"bias_ih_l{layer_idx}"] + self._lstm[f"bias_hh_l{layer_idx}"]
                bsz, seq_len, _ = x.shape
                x_proj = x @ w_ih.T + b_total
                h = np.zeros((bsz, hidden_size), dtype=np.float32)
                c = np.zeros((bsz, hidden_size), dtype=np.float32)
                h_seq = np.empty((bsz, seq_len, hidden_size), dtype=np.float32)
                for t in range(seq_len):
                    gates = x_proj[:, t, :] + h @ w_hh.T
                    i_gate = self._sigmoid(gates[:, :hidden_size])
                    f_gate = self._sigmoid(gates[:, hidden_size : 2 * hidden_size])
                    g_gate = np.tanh(gates[:, 2 * hidden_size : 3 * hidden_size])
                    o_gate = self._sigmoid(gates[:, 3 * hidden_size :])
                    c = f_gate * c + i_gate * g_gate
                    h = o_gate * np.tanh(c)
                    h_seq[:, t, :] = h
                x = h_seq
                last_h = h

            if last_h is None:
                return None

            raw = np.maximum(0.0, last_h @ self._linear_weight.T + self._linear_bias)
            norms = np.linalg.norm(raw, axis=1, keepdims=True)
            partial_embeds = raw / np.maximum(norms, 1e-12)
            mean_embed = np.mean(partial_embeds, axis=0)
            final_norm = max(float(np.linalg.norm(mean_embed)), 1e-12)
            return (mean_embed / final_norm).astype(np.float32)


speaker_encoder = ResemblyzerVoiceEncoder()
