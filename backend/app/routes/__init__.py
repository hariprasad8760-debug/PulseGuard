"""Routes package initialization and router aggregation."""
from fastapi import APIRouter
from app.routes.health import router as health_router
from app.routes.status import router as status_router
from app.routes.analysis import router as analysis_router
from app.routes.face import router as face_router
from app.routes.rppg import router as rppg_router
from app.routes.deepfake import router as deepfake_router
from app.routes.temporal import router as temporal_router
from app.routes.lip import router as lip_router
from app.routes.gaze import router as gaze_router
from app.routes.risk import router as risk_router
from app.routes.screen import router as screen_router
from app.routes.auth import router as auth_router
from app.routes.rooms import router as rooms_router
from app.routes.interviews import router as interviews_router
from app.routes.verification import router as verification_router

api_router = APIRouter(prefix="/api")
api_router.include_router(health_router)
api_router.include_router(status_router)
api_router.include_router(analysis_router)
api_router.include_router(face_router)
api_router.include_router(rppg_router)
api_router.include_router(deepfake_router)
api_router.include_router(temporal_router)
api_router.include_router(lip_router)
api_router.include_router(gaze_router)
api_router.include_router(risk_router)
api_router.include_router(screen_router)
api_router.include_router(auth_router)
api_router.include_router(rooms_router)
api_router.include_router(interviews_router)
api_router.include_router(verification_router)

__all__ = ["api_router"]
