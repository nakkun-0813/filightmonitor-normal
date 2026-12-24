"""
main.py: ローカル開発・FastAPI実行エントリーポイント
templates/ 配下のフロントエンド（index.html / board.html / flight-engine.js）と
proxy.php 互換エンドポイント、および /api/flights を提供する。
"""

from pathlib import Path
import re
from typing import Optional
from fastapi import FastAPI, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.templating import Jinja2Templates
import uvicorn
from constants import MIN_RADIUS_NM, MAX_RADIUS_NM, SEARCH_RADIUS_NM
from engine import UniversalFlightEngine

BASE_DIR = Path(__file__).resolve().parent
TEMPLATES_DIR = BASE_DIR / "templates"
templates = Jinja2Templates(directory=str(TEMPLATES_DIR))

app = FastAPI(title="Universal Flight Board")
engine = UniversalFlightEngine()


@app.get("/", response_class=HTMLResponse)
@app.get("/index.html", response_class=HTMLResponse)
async def setup(request: Request):
    return templates.TemplateResponse(request=request, name="index.html")


@app.get("/board", response_class=HTMLResponse)
@app.get("/board.html", response_class=HTMLResponse)
async def board(request: Request):
    return templates.TemplateResponse(request=request, name="board.html")


@app.get("/flight-engine.js")
async def flight_engine_js():
    return FileResponse(TEMPLATES_DIR / "flight-engine.js", media_type="application/javascript")


@app.get("/proxy.php")
async def proxy_endpoint(
    type: str = Query("flights"),
    lat: Optional[str] = Query(None),
    lon: Optional[str] = Query(None),
    radius: Optional[str] = Query(None),
    cs: Optional[str] = Query(None),
):
    if type == "flights":
        try:
            lat_f = float(lat) if lat is not None else None
            lon_f = float(lon) if lon is not None else None
        except ValueError:
            return JSONResponse({"error": "Invalid coordinates"}, status_code=400)

        if lat_f is None or lon_f is None or not (-90.0 <= lat_f <= 90.0 and -180.0 <= lon_f <= 180.0):
            return JSONResponse({"error": "Invalid coordinates"}, status_code=400)

        if radius is not None and radius != "":
            try:
                radius_i = int(radius)
            except ValueError:
                return JSONResponse({"error": "Invalid radius"}, status_code=400)
            if not (MIN_RADIUS_NM <= radius_i <= MAX_RADIUS_NM):
                return JSONResponse({"error": "Invalid radius"}, status_code=400)
        else:
            radius_i = SEARCH_RADIUS_NM

        status, payload = await engine.proxy_flights(lat_f, lon_f, radius_i)
        return JSONResponse(payload, status_code=status)

    if type == "route":
        clean_cs = re.sub(r"[^A-Z0-9]", "", (cs or "").upper())
        if not (2 <= len(clean_cs) <= 12):
            return JSONResponse({"error": "Invalid callsign"}, status_code=400)
        status, payload = await engine.proxy_route(clean_cs)
        return JSONResponse(payload, status_code=status)

    return JSONResponse({"error": "Unknown type"}, status_code=400)


@app.get("/api/flights")
async def api_flights(
    lat: float = Query(..., ge=-90.0, le=90.0),
    lon: float = Query(..., ge=-180.0, le=180.0),
    bearings: str = Query(""),
):
    b_list = [b.strip() for b in bearings.split(",") if b.strip()] if bearings else []
    window_flights, other_flights, weather, apt_code, apt_name = await engine.update_flights(lat, lon, b_list)
    return {
        "window_flights": window_flights,
        "other_flights": other_flights,
        "weather": weather,
        "apt_code": apt_code,
        "apt_name": apt_name,
    }


if __name__ == "__main__":
    print("=" * 65)
    print(" ✈️ Universal Flight Board (Localhost: 8001)")
    print(" 🌐 URL: http://localhost:8001")
    print("=" * 65)
    uvicorn.run("main:app", host="0.0.0.0", port=8001, reload=True)