"""PulseGuard AI - Application Configuration."""
from pathlib import Path
from typing import List, Optional, Union
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

BASE_BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """Central configuration loaded from environment variables or .env."""

    model_config = SettingsConfigDict(
        env_file=(str(BASE_BACKEND_DIR / ".env"), ".env"),
        env_file_encoding="utf-8",
        extra="ignore"
    )

    APP_NAME: str = "PulseGuard AI"
    APP_VERSION: str = "1.0.0"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True

    # Server binding
    HOST: str = "0.0.0.0"
    PORT: int = 8000

    # MySQL Database configuration (loaded exclusively from environment / .env)
    MYSQL_HOST: str = "127.0.0.1"
    MYSQL_PORT: int = 3306
    MYSQL_USER: str = "root"
    MYSQL_PASSWORD: str = ""
    MYSQL_DATABASE: str = "pulseguard_ai"
    DATABASE_URL: Optional[str] = None

    # CORS origins (supports comma-separated list plus Vercel regex pattern)
    CORS_ORIGINS: Union[str, List[str]] = [
        "http://localhost:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:3001"
    ]
    CORS_ORIGIN_REGEX: Optional[str] = (
        r"^(https://.*\.vercel\.app|http://localhost(:\d+)?|http://127\.0\.0\.1(:\d+)?)$"
    )

    # Node.js WebRTC signaling server URL
    NODE_SIGNALING_URL: str = "http://localhost:3001"

    # SMTP / Email Service configuration for Gmail password reset
    SMTP_SERVER: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USERNAME: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM_EMAIL: str = ""
    SMTP_FROM_NAME: str = "PulseGuard AI Security"
    FRONTEND_URL: str = "http://localhost:3000"

    def build_mysql_url(self, include_database: bool = True) -> Union[str, URL]:
        """Construct SQLAlchemy MySQL URL safely without interpolating credentials in logs."""
        if include_database and self.DATABASE_URL:
            raw = self.DATABASE_URL.strip()
            if raw.startswith("mysql://"):
                return "mysql+pymysql://" + raw[len("mysql://"):]
            return raw
        return URL.create(
            drivername="mysql+pymysql",
            username=self.MYSQL_USER,
            password=self.MYSQL_PASSWORD,
            host=self.MYSQL_HOST,
            port=self.MYSQL_PORT,
            database=self.MYSQL_DATABASE if include_database else None,
            query={"charset": "utf8mb4"},
        )

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def assemble_cors_origins(cls, v: Union[str, List[str]]) -> List[str]:
        if isinstance(v, str) and not v.startswith("["):
            return [i.strip() for i in v.split(",") if i.strip()]
        elif isinstance(v, list):
            return v
        return [
            "http://localhost:3000",
            "http://localhost:3001",
            "http://127.0.0.1:3000",
            "http://127.0.0.1:3001"
        ]


settings = Settings()
