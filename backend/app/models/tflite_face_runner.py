"""Native PyTorch runner for pretrained TFLite models bundled inside MediaPipe `face_landmarker.task`.

Used cleanly as a runtime fallback when the host OS blocks MediaPipe's native C DLL
(e.g., Windows Application Control `WinError 4551`). Executes the exact pretrained weights
from `face_detector.tflite` (BlazeFace) and `face_landmarks_detector.tflite` (478-point FaceMesh)
directly on PyTorch CPU without modifying system security policies or fabricating predictions.
"""
from __future__ import annotations

import logging
import math
import struct
import zipfile
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

logger = logging.getLogger("pulseguard.tflite_face")

try:
    import torch
    import torch.nn.functional as F

    _TORCH_OK = True
except Exception as exc:  # pragma: no cover
    torch = None  # type: ignore[assignment]
    F = None  # type: ignore[assignment]
    _TORCH_OK = False
    logger.warning("PyTorch unavailable for TFLite face runner fallback: %s", exc)


_DTYPE_MAP = {
    0: np.float32,
    1: np.float16,
    2: np.int32,
    3: np.uint8,
    4: np.int64,
    9: np.int8,
}

# TFLite BuiltinOperator numeric IDs used in face_detector & face_landmarks_detector
_OP_ADD = 0
_OP_CONCAT = 2
_OP_CONV_2D = 3
_OP_DEPTHWISE_CONV_2D = 4
_OP_DEQUANTIZE = 6
_OP_LOGISTIC = 14
_OP_MAX_POOL_2D = 17
_OP_RELU = 19
_OP_RESHAPE = 22
_OP_PAD = 34
_OP_PRELU = 54


def _u32(b: bytes, o: int) -> int:
    return struct.unpack_from("<I", b, o)[0]


def _i32(b: bytes, o: int) -> int:
    return struct.unpack_from("<i", b, o)[0]


def _u16(b: bytes, o: int) -> int:
    return struct.unpack_from("<H", b, o)[0]


def _table_field(b: bytes, tbl: int, idx: int) -> int:
    vtable = tbl - _i32(b, tbl)
    vlen = _u16(b, vtable)
    off = 4 + idx * 2
    if off >= vlen:
        return 0
    foff = _u16(b, vtable + off)
    return (tbl + foff) if foff else 0


def _deref(b: bytes, pos: int) -> int:
    return pos + _u32(b, pos)


def _read_int_vec(b: bytes, fp: int) -> List[int]:
    if not fp:
        return []
    vp = _deref(b, fp)
    count = _u32(b, vp)
    return [_i32(b, vp + 4 + i * 4) for i in range(count)]


def _tflite_same_pad(x: "torch.Tensor", kh: int, kw: int, sh: int, sw: int) -> "torch.Tensor":
    h, w = x.shape[2], x.shape[3]
    oh = (h + sh - 1) // sh
    ow = (w + sw - 1) // sw
    ph = max(0, (oh - 1) * sh + kh - h)
    pw = max(0, (ow - 1) * sw + kw - w)
    if ph or pw:
        x = F.pad(x, (pw // 2, pw - pw // 2, ph // 2, ph - ph // 2))
    return x


def _apply_activation(x: "torch.Tensor", act: int) -> "torch.Tensor":
    if act == 1:
        return F.relu(x)
    if act == 3:
        return torch.clamp(x, 0.0, 6.0)
    return x


@dataclass
class _CompiledOp:
    code: int
    ins: List[int]
    outs: List[int]
    opts: Dict[str, Any]


class _TFLitePyTorchGraph:
    """Compiled PyTorch executor for a single-subgraph TFLite FlatBuffer."""

    def __init__(self, tflite_bytes: bytes):
        if not _TORCH_OK:
            raise RuntimeError("PyTorch is required to run TFLite models in fallback mode.")

        b = tflite_bytes
        if len(b) < 8 or b[4:8] != b"TFL3":
            raise ValueError("Invalid TFLite FlatBuffer header.")

        root = _u32(b, 0)
        bufs_v = _deref(b, _table_field(b, root, 4))
        buffers: List[Optional[bytes]] = []
        for i in range(_u32(b, bufs_v)):
            bp = _deref(b, bufs_v + 4 + i * 4)
            dp = _table_field(b, bp, 0)
            if dp:
                dv = _deref(b, dp)
                n = _u32(b, dv)
                buffers.append(b[dv + 4 : dv + 4 + n])
            else:
                buffers.append(None)

        oc_v = _deref(b, _table_field(b, root, 1))
        opcodes: List[int] = []
        for i in range(_u32(b, oc_v)):
            el = _deref(b, oc_v + 4 + i * 4)
            f0, f3 = _table_field(b, el, 0), _table_field(b, el, 3)
            dep = b[f0] if f0 else 0
            bu = _i32(b, f3) if f3 else dep
            opcodes.append(bu if bu != 0 else dep)

        subs_v = _deref(b, _table_field(b, root, 2))
        sg = _deref(b, subs_v + 4)
        tv = _deref(b, _table_field(b, sg, 0))

        self.constants: Dict[int, torch.Tensor] = {}
        self.tensor_shapes: List[List[int]] = []
        for i in range(_u32(b, tv)):
            tp = _deref(b, tv + 4 + i * 4)
            shape = _read_int_vec(b, _table_field(b, tp, 0))
            self.tensor_shapes.append(shape)
            t_f = _table_field(b, tp, 1)
            ttype = b[t_f] if t_f else 0
            buf_f = _table_field(b, tp, 2)
            buf_idx = _u32(b, buf_f) if buf_f else 0
            if buf_idx < len(buffers) and buffers[buf_idx] is not None and shape:
                dt = _DTYPE_MAP[ttype]
                arr = np.frombuffer(buffers[buf_idx], dtype=dt).reshape(shape).copy()
                self.constants[i] = torch.from_numpy(arr)

        self.input_indices = _read_int_vec(b, _table_field(b, sg, 1))
        self.output_indices = _read_int_vec(b, _table_field(b, sg, 2))

        ops_v = _deref(b, _table_field(b, sg, 3))
        raw_ops: List[_CompiledOp] = []
        for i in range(_u32(b, ops_v)):
            op = _deref(b, ops_v + 4 + i * 4)
            oidx_f = _table_field(b, op, 0)
            code = opcodes[_u32(b, oidx_f) if oidx_f else 0]
            ins = _read_int_vec(b, _table_field(b, op, 1))
            outs = _read_int_vec(b, _table_field(b, op, 2))
            opt_f = _table_field(b, op, 4)
            opts: Dict[str, Any] = {}
            if opt_f:
                opt_t = _deref(b, opt_f)
                if code == _OP_CONV_2D:
                    f0, f1, f2, f3 = (_table_field(b, opt_t, k) for k in range(4))
                    opts = {
                        "pad": b[f0] if f0 else 0,
                        "sw": _i32(b, f1) if f1 else 1,
                        "sh": _i32(b, f2) if f2 else 1,
                        "act": b[f3] if f3 else 0,
                    }
                elif code == _OP_DEPTHWISE_CONV_2D:
                    f0, f1, f2, f3, f4 = (_table_field(b, opt_t, k) for k in range(5))
                    opts = {
                        "pad": b[f0] if f0 else 0,
                        "sw": _i32(b, f1) if f1 else 1,
                        "sh": _i32(b, f2) if f2 else 1,
                        "dm": _i32(b, f3) if f3 else 1,
                        "act": b[f4] if f4 else 0,
                    }
                elif code == _OP_MAX_POOL_2D:
                    f0, f1, f2, f3, f4, f5 = (_table_field(b, opt_t, k) for k in range(6))
                    opts = {
                        "pad": b[f0] if f0 else 0,
                        "sw": _i32(b, f1) if f1 else 1,
                        "sh": _i32(b, f2) if f2 else 1,
                        "fw": _i32(b, f3) if f3 else 2,
                        "fh": _i32(b, f4) if f4 else 2,
                        "act": b[f5] if f5 else 0,
                    }
                elif code == _OP_ADD:
                    f0 = _table_field(b, opt_t, 0)
                    opts = {"act": b[f0] if f0 else 0}
                elif code == _OP_CONCAT:
                    f0, f1 = _table_field(b, opt_t, 0), _table_field(b, opt_t, 1)
                    opts = {"axis": _i32(b, f0) if f0 else 0, "act": b[f1] if f1 else 0}
                elif code == _OP_RESHAPE:
                    opts = {"new_shape": _read_int_vec(b, _table_field(b, opt_t, 0))}
            raw_ops.append(_CompiledOp(code=code, ins=ins, outs=outs, opts=opts))

        # Constant-fold DEQUANTIZE ops (float16 -> float32) and pre-transpose conv kernels once at startup
        self.ops: List[_CompiledOp] = []
        for op in raw_ops:
            if op.code == _OP_DEQUANTIZE and op.ins[0] in self.constants:
                self.constants[op.outs[0]] = self.constants[op.ins[0]].float().contiguous()
                continue
            if op.code == _OP_CONV_2D and op.ins[1] in self.constants:
                w = self.constants[op.ins[1]].float().permute(0, 3, 1, 2).contiguous()
                op.opts["w_oihw"] = w
                op.opts["bias_f32"] = self.constants[op.ins[2]].float().contiguous() if len(op.ins) > 2 and op.ins[2] in self.constants else None
            elif op.code == _OP_DEPTHWISE_CONV_2D and op.ins[1] in self.constants:
                w_raw = self.constants[op.ins[1]].float()
                _, kh, kw, c_out = w_raw.shape
                dm = op.opts.get("dm", 1)
                c_in = c_out // dm
                w = w_raw.reshape(kh, kw, c_in, dm).permute(2, 3, 0, 1).reshape(c_out, 1, kh, kw).contiguous()
                op.opts["w_dw"] = w
                op.opts["c_in"] = c_in
                op.opts["bias_f32"] = self.constants[op.ins[2]].float().contiguous() if len(op.ins) > 2 and op.ins[2] in self.constants else None
            elif op.code == _OP_PRELU and op.ins[1] in self.constants:
                alpha = self.constants[op.ins[1]].float().reshape(-1).contiguous()
                op.opts["alpha_1d"] = alpha
            elif op.code == _OP_PAD and len(op.ins) > 1 and op.ins[1] in self.constants:
                torch_pad: List[int] = []
                for pair in reversed(self.constants[op.ins[1]].tolist()):
                    torch_pad.extend([int(pair[0]), int(pair[1])])
                op.opts["torch_pad"] = tuple(torch_pad)
            self.ops.append(op)

    def run(self, inp_nhwc: np.ndarray) -> List[np.ndarray]:
        vals: Dict[int, torch.Tensor] = dict(self.constants)
        # Keep intermediate feature maps in NCHW for Conv/Pool to minimize permutations?
        # Ops store NHWC for faithful indexing of PAD/RESHAPE/CONCAT shapes.
        vals[self.input_indices[0]] = torch.from_numpy(np.ascontiguousarray(inp_nhwc, dtype=np.float32))
        with torch.inference_mode():
            for op in self.ops:
                code, ins, outs, opts = op.code, op.ins, op.outs, op.opts
                if code == _OP_CONV_2D:
                    x = vals[ins[0]].permute(0, 3, 1, 2)
                    w = opts.get("w_oihw")
                    if w is None:
                        w = vals[ins[1]].float().permute(0, 3, 1, 2)
                    bias = opts.get("bias_f32")
                    sh, sw = opts.get("sh", 1), opts.get("sw", 1)
                    if opts.get("pad", 0) == 0:
                        x = _tflite_same_pad(x, w.shape[2], w.shape[3], sh, sw)
                    y = F.conv2d(x, w, bias, stride=(sh, sw))
                    vals[outs[0]] = _apply_activation(y, opts.get("act", 0)).permute(0, 2, 3, 1)
                elif code == _OP_DEPTHWISE_CONV_2D:
                    x = vals[ins[0]].permute(0, 3, 1, 2)
                    w = opts.get("w_dw")
                    c_in = opts.get("c_in", x.shape[1])
                    if w is None:
                        w_raw = vals[ins[1]].float()
                        dm = opts.get("dm", 1)
                        w = w_raw.reshape(w_raw.shape[1], w_raw.shape[2], c_in, dm).permute(2, 3, 0, 1).reshape(c_in * dm, 1, w_raw.shape[1], w_raw.shape[2])
                    bias = opts.get("bias_f32")
                    sh, sw = opts.get("sh", 1), opts.get("sw", 1)
                    if opts.get("pad", 0) == 0:
                        x = _tflite_same_pad(x, w.shape[2], w.shape[3], sh, sw)
                    y = F.conv2d(x, w, bias, stride=(sh, sw), groups=c_in)
                    vals[outs[0]] = _apply_activation(y, opts.get("act", 0)).permute(0, 2, 3, 1)
                elif code == _OP_MAX_POOL_2D:
                    x = vals[ins[0]].permute(0, 3, 1, 2)
                    fh, fw, sh, sw = opts["fh"], opts["fw"], opts["sh"], opts["sw"]
                    if opts.get("pad", 0) == 0:
                        x = _tflite_same_pad(x, fh, fw, sh, sw)
                    y = F.max_pool2d(x, (fh, fw), stride=(sh, sw))
                    vals[outs[0]] = _apply_activation(y, opts.get("act", 0)).permute(0, 2, 3, 1)
                elif code == _OP_ADD:
                    y = vals[ins[0]] + vals[ins[1]]
                    vals[outs[0]] = _apply_activation(y, opts.get("act", 0))
                elif code == _OP_PAD:
                    tp = opts.get("torch_pad")
                    if tp is None:
                        lst = []
                        for pair in reversed(vals[ins[1]].tolist()):
                            lst.extend([int(pair[0]), int(pair[1])])
                        tp = tuple(lst)
                    vals[outs[0]] = F.pad(vals[ins[0]], tp)
                elif code == _OP_RELU:
                    vals[outs[0]] = F.relu(vals[ins[0]])
                elif code == _OP_PRELU:
                    alpha = opts.get("alpha_1d")
                    if alpha is None:
                        alpha = vals[ins[1]].float().reshape(-1)
                    if alpha.numel() > 1:
                        vals[outs[0]] = F.prelu(vals[ins[0]].movedim(-1, 1), alpha).movedim(1, -1)
                    else:
                        a = alpha.reshape(1)
                        x = vals[ins[0]]
                        vals[outs[0]] = torch.where(x >= 0, x, x * a)
                elif code == _OP_LOGISTIC:
                    vals[outs[0]] = torch.sigmoid(vals[ins[0]])
                elif code == _OP_RESHAPE:
                    sh = opts.get("new_shape") or (
                        [int(v) for v in vals[ins[1]].tolist()] if len(ins) > 1 else self.tensor_shapes[outs[0]]
                    )
                    vals[outs[0]] = vals[ins[0]].reshape([int(d) for d in sh])
                elif code == _OP_CONCAT:
                    y = torch.cat([vals[k] for k in ins], dim=opts["axis"])
                    vals[outs[0]] = _apply_activation(y, opts.get("act", 0))
                elif code == _OP_DEQUANTIZE:
                    vals[outs[0]] = vals[ins[0]].float()
                else:
                    raise RuntimeError(f"Unsupported TFLite op code {code}")
        return [vals[i].cpu().numpy() for i in self.output_indices]


def _build_blazeface_anchors() -> np.ndarray:
    """Standard MediaPipe short-range 128x128 BlazeFace SSD anchor grid (896 anchors)."""
    anchors: List[Tuple[float, float]] = []
    for stride, num_a in ((8, 2), (16, 6)):
        grid = 128 // stride
        for y in range(grid):
            for x in range(grid):
                cx = (x + 0.5) / grid
                cy = (y + 0.5) / grid
                for _ in range(num_a):
                    anchors.append((cx, cy))
    return np.asarray(anchors, dtype=np.float32)


def _iou_box(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]) -> float:
    ax1, ay1, aw, ah = a
    bx1, by1, bw, bh = b
    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax1 + aw, bx1 + bw)
    iy2 = min(ay1 + ah, by1 + bh)
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    union = max(0.0, aw * ah) + max(0.0, bw * bh) - inter
    return inter / union if union > 1e-8 else 0.0


class TFLiteFaceLandmarkerFallback:
    """MediaPipe `.task` multi-face BlazeFace + 478-point FaceMesh predictor."""

    def __init__(
        self,
        task_path: str,
        num_faces: int = 4,
        min_face_detection_confidence: float = 0.5,
        min_face_presence_confidence: float = 0.5,
    ):
        self.num_faces = max(1, int(num_faces))
        self.min_det_conf = float(min_face_detection_confidence)
        self.min_pres_conf = float(min_face_presence_confidence)
        self.anchors = _build_blazeface_anchors()

        with zipfile.ZipFile(task_path, "r") as zf:
            self.detector_graph = _TFLitePyTorchGraph(zf.read("face_detector.tflite"))
            self.landmark_graph = _TFLitePyTorchGraph(zf.read("face_landmarks_detector.tflite"))

    def _detect_boxes(self, rgb: np.ndarray) -> List[Dict[str, Any]]:
        h, w = rgb.shape[:2]
        scale = 128.0 / max(h, w)
        nw = max(1, int(round(w * scale)))
        nh = max(1, int(round(h * scale)))
        resized = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_LINEAR)

        canvas = np.zeros((128, 128, 3), dtype=np.uint8)
        pad_x = (128 - nw) // 2
        pad_y = (128 - nh) // 2
        canvas[pad_y : pad_y + nh, pad_x : pad_x + nw] = resized

        inp = (canvas.astype(np.float32) / 127.5) - 1.0
        reg, cls = self.detector_graph.run(inp[None])
        raw_logits = np.clip(cls[0, :, 0], -60.0, 60.0)
        scores = 1.0 / (1.0 + np.exp(-raw_logits))

        idxs = np.where(scores >= self.min_det_conf)[0]
        if len(idxs) == 0:
            return []

        # Sort descending by confidence score
        idxs = idxs[np.argsort(-scores[idxs])]

        # Letterbox unprojection factors
        sx_norm = nw / 128.0
        sy_norm = nh / 128.0
        px_norm = pad_x / 128.0
        py_norm = pad_y / 128.0

        candidates: List[Dict[str, Any]] = []
        for idx in idxs:
            r = reg[0, idx]
            ax, ay = float(self.anchors[idx, 0]), float(self.anchors[idx, 1])
            cx_lb = ax + float(r[0]) / 128.0
            cy_lb = ay + float(r[1]) / 128.0
            bw_lb = max(0.01, float(r[2]) / 128.0)
            bh_lb = max(0.01, float(r[3]) / 128.0)

            cx = (cx_lb - px_norm) / sx_norm
            cy = (cy_lb - py_norm) / sy_norm
            bw = bw_lb / sx_norm
            bh = bh_lb / sy_norm
            x1 = cx - 0.5 * bw
            y1 = cy - 0.5 * bh

            # BlazeFace keypoints 0 (right eye) & 1 (left eye) in unprojected image normalized coords
            kp0_x = ((ax + float(r[4]) / 128.0) - px_norm) / sx_norm
            kp0_y = ((ay + float(r[5]) / 128.0) - py_norm) / sy_norm
            kp1_x = ((ax + float(r[6]) / 128.0) - px_norm) / sx_norm
            kp1_y = ((ay + float(r[7]) / 128.0) - py_norm) / sy_norm

            box_tuple = (x1, y1, bw, bh)
            if any(_iou_box(box_tuple, c["box"]) > 0.30 for c in candidates):
                continue

            candidates.append(
                {
                    "score": float(scores[idx]),
                    "box": box_tuple,
                    "center": (cx, cy),
                    "size": (bw, bh),
                    "eye_r": (kp0_x, kp0_y),
                    "eye_l": (kp1_x, kp1_y),
                }
            )
            if len(candidates) >= self.num_faces:
                break

        return candidates

    def detect_rgb(self, rgb: np.ndarray) -> List[List[Tuple[float, float, float]]]:
        """Detect faces and return a list of 478 normalized (x, y, z) landmarks per face."""
        h, w = rgb.shape[:2]
        detections = self._detect_boxes(rgb)
        if not detections:
            return []

        results: List[List[Tuple[float, float, float]]] = []
        for det in detections:
            cx_n, cy_n = det["center"]
            bw_n, bh_n = det["size"]
            cx_px = cx_n * w
            cy_px = cy_n * h

            # MediaPipe alignment angle from BlazeFace eye keypoints
            rx_px, ry_px = det["eye_r"][0] * w, det["eye_r"][1] * h
            lx_px, ly_px = det["eye_l"][0] * w, det["eye_l"][1] * h
            angle_rad = math.atan2(ly_px - ry_px, lx_px - rx_px)
            if abs(angle_rad) > 1.2:  # Safeguard extreme spurious keypoint angles
                angle_rad = 0.0

            roi_side = max(bw_n * w, bh_n * h) * 1.55
            roi_side = max(32.0, roi_side)

            # Build forward affine transform (image px -> 256x256 upright crop)
            scale = 256.0 / roi_side
            mat = cv2.getRotationMatrix2D((cx_px, cy_px), math.degrees(angle_rad), scale)
            mat[0, 2] += 128.0 - cx_px
            mat[1, 2] += 128.0 - cy_px

            crop = cv2.warpAffine(
                rgb,
                mat,
                (256, 256),
                flags=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_CONSTANT,
                borderValue=(0, 0, 0),
            )

            inp = crop.astype(np.float32) / 255.0
            lms_raw, flag_raw, _ = self.landmark_graph.run(inp[None])
            flag_logit = float(np.clip(flag_raw.ravel()[0], -60.0, 60.0))
            face_presence = 1.0 / (1.0 + math.exp(-flag_logit))
            if face_presence < self.min_pres_conf:
                continue

            pts = lms_raw.reshape(478, 3)  # x, y, z in 256x256 crop space
            inv_mat = cv2.invertAffineTransform(mat)
            ones = np.ones((478, 1), dtype=np.float32)
            xy_h = np.concatenate([pts[:, :2], ones], axis=1)  # (478, 3)
            img_xy = xy_h @ inv_mat.T  # (478, 2) in full-image pixel space

            xs = img_xy[:, 0] / float(w)
            ys = img_xy[:, 1] / float(h)
            zs = pts[:, 2] / 256.0 * (roi_side / float(w))

            face_lms = [(float(x), float(y), float(z)) for x, y, z in zip(xs, ys, zs)]
            results.append(face_lms)

        return results

    def close(self) -> None:
        return None
