"""PulseGuard AI - Deepfake Detection CNN Service (Step 4).

Integrates the pretrained EfficientNet-B4 CNN model (`Fealtyy/deepfake-detector-efficientnet-b4`,
MIT License) trained on FaceForensics++, StyleGAN2, and 140k Real/Fake Faces.

Contract & Scientific Boundaries:
- Architecture: timm `efficientnet_b4` (2-class head: index 0 = real, index 1 = fake)
- Input: Tight RGB facial crop resized to 224x224, ImageNet mean/std normalized
- Output: Softmax over [real, fake] mapped conservatively to Potentially Real,
  Potentially Manipulated, Inconclusive, or Model Unavailable
- Never fabricates scores when weights are missing, frames are invalid, or no face is visible.
- Raw softmax probabilities are uncalibrated indicators and remain independent of rPPG/face tracking.
"""
import os
import time
import base64
import logging
import threading
from typing import Any, Dict, Optional

import cv2
import numpy as np
from PIL import Image
import torch
from torchvision import transforms
import timm
from safetensors.torch import load_file

from app.services.face_service import face_service

logger = logging.getLogger("pulseguard.deepfake_service")

MODEL_NAME = "EfficientNet-B4 (Fealtyy/deepfake-detector-efficientnet-b4)"
INPUT_SIZE = 224
INCONCLUSIVE_THRESHOLD = 0.65  # Require >= 65% softmax probability before reporting Potentially Real/Manipulated
IMAGENET_MEAN = [0.485, 0.456, 0.406]
IMAGENET_STD = [0.229, 0.224, 0.225]


class DeepfakeDetectionService:
    """Production CNN service for single-frame facial deepfake screening."""

    def __init__(self, checkpoint_path: Optional[str] = None):
        self._explicit_checkpoint_path = checkpoint_path
        self.checkpoint_path: Optional[str] = None
        self.model: Optional[torch.nn.Module] = None
        self.device = torch.device("cpu")
        self.is_initialized: bool = False
        self.status: str = "uninitialized"
        self.model_metadata: Dict[str, Any] = {}
        self._lock = threading.Lock()
        self._preprocess = transforms.Compose([
            transforms.Resize((INPUT_SIZE, INPUT_SIZE)),
            transforms.ToTensor(),
            transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
        ])

    def _resolve_checkpoint_path(self, checkpoint_path: Optional[str] = None) -> Optional[str]:
        """Locate the local pretrained checkpoint without falling back to random weights."""
        if checkpoint_path:
            return checkpoint_path if os.path.exists(checkpoint_path) else None
        if self._explicit_checkpoint_path:
            return self._explicit_checkpoint_path if os.path.exists(self._explicit_checkpoint_path) else None

        backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
        candidate_paths = [
            os.path.join(backend_dir, "app", "models", "deepfake_efficientnet_b4.safetensors"),
            os.path.join(backend_dir, "app", "models", "model.safetensors"),
            os.path.join(backend_dir, "models", "deepfake_efficientnet_b4.safetensors"),
        ]
        for path in candidate_paths:
            if os.path.exists(path):
                return path
        return None

    def initialize(self, checkpoint_path: Optional[str] = None) -> bool:
        """Load the pretrained EfficientNet-B4 checkpoint once at startup."""
        with self._lock:
            if self.is_initialized and self.model is not None and checkpoint_path is None:
                return True

            resolved = self._resolve_checkpoint_path(checkpoint_path)
            if not resolved:
                logger.error("Deepfake CNN checkpoint not found in backend/app/models.")
                self.status = "missing_weights"
                self.is_initialized = False
                self.model = None
                return False

            try:
                t0 = time.perf_counter()
                logger.info("Loading EfficientNet-B4 deepfake weights from: %s", resolved)
                model = timm.create_model("efficientnet_b4", pretrained=False, num_classes=2)
                state_dict = load_file(resolved, device="cpu")
                model.load_state_dict(state_dict, strict=True)
                model.to(self.device)
                model.eval()

                load_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                self.model = model
                self.checkpoint_path = resolved
                self.is_initialized = True
                self.status = "ready"
                self.model_metadata = {
                    "architecture": "timm/efficientnet_b4",
                    "source": "Fealtyy/deepfake-detector-efficientnet-b4",
                    "license": "MIT",
                    "num_classes": 2,
                    "class_mapping": {"0": "real", "1": "fake"},
                    "input_size": [INPUT_SIZE, INPUT_SIZE],
                    "parameters": sum(p.numel() for p in model.parameters()),
                    "checkpoint_bytes": os.path.getsize(resolved),
                    "load_time_ms": load_ms,
                }
                logger.info(
                    "EfficientNet-B4 deepfake CNN loaded successfully in %.1f ms (%d params).",
                    load_ms,
                    self.model_metadata["parameters"],
                )
                return True
            except Exception as exc:
                logger.exception("Failed to load EfficientNet-B4 checkpoint: %s", exc)
                self.model = None
                self.is_initialized = False
                self.status = "error"
                return False

    def get_status(self) -> str:
        """Return actual runtime status of the deepfake CNN module."""
        return self.status

    @staticmethod
    def _is_valid_bbox(bounding_box: Optional[Dict[str, float]]) -> bool:
        """Validate normalized bounding box coordinates."""
        if not isinstance(bounding_box, dict):
            return False
        required = ("x", "y", "width", "height")
        if not all(k in bounding_box for k in required):
            return False
        try:
            w = float(bounding_box["width"])
            h = float(bounding_box["height"])
            return w >= 0.02 and h >= 0.02
        except (TypeError, ValueError):
            return False

    @staticmethod
    def _crop_face(image_bgr: np.ndarray, bounding_box: Dict[str, float]) -> Optional[np.ndarray]:
        """Crop the facial region with 10% context padding, returning None if too small."""
        h, w = image_bgr.shape[:2]
        bx = max(0.0, min(1.0, float(bounding_box["x"])))
        by = max(0.0, min(1.0, float(bounding_box["y"])))
        bw = max(0.0, min(1.0, float(bounding_box["width"])))
        bh = max(0.0, min(1.0, float(bounding_box["height"])))

        pad_w = bw * 0.10
        pad_h = bh * 0.10
        x1 = int(max(0, (bx - pad_w) * w))
        y1 = int(max(0, (by - pad_h) * h))
        x2 = int(min(w, (bx + bw + pad_w) * w))
        y2 = int(min(h, (by + bh + pad_h) * h))

        if (x2 - x1) < 16 or (y2 - y1) < 16:
            return None
        return image_bgr[y1:y2, x1:x2]

    def decode_base64_frame(self, frame_b64: str) -> Optional[np.ndarray]:
        """Decode base64 JPEG/PNG frame into a BGR numpy array safely."""
        if not frame_b64 or not isinstance(frame_b64, str):
            return None
        try:
            payload = frame_b64.split(",", 1)[1] if "," in frame_b64 else frame_b64
            raw_bytes = base64.b64decode(payload, validate=True)
            np_arr = np.frombuffer(raw_bytes, np.uint8)
            img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
            return img
        except Exception as exc:
            logger.warning("Failed to decode deepfake input frame: %s", exc)
            return None

    def _build_error_response(
        self,
        *,
        status: str,
        face_detected: bool,
        prediction: str,
        message: str,
        processing_time_ms: float = 0.0,
    ) -> Dict[str, Any]:
        return {
            "status": status,
            "model_status": self.status,
            "model_name": MODEL_NAME,
            "face_detected": face_detected,
            "prediction": prediction,
            "real_probability": None,
            "fake_probability": None,
            "manipulation_score": None,
            "confidence": None,
            "confidence_calibrated": False,
            "processing_time_ms": round(processing_time_ms, 2),
            "analyzed_at_ms": round(time.time() * 1000.0, 1),
            "message": message,
        }

    def evaluate_image(
        self,
        image_bgr: np.ndarray,
        bounding_box: Optional[Dict[str, float]] = None,
    ) -> Dict[str, Any]:
        """Run face cropping, preprocessing, and EfficientNet-B4 inference on a BGR frame."""
        t_start = time.perf_counter()

        if not self.is_initialized or self.model is None:
            if self.status == "uninitialized":
                self.initialize()
            if not self.is_initialized or self.model is None:
                return self._build_error_response(
                    status="error",
                    face_detected=False,
                    prediction="Model Unavailable",
                    message="Pretrained deepfake CNN weights are unavailable or failed to initialize.",
                )

        if image_bgr is None or not isinstance(image_bgr, np.ndarray) or image_bgr.size == 0:
            return self._build_error_response(
                status="error",
                face_detected=False,
                prediction="Inconclusive",
                message="Invalid or empty image frame provided.",
            )

        if len(image_bgr.shape) < 2 or image_bgr.shape[0] < 16 or image_bgr.shape[1] < 16:
            return self._build_error_response(
                status="error",
                face_detected=False,
                prediction="Inconclusive",
                message="Image dimensions are too small for facial deepfake analysis (minimum 16x16).",
            )

        # Ensure 3-channel BGR image before cropping
        if len(image_bgr.shape) == 2:
            image_bgr = cv2.cvtColor(image_bgr, cv2.COLOR_GRAY2BGR)
        elif image_bgr.shape[2] == 4:
            image_bgr = cv2.cvtColor(image_bgr, cv2.COLOR_BGRA2BGR)

        # 1. Obtain tight face crop (either via validated bbox or MediaPipe face detector)
        resolved_bbox = bounding_box if self._is_valid_bbox(bounding_box) else None
        if resolved_bbox is None:
            face_res = face_service.detect_faces_from_image(image_bgr, is_bgr=True)
            if not face_res.get("face_detected") or not face_res.get("faces"):
                elapsed_ms = (time.perf_counter() - t_start) * 1000.0
                return self._build_error_response(
                    status="insufficient_data",
                    face_detected=False,
                    prediction="Inconclusive",
                    message="No face detected in frame; deepfake CNN inference skipped.",
                    processing_time_ms=elapsed_ms,
                )
            resolved_bbox = face_res["faces"][0].get("bounding_box")

        face_crop_bgr = self._crop_face(image_bgr, resolved_bbox) if resolved_bbox else None
        if face_crop_bgr is None:
            elapsed_ms = (time.perf_counter() - t_start) * 1000.0
            return self._build_error_response(
                status="insufficient_data",
                face_detected=False,
                prediction="Inconclusive",
                message="Face region too small or out of bounds for deepfake analysis.",
                processing_time_ms=elapsed_ms,
            )

        # 2. Convert BGR -> RGB PIL image and run model-specific normalization
        try:
            face_rgb = cv2.cvtColor(face_crop_bgr, cv2.COLOR_BGR2RGB)
            pil_img = Image.fromarray(face_rgb)
            input_tensor = self._preprocess(pil_img).unsqueeze(0).to(self.device)

            # 3. CPU forward pass
            with self._lock:
                with torch.inference_mode():
                    logits = self.model(input_tensor)
                    probs = torch.softmax(logits, dim=1)[0]

            real_prob = float(probs[0].item())
            fake_prob = float(probs[1].item())
        except Exception as exc:
            logger.exception("Error during EfficientNet-B4 inference: %s", exc)
            elapsed_ms = (time.perf_counter() - t_start) * 1000.0
            return self._build_error_response(
                status="error",
                face_detected=True,
                prediction="Model Unavailable",
                message=f"Deepfake CNN inference error: {str(exc)}",
                processing_time_ms=elapsed_ms,
            )

        elapsed_ms = (time.perf_counter() - t_start) * 1000.0
        max_prob = max(real_prob, fake_prob)

        if max_prob < INCONCLUSIVE_THRESHOLD:
            prediction = "Inconclusive"
            message = (
                f"CNN softmax scores near decision boundary "
                f"(real={real_prob:.3f}, fake={fake_prob:.3f}); evidence inconclusive."
            )
        elif fake_prob >= INCONCLUSIVE_THRESHOLD:
            prediction = "Potentially Manipulated"
            message = (
                f"CNN detected spatial manipulation indicators "
                f"(fake probability {fake_prob * 100:.1f}%)."
            )
        else:
            prediction = "Potentially Real"
            message = (
                f"CNN detected no strong single-frame spatial manipulation indicators "
                f"(real probability {real_prob * 100:.1f}%)."
            )

        return {
            "status": "success",
            "model_status": self.status,
            "model_name": MODEL_NAME,
            "face_detected": True,
            "prediction": prediction,
            "real_probability": round(real_prob, 4),
            "fake_probability": round(fake_prob, 4),
            "manipulation_score": round(fake_prob, 4),
            "confidence": round(max_prob, 4),
            "confidence_calibrated": False,
            "processing_time_ms": round(elapsed_ms, 2),
            "analyzed_at_ms": round(time.time() * 1000.0, 1),
            "message": message,
        }

    def analyze_frame_base64(
        self,
        frame_base64: str,
        bounding_box: Optional[Dict[str, float]] = None,
    ) -> Dict[str, Any]:
        """Decode base64 image payload and run deepfake CNN evaluation."""
        img = self.decode_base64_frame(frame_base64)
        if img is None:
            return self._build_error_response(
                status="error",
                face_detected=False,
                prediction="Inconclusive",
                message="Unable to decode image frame from base64 payload.",
            )
        return self.evaluate_image(img, bounding_box=bounding_box)

    def evaluate_frame(
        self,
        face_frame: Any,
        bounding_box: Optional[Dict[str, float]] = None,
    ) -> Dict[str, Any]:
        """Unified entry point supporting either numpy BGR frames or base64 strings."""
        if isinstance(face_frame, str):
            return self.analyze_frame_base64(face_frame, bounding_box=bounding_box)
        if isinstance(face_frame, np.ndarray):
            return self.evaluate_image(face_frame, bounding_box=bounding_box)
        return self._build_error_response(
            status="error",
            face_detected=False,
            prediction="Inconclusive",
            message="Unsupported frame input type for deepfake CNN analysis.",
        )


deepfake_service = DeepfakeDetectionService()
