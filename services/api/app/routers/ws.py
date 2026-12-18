"""WebSocket connection manager and /ws/corridor + /ws/session/{session_id} endpoints."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

router = APIRouter(tags=["websocket"])


class CorridorConnectionManager:
    """Manages active /ws/corridor and /ws/session/{session_id} WebSocket subscribers."""

    def __init__(self) -> None:
        self.corridor_sockets: set[WebSocket] = set()
        self.session_sockets: dict[str, set[WebSocket]] = {}
        self._lock = asyncio.Lock()

    async def connect_corridor(self, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self._lock:
            self.corridor_sockets.add(websocket)

    async def disconnect_corridor(self, websocket: WebSocket) -> None:
        async with self._lock:
            self.corridor_sockets.discard(websocket)

    async def connect_session(self, session_id: str, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self._lock:
            self.session_sockets.setdefault(session_id, set()).add(websocket)

    async def disconnect_session(self, session_id: str, websocket: WebSocket) -> None:
        async with self._lock:
            bucket = self.session_sockets.get(session_id)
            if bucket is not None:
                bucket.discard(websocket)
                if not bucket:
                    del self.session_sockets[session_id]

    async def broadcast_corridor(self, payload: dict[str, Any]) -> None:
        async with self._lock:
            targets = list(self.corridor_sockets)
        if not targets:
            return
        dead: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        if dead:
            async with self._lock:
                for ws in dead:
                    self.corridor_sockets.discard(ws)

    async def broadcast_session(self, session_id: str, payload: dict[str, Any]) -> None:
        async with self._lock:
            targets = list(self.session_sockets.get(session_id, ()))
        if not targets:
            return
        dead: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        if dead:
            async with self._lock:
                bucket = self.session_sockets.get(session_id)
                if bucket is not None:
                    for ws in dead:
                        bucket.discard(ws)
                    if not bucket:
                        del self.session_sockets[session_id]


ws_manager = CorridorConnectionManager()


@router.websocket("/ws/corridor")
async def corridor_websocket(websocket: WebSocket) -> None:
    """Real-time fan-out stream of soft-holds, check-ins, releases, pulses, and overrides."""
    await ws_manager.connect_corridor(websocket)
    try:
        while True:
            try:
                await asyncio.wait_for(websocket.receive_text(), timeout=25.0)
            except asyncio.TimeoutError:
                await websocket.send_json(
                    {
                        "type": "PING",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    }
                )
    except WebSocketDisconnect:
        await ws_manager.disconnect_corridor(websocket)
    except Exception:
        await ws_manager.disconnect_corridor(websocket)


@router.websocket("/ws/session/{session_id}")
async def session_websocket(websocket: WebSocket, session_id: str) -> None:
    """Per-driver session channel receiving structured Trust Card assignments."""
    await ws_manager.connect_session(session_id, websocket)
    try:
        while True:
            try:
                await asyncio.wait_for(websocket.receive_text(), timeout=25.0)
            except asyncio.TimeoutError:
                await websocket.send_json(
                    {
                        "type": "PING",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    }
                )
    except WebSocketDisconnect:
        await ws_manager.disconnect_session(session_id, websocket)
    except Exception:
        await ws_manager.disconnect_session(session_id, websocket)
