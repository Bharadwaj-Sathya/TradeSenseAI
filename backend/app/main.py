import logging
import os
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, APIRouter, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.httpsredirect import HTTPSRedirectMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from app.config.configuration import settings
from app.config.database import engine, AsyncSessionLocal, get_session_factory
from app.core.exceptions import (
    TradeSenseException,
    NotFoundException,
    ValidationException,
    MarketDataException,
)
from app.core.logging import get_logger, setup_logging

# Routes
from app.features.routes.strategy import router as strategy_router
from app.features.routes.settings import router as settings_router
from app.features.routes.candle import router as candle_router
from app.features.market_data.breeze_client import BreezeClient
from app.features.market_data.index_feed import IndexFeedService
from app.tasks.historical_sync import sync_historical_data
from app.features.routes.market_ws import router as market_ws_router
from app.features.routes.options_analysis import router as options_router
from app.features.routes.backtest_replay import router as backtest_router
from app.features.routes.live_market import router as live_market_router
from app.features.routes.paper_journal import router as paper_journal_router

from app.features.market_data.live_candle_engine import (
    LiveCandleEngine,
)
from app.features.market_data.signal_engine import (
    SignalEngine,
)
from app.features.market_data.decision_desk import DecisionDeskService
from app.websocket.market_manager import (
    market_ws_manager,
)

# -------------------------------------------------
# Load environment variables
# -------------------------------------------------
load_dotenv()

APP_NAME = os.getenv("APP_NAME", "TradeSense AI")
DEBUG = os.getenv("DEBUG", "False") == "True"
APP_VERSION = os.getenv("APP_VERSION")

# -------------------------------------------------
# Logging
# -------------------------------------------------
setup_logging(level=logging.INFO, use_console=True)
logger = get_logger(__name__)

# -------------------------------------------------
# Lifespan
# -------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Application startup begin")

    # =========================================================
    # Database
    # =========================================================

    database_url = (settings.database_url or "").strip()

    if not database_url:
        logger.warning(
            "DATABASE_URL is not configured; "
            "skipping DB connectivity check"
        )
    else:
        try:
            async with engine.begin() as conn:
                await conn.execute(text("SELECT 1"))

            logger.info(
                "Database connection verified"
            )

        except Exception:
            logger.exception(
                "Database connection failed during startup"
            )
            raise

    # =========================================================
    # Live Candle Engine
    # =========================================================

    live_candle_engine = None

    try:
        if AsyncSessionLocal is None:
            raise RuntimeError(
                "Database session factory is not configured"
            )

        logger.info(
            "Initializing signal engine"
        )

        signal_engine = SignalEngine()

        logger.info(
            "Initializing live candle engine"
        )

        db_engine, session_factory = get_session_factory()

        live_candle_engine = LiveCandleEngine(
            session_factory=session_factory,
            signal_engine=signal_engine,
            broadcast=market_ws_manager.broadcast,
        )

        await live_candle_engine.start()

        app.state.signal_engine = signal_engine
        app.state.live_candle_engine = live_candle_engine

        logger.info(
            "Live candle engine started"
        )

    except Exception:
        logger.exception(
            "Live candle engine startup failed"
        )
        raise

    # =========================================================
    # Breeze REST
    # =========================================================

    breeze_client = None

    try:
        logger.info(
            "Creating ICICI Breeze client"
        )

        breeze_client = BreezeClient()

        logger.info(
            "Connecting to ICICI Breeze REST API"
        )

        breeze_client.connect()

        if not breeze_client.is_connected:
            raise RuntimeError(
                "Breeze REST connection could not be established"
            )

        logger.info(
            "Breeze REST connection verified"
        )

        # Store Breeze client in FastAPI application state
        app.state.breeze = breeze_client

    except Exception:
        logger.exception(
            "Breeze REST connection failed during startup"
        )
        raise

    # =========================================================
    # Index Feed
    # =========================================================

    try:
        logger.info(
            "Initializing index feed service"
        )

        # Every Breeze tick will now flow:
        #
        # Breeze
        #   ↓
        # index_feed.on_tick()
        #   ↓
        # live_candle_engine.submit_tick()
        #   ↓
        # LiveCandleEngine queue
        #
        index_feed = IndexFeedService(
            on_tick=live_candle_engine.submit_tick,
        )

        app.state.index_feed = index_feed

        # -----------------------------------------------------
        # Breeze WebSocket
        # -----------------------------------------------------

        logger.info(
            "Connecting to Breeze WebSocket"
        )

        breeze_client.connect_websocket(
            on_tick=index_feed.on_tick,
        )

        if not breeze_client.is_websocket_connected:
            raise RuntimeError(
                "Breeze WebSocket connection could not be established"
            )

        logger.info(
            "Breeze WebSocket connected"
        )

    except Exception:
        logger.exception(
            "Breeze market-data WebSocket startup failed"
        )

        # Cleanup WebSocket if connection partially succeeded
        if breeze_client is not None:
            try:
                breeze_client.disconnect_websocket()

            except Exception:
                logger.exception(
                    "Failed to cleanup Breeze WebSocket"
                )

        raise

    # =========================================================
    # Subscribe to Indices
    # =========================================================

    try:
        logger.info(
            "Subscribing to market indices"
        )

        response = breeze_client.subscribe_indices()

        logger.info(
            "INDEX subscription response: %s",
            response,
        )

    except Exception:
        logger.exception(
            "Failed to subscribe to market indices"
        )
        raise

    # =========================================================
    # Live Decision Desk
    # =========================================================

    decision_desk = None
    try:
        if AsyncSessionLocal is None:
            raise RuntimeError("Database session factory is not configured")
        decision_desk = DecisionDeskService(
            breeze=breeze_client,
            index_feed=app.state.index_feed,
            session_factory=AsyncSessionLocal,
            broadcast=market_ws_manager.broadcast,
        )
        decision_desk.start()
        app.state.decision_desk = decision_desk
        logger.info("Live Decision Desk started")
    except Exception:
        logger.exception("Failed to start Live Decision Desk")

    # =========================================================
    # Historical Data Sync
    # =========================================================

    try:
        logger.info(
            "Queueing historical market-data synchronization"
        )

        task = sync_historical_data.delay()

        logger.info(
            "Historical sync task queued | task_id=%s",
            task.id,
        )

    except Exception:
        logger.exception(
            "Failed to queue historical sync task"
        )

    # =========================================================
    # Application Ready
    # =========================================================

    logger.info(
        "Application startup completed"
    )

    try:
        yield

    finally:
        # =====================================================
        # Application Shutdown
        # =====================================================

        logger.info(
            "Application shutdown begin"
        )

        # -----------------------------------------------------
        # Live Candle Engine
        # -----------------------------------------------------

        if live_candle_engine is not None:
            try:
                await live_candle_engine.stop()

                logger.info(
                    "Live candle engine stopped"
                )

            except Exception:
                logger.exception(
                    "Failed to stop live candle engine"
                )

        # -----------------------------------------------------
        # Decision Desk
        # -----------------------------------------------------

        decision_desk = getattr(app.state, "decision_desk", None)
        if decision_desk is not None:
            try:
                await decision_desk.stop()
                logger.info("Live Decision Desk stopped")
            except Exception:
                logger.exception("Failed to stop Live Decision Desk")

        # -----------------------------------------------------
        # Breeze WebSocket
        # -----------------------------------------------------

        if breeze_client is not None:
            try:
                breeze_client.disconnect_websocket()

                logger.info(
                    "Breeze WebSocket disconnected"
                )

            except Exception:
                logger.exception(
                    "Failed to disconnect Breeze WebSocket"
                )

        # -----------------------------------------------------
        # Database
        # -----------------------------------------------------

        try:
            await engine.dispose()

            logger.info(
                "Database engine disposed"
            )

        except Exception:
            logger.exception(
                "Failed to dispose database engine"
            )

        logger.info(
            "Application shutdown complete"
        )

# -------------------------------------------------
# FastAPI App Configuration
# -------------------------------------------------
app = FastAPI(
    title=APP_NAME,
    description="TradeSense AI backend services",
    version=APP_VERSION,
    debug=DEBUG,

    # App lifecycle
    lifespan=lifespan,

    # OpenAPI metadata
    terms_of_service="https://tradesenseai.com/terms",
    contact={
        "name": "TradeSense AI Support",
        "url": "https://tradesenseai.com/support",
        "email": "support@tradesenseai.com",
    },
    license_info={
        "name": "MIT License",
        "url": "https://opensource.org/licenses/MIT",
    },

    # Swagger / OpenAPI URLs
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
)


# -------------------------------------------------
# Security Headers Middleware
# -------------------------------------------------
@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    return response


if not DEBUG:
    app.add_middleware(HTTPSRedirectMiddleware)

app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=[
        "localhost",
        "127.0.0.1",
    ],
)

# -------------------------------------------------
# CORS Configuration
# -------------------------------------------------
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173",
                   "http://localhost:8000", "http://127.0.0.1:8000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# -------------------------------------------------
# Domain Exception Handlers
# -------------------------------------------------
@app.exception_handler(NotFoundException)
async def not_found_handler(request: Request, exc: NotFoundException):
    return JSONResponse(
        status_code=404,
        content={"error": exc.message, "code": exc.code, "details": exc.details},
    )


@app.exception_handler(ValidationException)
async def validation_handler(request: Request, exc: ValidationException):
    return JSONResponse(
        status_code=422,
        content={"error": exc.message, "code": exc.code, "details": exc.details},
    )


@app.exception_handler(MarketDataException)
async def market_data_handler(request: Request, exc: MarketDataException):
    return JSONResponse(
        status_code=503,
        content={"error": exc.message, "code": exc.code, "details": exc.details},
    )


@app.exception_handler(TradeSenseException)
async def tradesense_handler(request: Request, exc: TradeSenseException):
    return JSONResponse(
        status_code=400,
        content={"error": exc.message, "code": exc.code, "details": exc.details},
    )


# -------------------------------------------------
# Global Exception Handler
# -------------------------------------------------
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={
            "error": "Internal Server Error",
            "details": str(exc) if DEBUG else None,
        },
    )


# -------------------------------------------------
# Custom Swagger / OpenAPI Configuration
# -------------------------------------------------
def custom_openapi():
    if app.openapi_schema:
        return app.openapi_schema

    openapi_schema = get_openapi(
        title=APP_NAME,
        version=app.version,
        description="TradeSense AI backend services",
        terms_of_service=app.terms_of_service,
        contact=app.contact,
        license_info=app.license_info,
        routes=app.routes,)

    # Optional: API Logo in Swagger
    openapi_schema["info"]["x-logo"] = {
        "url": "https://tradesenseai.com/logo.png"
    }

    app.openapi_schema = openapi_schema
    return app.openapi_schema


app.openapi = custom_openapi


# -------------------------------------------------
# Media
# -------------------------------------------------

MEDIA_DIR = "media/profile_images"
os.makedirs(MEDIA_DIR, exist_ok=True)

# Serve media folder
app.mount("/media", StaticFiles(directory="media"), name="media")

# -------------------------------------------------
# API Routers
# -------------------------------------------------
api_router = APIRouter(tags=["API"])


@api_router.get("/health")
def health_check():
    return {"status": "ok"}


app.include_router(api_router, prefix="/api/v1")
app.include_router(candle_router, prefix="/api/v1")
app.include_router(settings_router, prefix="/api/v1")
app.include_router(strategy_router, prefix="/api/v1")
app.include_router(market_ws_router, prefix="/api/v1")
app.include_router(options_router, prefix="/api/v1")
app.include_router(backtest_router, prefix="/api/v1")
app.include_router(live_market_router, prefix="/api/v1")
app.include_router(paper_journal_router, prefix="/api/v1")
