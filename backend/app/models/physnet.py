"""PhysNet-style rPPG model + losses + HR-from-waveform.

Input  : video clip (B, 3, T, H, W) in [0,1]
Output : rPPG waveform (B, T)   -- spatial dims pooled away, temporal length kept

Trained with negative-Pearson loss against the ground-truth PPG waveform
(SCAMPS d_ppg, resampled+z-normalized to T). HR = FFT peak of the predicted
waveform. Replaces the failed HR-bin classifier (see notes/POSTMORTEM_rppg_3dconv.md).
"""
from __future__ import annotations
import logging
import numpy as np

logger = logging.getLogger("pulseguard.physnet")

try:
    import torch
    import torch.nn as nn
    TORCH_AVAILABLE = True
    TORCH_IMPORT_ERROR: str | None = None
except Exception as exc:  # pragma: no cover - environment DLL/import fallback
    torch = None  # type: ignore[assignment]
    nn = None  # type: ignore[assignment]
    TORCH_AVAILABLE = False
    TORCH_IMPORT_ERROR = str(exc)
    logger.warning("PyTorch unavailable for PhysNet model: %s", exc)


if TORCH_AVAILABLE:
    class ConvBlock3d(nn.Module):
        def __init__(self, cin, cout, k=(3, 3, 3), p=(1, 1, 1)):
            super().__init__()
            self.net = nn.Sequential(
                nn.Conv3d(cin, cout, k, stride=1, padding=p),
                nn.BatchNorm3d(cout),
                nn.ReLU(inplace=True),
            )

        def forward(self, x):
            return self.net(x)


    class PhysNet(nn.Module):
        """3D-CNN encoder that keeps the temporal axis and pools space away.

        All temporal kernels are stride 1 (no temporal downsampling) so the output
        waveform has the same length T as the input clip."""

        def __init__(self, width: int = 32):
            super().__init__()
            w = width
            self.stem = ConvBlock3d(3, w, k=(1, 5, 5), p=(0, 2, 2))
            self.pool_s1 = nn.MaxPool3d((1, 2, 2))
            self.b1 = ConvBlock3d(w, 2 * w)
            self.b2 = ConvBlock3d(2 * w, 2 * w)
            self.pool_s2 = nn.MaxPool3d((1, 2, 2))
            self.b3 = ConvBlock3d(2 * w, 4 * w)
            self.b4 = ConvBlock3d(4 * w, 4 * w)
            self.pool_s3 = nn.MaxPool3d((1, 2, 2))
            self.b5 = ConvBlock3d(4 * w, 4 * w)
            self.b6 = ConvBlock3d(4 * w, 4 * w)
            self.spatial = nn.AdaptiveAvgPool3d((None, 1, 1))   # (B,C,T,1,1)
            self.head = nn.Conv3d(4 * w, 1, kernel_size=1)

        def forward(self, x: torch.Tensor) -> torch.Tensor:     # (B,3,T,H,W)
            x = self.pool_s1(self.stem(x))
            x = self.pool_s2(self.b2(self.b1(x)))
            x = self.pool_s3(self.b4(self.b3(x)))
            x = self.b6(self.b5(x))
            x = self.spatial(x)                                 # (B,C,T,1,1)
            x = self.head(x)                                    # (B,1,T,1,1)
            return x[:, 0, :, 0, 0]                             # (B,T)


    def neg_pearson_loss(pred: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
        """1 - Pearson r between predicted and GT waveform, averaged over the batch."""
        p = pred - pred.mean(dim=1, keepdim=True)
        t = target - target.mean(dim=1, keepdim=True)
        num = (p * t).sum(dim=1)
        den = torch.sqrt((p * p).sum(dim=1) * (t * t).sum(dim=1) + 1e-8)
        return (1.0 - num / den).mean()
else:
    import io
    import pickle
    import zipfile
    from collections import OrderedDict

    _STORAGE_DTYPE_MAP = {
        "FloatStorage": np.float32,
        "DoubleStorage": np.float64,
        "HalfStorage": np.float16,
        "LongStorage": np.int64,
        "IntStorage": np.int32,
        "ShortStorage": np.int16,
        "CharStorage": np.int8,
        "ByteStorage": np.uint8,
        "BoolStorage": np.bool_,
    }

    class _NumpyStorageRef:
        def __init__(self, dtype, key: str, numel: int):
            self.dtype = dtype
            self.key = key
            self.numel = int(numel)

    def _rebuild_tensor_v2(storage_ref, storage_offset, size, stride, requires_grad, backward_hooks, metadata=None):
        return (storage_ref, int(storage_offset), tuple(int(s) for s in size), tuple(int(s) for s in stride))

    class _SafeTorchZipUnpickler(pickle.Unpickler):
        def find_class(self, module, name):
            if module == "collections" and name == "OrderedDict":
                return OrderedDict
            if module == "torch._utils" and name == "_rebuild_tensor_v2":
                return _rebuild_tensor_v2
            if module == "torch" and name in _STORAGE_DTYPE_MAP:
                return name
            raise pickle.UnpicklingError(f"Unsupported global in checkpoint: {module}.{name}")

        def persistent_load(self, pid):
            if not isinstance(pid, tuple) or len(pid) < 5 or pid[0] != "storage":
                raise pickle.UnpicklingError(f"Unsupported persistent_load pid: {pid!r}")
            storage_type, key, _location, numel = pid[1], pid[2], pid[3], pid[4]
            type_name = storage_type if isinstance(storage_type, str) else getattr(storage_type, "__name__", "")
            dtype = _STORAGE_DTYPE_MAP.get(type_name)
            if dtype is None:
                raise pickle.UnpicklingError(f"Unsupported storage type: {type_name!r}")
            return _NumpyStorageRef(dtype, str(key), int(numel))

    def load_torch_checkpoint_numpy(checkpoint_path: str) -> dict:
        """Load a PyTorch zip checkpoint (.pth/.pt) directly into NumPy arrays without importing torch."""
        with zipfile.ZipFile(checkpoint_path, "r") as zf:
            names = zf.namelist()
            pkl_names = [n for n in names if n.endswith("/data.pkl") or n == "data.pkl"]
            if not pkl_names:
                raise ValueError(f"No data.pkl found inside checkpoint archive: {checkpoint_path}")
            pkl_name = pkl_names[0]
            prefix = pkl_name[: -len("data.pkl")]
            obj = _SafeTorchZipUnpickler(io.BytesIO(zf.read(pkl_name))).load()

            def _materialize(node):
                if (
                    isinstance(node, tuple)
                    and len(node) == 4
                    and isinstance(node[0], _NumpyStorageRef)
                ):
                    ref, offset, size, stride = node
                    raw = zf.read(f"{prefix}data/{ref.key}")
                    arr = np.frombuffer(raw, dtype=ref.dtype)
                    itemsize = arr.dtype.itemsize
                    if not size:
                        return arr[offset].copy()
                    # Respect offset & arbitrary PyTorch strides (supports contiguous and transposed tensors)
                    byte_offset = offset * itemsize
                    byte_strides = tuple(st * itemsize for st in stride)
                    return np.ndarray(
                        shape=size,
                        dtype=ref.dtype,
                        buffer=raw,
                        offset=byte_offset,
                        strides=byte_strides,
                    ).copy()
                if isinstance(node, OrderedDict):
                    return OrderedDict((k, _materialize(v)) for k, v in node.items())
                if isinstance(node, dict):
                    return {k: _materialize(v) for k, v in node.items()}
                return node

            return _materialize(obj)

    def _fuse_conv3d_bn(state_dict: dict, block_name: str, eps: float = 1e-5) -> tuple[np.ndarray, np.ndarray]:
        w = np.asarray(state_dict[f"{block_name}.net.0.weight"], dtype=np.float32)  # (C_out, C_in, kt, kh, kw)
        b = np.asarray(state_dict[f"{block_name}.net.0.bias"], dtype=np.float32)
        gamma = np.asarray(state_dict[f"{block_name}.net.1.weight"], dtype=np.float32)
        beta = np.asarray(state_dict[f"{block_name}.net.1.bias"], dtype=np.float32)
        mean = np.asarray(state_dict[f"{block_name}.net.1.running_mean"], dtype=np.float32)
        var = np.asarray(state_dict[f"{block_name}.net.1.running_var"], dtype=np.float32)
        scale = gamma / np.sqrt(var + eps)
        w_fused = w * scale[:, None, None, None, None]
        # Pre-transpose for THWC im2col: (kt, kh, kw, C_in, C_out) -> (kt*kh*kw*C_in, C_out)
        w_thwc = np.ascontiguousarray(
            np.transpose(w_fused, (2, 3, 4, 1, 0)).reshape(-1, w_fused.shape[0]),
            dtype=np.float32,
        )
        b_fused = np.ascontiguousarray((b - mean) * scale + beta, dtype=np.float32)
        return w_thwc, b_fused

    def _conv3d_relu_thwc(
        x: np.ndarray,
        w_mat: np.ndarray,
        b: np.ndarray,
        kt: int,
        kh: int,
        kw: int,
        pt: int,
        ph: int,
        pw: int,
        chunk_t: int = 16,
    ) -> np.ndarray:
        """Fast channels-last THWC Conv3d (stride=1) + ReLU via chunked im2col + BLAS SGEMM."""
        # x: (T, H, W, C_in), w_mat: (kt*kh*kw*C_in, C_out)
        t_len, h_in, w_in, c_in = x.shape
        c_out = w_mat.shape[1]
        out = np.empty((t_len, h_in, w_in, c_out), dtype=np.float32)

        for t0 in range(0, t_len, chunk_t):
            t1 = min(t_len, t0 + chunk_t)
            ct = t1 - t0
            src_t0 = max(0, t0 - pt)
            src_t1 = min(t_len, t1 + pt)
            pad_left = max(0, pt - t0)
            pad_right = max(0, (t1 + pt) - t_len)
            sub = x[src_t0:src_t1]
            if pad_left or pad_right or ph or pw:
                sub = np.pad(
                    sub,
                    ((pad_left, pad_right), (ph, ph), (pw, pw), (0, 0)),
                    mode="constant",
                )
            col = np.empty((ct, h_in, w_in, kt, kh, kw, c_in), dtype=np.float32)
            for dt in range(kt):
                for dy in range(kh):
                    for dx in range(kw):
                        col[:, :, :, dt, dy, dx, :] = sub[dt : dt + ct, dy : dy + h_in, dx : dx + w_in, :]
            res = col.reshape(ct * h_in * w_in, kt * kh * kw * c_in) @ w_mat
            res += b
            np.maximum(res, 0.0, out=res)
            out[t0:t1] = res.reshape(ct, h_in, w_in, c_out)
        return out

    def _maxpool_spatial_2x2_thwc(x: np.ndarray) -> np.ndarray:
        """MaxPool3d with kernel/stride (1, 2, 2) on (T, H, W, C)."""
        t, h, w, c = x.shape
        h2, w2 = h // 2, w // 2
        return x[:, : h2 * 2, : w2 * 2, :].reshape(t, h2, 2, w2, 2, c).max(axis=(2, 4))

    class ConvBlock3d:  # type: ignore[no-redef]
        def __init__(self, *args, **kwargs):
            raise RuntimeError(f"PyTorch unavailable: {TORCH_IMPORT_ERROR}")


    class PhysNet:  # type: ignore[no-redef]
        """Pure-NumPy PhysNet inference engine (THWC layout, BatchNorm folded into Conv3d)."""

        def __init__(self, width: int = 32):
            self.width = int(width)
            self._blocks: dict[str, tuple[np.ndarray, np.ndarray, int, int, int, int, int, int]] = {}
            self._head_w: np.ndarray | None = None
            self._head_b: np.ndarray | None = None

        def load_state_dict_numpy(self, state_dict: dict) -> None:
            specs = [
                ("stem", 1, 5, 5, 0, 2, 2),
                ("b1", 3, 3, 3, 1, 1, 1),
                ("b2", 3, 3, 3, 1, 1, 1),
                ("b3", 3, 3, 3, 1, 1, 1),
                ("b4", 3, 3, 3, 1, 1, 1),
                ("b5", 3, 3, 3, 1, 1, 1),
                ("b6", 3, 3, 3, 1, 1, 1),
            ]
            blocks = {}
            for name, kt, kh, kw, pt, ph, pw in specs:
                wf, bf = _fuse_conv3d_bn(state_dict, name)
                blocks[name] = (wf, bf, kt, kh, kw, pt, ph, pw)
            self._blocks = blocks
            hw = np.asarray(state_dict["head.weight"], dtype=np.float32)  # (1, C, 1, 1, 1)
            hb = np.asarray(state_dict["head.bias"], dtype=np.float32)    # (1,)
            self._head_w = np.ascontiguousarray(hw.reshape(-1), dtype=np.float32)
            self._head_b = float(hb.reshape(-1)[0])

        def forward_numpy(self, x: np.ndarray) -> np.ndarray:
            """Run forward pass on float32 clip (B, 3, T, H, W) -> (B, T)."""
            if self._head_w is None or not self._blocks:
                raise RuntimeError("PhysNet NumPy weights are not loaded.")
            arr = np.asarray(x, dtype=np.float32)
            outputs = []
            for b_idx in range(arr.shape[0]):
                # Convert once from (3, T, H, W) -> contiguous (T, H, W, 3)
                cur = np.ascontiguousarray(np.transpose(arr[b_idx], (1, 2, 3, 0)), dtype=np.float32)
                cur = _maxpool_spatial_2x2_thwc(_conv3d_relu_thwc(cur, *self._blocks["stem"], chunk_t=16))
                cur = _conv3d_relu_thwc(cur, *self._blocks["b1"], chunk_t=16)
                cur = _maxpool_spatial_2x2_thwc(_conv3d_relu_thwc(cur, *self._blocks["b2"], chunk_t=16))
                cur = _conv3d_relu_thwc(cur, *self._blocks["b3"], chunk_t=32)
                cur = _maxpool_spatial_2x2_thwc(_conv3d_relu_thwc(cur, *self._blocks["b4"], chunk_t=32))
                cur = _conv3d_relu_thwc(cur, *self._blocks["b5"], chunk_t=64)
                cur = _conv3d_relu_thwc(cur, *self._blocks["b6"], chunk_t=64)
                # AdaptiveAvgPool3d((None, 1, 1)) -> (T, C)
                pooled = cur.mean(axis=(1, 2))
                wave = pooled @ self._head_w + self._head_b  # (T,)
                outputs.append(wave.astype(np.float32))
            return np.stack(outputs, axis=0)


    def neg_pearson_loss(*args, **kwargs):  # type: ignore[no-redef]
        raise RuntimeError(f"PyTorch unavailable: {TORCH_IMPORT_ERROR}")


def hr_from_wave(wave: np.ndarray, fs: float,
                 lo_hz: float = 0.7, hi_hz: float = 3.0, n_fft: int = 2048) -> float:
    """HR (bpm) = peak of the power spectrum in the physiological band.
    fs = effective sampling rate of the waveform (clip_frames / clip_seconds).
    n_fft = zero-padding size for smooth high-resolution frequency interpolation."""
    w = np.asarray(wave, dtype=np.float64)
    w = w - w.mean()
    n = len(w)
    if n < 4:
        return float("nan")
    n_pts = max(n, n_fft)
    freqs = np.fft.rfftfreq(n_pts, d=1.0 / fs)
    ps = np.abs(np.fft.rfft(w * np.hanning(n), n=n_pts)) ** 2
    band = (freqs >= lo_hz) & (freqs <= hi_hz)
    if not band.any():
        return float("nan")
    peak = freqs[band][int(np.argmax(ps[band]))]
    return float(peak * 60.0)
