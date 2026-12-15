"""PulseGuard AI - FastAPI Backend Main Application.

Real-Time Deepfake and Liveness Detection Platform.
"""
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import settings
from app.core.database import engine, init_db
from app.routes import api_router

# Configure structured logging
logging.basicConfig(
    level=logging.DEBUG if settings.DEBUG else logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("pulseguard.backend")


from app.services.face_service import face_service
from app.services.rppg_service import rppg_service
from app.services.deepfake_service import deepfake_service
from app.services.temporal_analysis_service import temporal_service
from app.services.lip_analysis_service import lip_analysis_service
from app.services.eye_gaze_service import eye_gaze_service
from app.services.risk_assessment_service import risk_assessment_service
from app.services.screen_analysis_service import screen_analysis_service
from app.services.eye_calibration_service import eye_calibration_service
from app.services.voice_verification_service import voice_verification_service

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application startup and shutdown lifecycle management."""
    logger.info("Starting %s v%s in %s mode...", settings.APP_NAME, settings.APP_VERSION, settings.ENVIRONMENT)
    logger.info("Allowed CORS origins: %s", settings.CORS_ORIGINS)
    logger.info("Configured Node.js signaling URL: %s", settings.NODE_SIGNALING_URL)

    # Initialize MySQL ORM connection & auto-create tables
    if not init_db():
        logger.error("MySQL database initialization failed during startup.")
    
    # Initialize MediaPipe Face Detection
    try:
        face_service.initialize()
    except Exception as exc:
        logger.warning("MediaPipe Face Detection deferred initialization: %s", exc)

    # Initialize PhysNet rPPG Model
    try:
        rppg_service.initialize()
    except Exception as exc:
        logger.warning("PhysNet rPPG model deferred initialization: %s", exc)

    # Initialize EfficientNet-B4 Deepfake Detection CNN
    try:
        deepfake_service.initialize()
    except Exception as exc:
        logger.warning("Deepfake CNN deferred initialization: %s", exc)

    # Initialize Temporal, Lip, Eye Gaze, Risk Assessment & Screen Analysis Services
    try:
        temporal_service.initialize()
        lip_analysis_service.initialize()
        eye_gaze_service.initialize()
        risk_assessment_service.initialize()
        screen_analysis_service.initialize()
        eye_calibration_service.initialize()
        voice_verification_service.initialize()
    except Exception as exc:
        logger.warning("Step 5/6 analysis initialization warning: %s", exc)
        
    yield
    logger.info("Shutting down %s...", settings.APP_NAME)
    face_service.close()
    engine.dispose()


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description="Backend API services for PulseGuard AI - Real-Time Deepfake and Liveness Detection for Secure Video Calls.",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan
)

# CORS Middleware configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_origin_regex=settings.CORS_ORIGIN_REGEX or None,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Global unhandled exception handler to prevent leaking internal traces
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.error("Unhandled exception at %s %s: %s", request.method, request.url, str(exc), exc_info=True)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "status": "error",
            "message": "An unexpected internal server error occurred. Please contact system administrator."
        }
    )

# Include API router (/api/health, /api/status, /api/analyze)
app.include_router(api_router)


@app.get("/", tags=["Root"])
async def root():
    """Root redirect / sanity message."""
    return {
        "application": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "docs": "/docs",
        "health": "/api/health",
        "status": "/api/status"
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "app.main:app",
        host=settings.HOST,
        port=settings.PORT,
        reload=settings.DEBUG
    )
