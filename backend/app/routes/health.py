"""Health check API route."""
from fastapi import APIRouter, status
from app.core.config import settings
from app.core.database import get_db_status
from app.schemas.health import HealthResponse

router = APIRouter(tags=["Health"])


@router.get(
    "/health",
    response_model=HealthResponse,
    status_code=status.HTTP_200_OK,
    summary="Health Check",
    description="Returns backend application health, MySQL connectivity, and framework information."
)
async def get_health() -> HealthResponse:
    """Returns verified health check status of the FastAPI backend."""
    db_diag = get_db_status()
    return HealthResponse(
        status="ok",
        application=settings.APP_NAME,
        version=settings.APP_VERSION,
        backend="fastapi",
        database=str(db_diag.get("database")),
        database_connected=bool(db_diag.get("connected")),
        tables=db_diag.get("tables", []),
    )
