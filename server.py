#!/usr/bin/env python3
"""OpenShelf demo server. Python standard library only; nothing to install.

Serves the built UI (web/dist) and two back ends the UI can switch between:

  /mock/...    a simulated OpenShelf cabinet that answers like the real one's API
               (GET /api/storage/grid, /api/storage/items, POST /api/robot/commands, ...).
               Commands take a few seconds and move through phases so the UI can animate them.
  /device/...  a pass-through proxy to a real OpenShelf (e.g. http://192.168.1.16:8000), so the
               browser has no CORS problems. Set its address in the UI, or with --device.

    python3 server.py                                  # mock only, http://127.0.0.1:8090
    python3 server.py --device http://192.168.1.16:8000
    python3 server.py --host 0.0.0.0                   # reachable from other machines (tablet, etc.)
    python3 server.py --sim-only --host 0.0.0.0        # public hosting: simulator only, no device routes

--sim-only (or OPENSHELF_SIM_ONLY=1) is for a public link: it refuses /device/..., Sync and setting a device
address, so the server can't be used to reach a cabinet or any other address. PORT and HOST in the environment
set the defaults for --port and --host (hosting services set PORT).

A cabinet in production mode needs a login: set OPENSHELF_EMAIL and OPENSHELF_PIN and the proxy logs in and
refreshes the token itself (or set OPENSHELF_TOKEN to a token you got yourself). The proxy forwards only the
routes the UI uses, and only the store_item and retrieve_item commands.
"""

from __future__ import annotations

import argparse
import copy
import itertools
import json
import mimetypes
import os
import random
import re
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "web" / "dist"

# ------------------------------------------------------------------------------------------------
# Mock cabinet
# ------------------------------------------------------------------------------------------------

# (shelf_idx, cell width, length, height in mm, number of cells). Shelf 0 is the bottom one.
LAYOUT = {
    "front_module": [(0, 145, 145, 235, 3), (1, 115, 145, 185, 4), (2, 85, 145, 185, 6),
                     (3, 85, 145, 135, 6), (4, 85, 145, 85, 6), (5, 85, 145, 85, 6)],
    "back_module": [(0, 145, 145, 235, 3), (1, 85, 145, 185, 6), (2, 85, 145, 135, 6),
                    (3, 85, 145, 85, 6), (4, 85, 145, 85, 6), (5, 85, 145, 85, 6)],
}
# Cells out of use on the real cabinet (light-curtain trips / boxes stuck), mirrored here.
DISABLED = {("front_module", 5, 4), ("back_module", 0, 0)}

BOX = {"plate": (85, 145, 85), "deep": (85, 145, 135), "tips": (85, 145, 185), "bottle": (90, 90, 160)}
SEED = [  # name, box, (side, shelf, cell) or None, grams
    ("opentrons_flex_96_tiprack_1000ul 1", "tips", ("front_module", 2, 0), 412),
    ("opentrons_flex_96_tiprack_1000ul 2", "tips", ("front_module", 2, 1), 409),
    ("opentrons_flex_96_filtertiprack_200ul 1", "tips", ("front_module", 2, 2), 377),
    ("opentrons_flex_96_tiprack_50ul 1", "tips", ("back_module", 1, 3), 361),
    ("vwr_96_wellplate_2000ul 1", "deep", ("front_module", 3, 0), 118),
    ("thermoscientificnunc_96_wellplate_2000ul 1", "deep", ("back_module", 2, 1), 121),
    ("biorad_96_wellplate_200ul_pcr 1", "plate", ("front_module", 4, 0), 38),
    ("biorad_96_wellplate_200ul_pcr 2", "plate", ("front_module", 4, 1), 38),
    ("biorad_96_wellplate_200ul_pcr 3", "plate", ("front_module", 5, 0), 38),
    ("corning_96_wellplate_360ul_flat 1", "plate", ("back_module", 3, 2), 54),
    ("nest_12_reservoir_22ml 1", "plate", ("back_module", 4, 1), 66),
    ("pcr_plate_spare", "plate", None, 38),
    # so every shelf is stocked
    ("vwr_96_wellplate_2000ul 2", "deep", ("front_module", 0, 0), 118),
    ("buffer_bottle_1", "bottle", ("front_module", 0, 2), 640),
    ("opentrons_flex_96_tiprack_200ul 1", "tips", ("front_module", 1, 1), 372),
    ("opentrons_flex_96_filtertiprack_1000ul 1", "tips", ("back_module", 0, 1), 418),
    ("biorad_96_wellplate_200ul_pcr 4", "plate", ("back_module", 5, 3), 38),
]


def upca(seed: int) -> str:
    """A valid 12-digit UPC-A (11 digits + check digit)."""
    body = f"{(seed * 7919 + 40000000000) % 100000000000:011d}"
    odd = sum(int(d) for d in body[0::2])
    even = sum(int(d) for d in body[1::2])
    return body + str((10 - (odd * 3 + even) % 10) % 10)


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime()) + f".{int(time.time() * 1000) % 1000:03d}"


class HttpError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class MockCabinet:
    def __init__(self):
        self.lock = threading.RLock()
        self.speed = 1.0
        self.reset()

    # ---- state ---------------------------------------------------------------------------------
    def reset(self):
        with self.lock:
            self.items: dict[str, dict] = {}
            self.io: str | None = None  # barcode of what sits in the input box
            self.io_unknown_grams = 0.0  # something placed that has no record yet
            self.commands: dict[str, dict] = {}
            self.current: str | None = None
            self.ids = itertools.count(1)
            snap = load_snapshot()
            if snap:
                try:
                    self._load_snapshot(snap)
                    return
                except Exception as e:  # noqa: BLE001 -- a bad snapshot falls back to the built-in layout
                    print(f"snapshot not used ({type(e).__name__}: {e}); using the built-in layout")
                    self.items = {}
            # layout: {side: [(shelf_idx, [(cell_idx, (w, l, h)), ...]), ...]}
            self.layout = {side: [(shelf, [(c, (w, ln, h)) for c in range(n)]) for shelf, w, ln, h, n in shelves]
                           for side, shelves in LAYOUT.items()}
            self.disabled = set(DISABLED)
            self.source = "built-in"
            for i, (name, box, loc, grams) in enumerate(SEED):
                w, ln, h = BOX[box]
                code = upca(i + 1)
                self.items[code] = {
                    "barcode": code, "upca": code, "name": name,
                    "dimensions": {"width": w, "length": ln, "height": h}, "weight": grams,
                    "locations": [dict(zip(("side", "shelf_idx", "cell_idx"), loc))] if loc else [],
                    "created_at": now_iso(),
                }

    def _load_snapshot(self, snap: dict):
        """The layout and inventory of a synced machine (snapshots/latest.json, written by /demo/sync)."""
        grid = snap["grid"]
        layout, disabled, cell_items = {}, set(), []
        for side in ("front_module", "back_module"):
            shelves = []
            for i, sh in enumerate(grid.get(side) or []):
                shelf = int(sh.get("shelf_idx", i))
                cells = []
                for j, c in enumerate(sh.get("cells") or []):
                    idx = int(c.get("cell_idx", j))
                    d = c.get("dimensions") or {}
                    dims = (float(d.get("width", 85)), float(d.get("length", 145)), float(d.get("height", 85)))
                    cells.append((idx, dims))
                    if str(c.get("status", "")).lower() in ("disabled", "maintenance"):
                        disabled.add((side, shelf, idx))
                    if c.get("item"):
                        cell_items.append(((side, shelf, idx), c["item"]))
                shelves.append((shelf, sorted(cells)))
            layout[side] = sorted(shelves)
        if not any(layout.values()):
            raise ValueError("the snapshot has no shelves")
        self.layout, self.disabled = layout, disabled
        raw = snap.get("items")
        raw = raw.get("items", []) if isinstance(raw, dict) else (raw or [])
        for it in raw:
            code = str(it.get("barcode") or it.get("upca") or "")
            if not code:
                continue
            d = it.get("dimensions") or {}
            locs = [{"side": l.get("side"), "shelf_idx": int(l.get("shelf_idx")), "cell_idx": int(l.get("cell_idx"))}
                    for l in (it.get("locations") or []) if l.get("side") in ("front_module", "back_module")]
            self.items[code] = {"barcode": code, "upca": code, "name": str(it.get("name") or code),
                                "dimensions": {k: float(d.get(k, v)) for k, v in (("width", 85), ("length", 145), ("height", 85))},
                                "weight": it.get("weight"), "locations": locs, "created_at": now_iso()}
        for (side, shelf, idx), ci in cell_items:  # occupied cells with no item record
            if self._occupant(side, shelf, idx):
                continue
            code = str(ci.get("barcode") or ci.get("upca") or f"9{len(self.items):011d}")
            d = ci.get("dimensions") or {}
            self.items.setdefault(code, {"barcode": code, "upca": code, "name": code,
                                         "dimensions": {k: float(d.get(k, v)) for k, v in (("width", 85), ("length", 145), ("height", 85))},
                                         "weight": ci.get("weight"), "locations": [], "created_at": now_iso()})
            self.items[code]["locations"] = [{"side": side, "shelf_idx": shelf, "cell_idx": idx}]
        self.source = f"synced {snap.get('taken_at', '')}".strip()

    def _cells(self):
        for side, shelves in self.layout.items():
            for shelf, cells in shelves:
                for c, dims in cells:
                    yield side, shelf, c, dims

    def _occupant(self, side, shelf, cell):
        for it in self.items.values():
            for loc in it["locations"]:
                if (loc["side"], loc["shelf_idx"], loc["cell_idx"]) == (side, shelf, cell):
                    return it
        return None

    def _cell_dims(self, side, shelf, cell):
        for s, sh, c, dims in self._cells():
            if (s, sh, c) == (side, shelf, cell):
                return dims
        return None

    def grid(self):
        with self.lock:
            out = {}
            for side, shelves in self.layout.items():
                out[side] = []
                for shelf, cell_list in shelves:
                    cells = []
                    for c, (w, ln, h) in cell_list:
                        occ = self._occupant(side, shelf, c)
                        status = "disabled" if (side, shelf, c) in self.disabled else ("occupied" if occ else "available")
                        cells.append({"cell_idx": c, "status": status,
                                      "dimensions": {"width": w, "length": ln, "height": h},
                                      "item_barcode": occ["barcode"] if occ else None})
                    out[side].append({"shelf_idx": shelf, "cells": cells})
            return out

    def list_items(self):
        with self.lock:
            return [copy.deepcopy(i) for i in self.items.values()]

    def scale(self):
        with self.lock:
            g = self.io_unknown_grams
            if self.io and self.io in self.items:
                g = float(self.items[self.io].get("weight") or 75)
            jitter = random.uniform(-0.4, 0.4) if g else random.uniform(-0.2, 0.2)
            return {"weight_grams": round(g + jitter, 1), "status": {"stable": True, "zero": g == 0},
                    "occupied": g > 5}

    # ---- records -------------------------------------------------------------------------------
    def create_item(self, body):
        code = str(body.get("barcode") or body.get("upca") or "").strip()
        name = str(body.get("name") or "").strip()
        if not re.fullmatch(r"\d{6,14}", code):
            raise HttpError(422, "invalid_barcode", "barcode must be 6-14 digits")
        if not name:
            raise HttpError(422, "invalid_name", "name is required")
        d = body.get("dimensions") or {}
        try:
            dims = {k: float(d[k]) for k in ("width", "length", "height")}
        except (KeyError, TypeError, ValueError):
            raise HttpError(422, "invalid_dimensions", "dimensions {width, length, height} in mm are required")
        with self.lock:
            if code in self.items:
                raise HttpError(409, "item_exists", f"an item with barcode {code} exists")
            if len(self.items) >= MAX_ITEMS:
                raise HttpError(409, "too_many_items", "the simulator is full of records: press Reset")
            it = {"barcode": code, "upca": code, "name": name, "dimensions": dims,
                  "weight": float(body.get("weight") or 0) or None, "locations": [], "created_at": now_iso()}
            self.items[code] = it
            return copy.deepcopy(it)

    def update_item(self, code, body):
        with self.lock:
            it = self.items.get(code)
            if not it:
                raise HttpError(404, "item_not_found", f"no item with barcode {code}")
            if "name" in body:
                name = str(body["name"] or "").strip()
                if not name:
                    raise HttpError(422, "invalid_name", "name can't be empty")
                it["name"] = name
            return copy.deepcopy(it)

    def delete_item(self, code):
        with self.lock:
            it = self.items.get(code)
            if not it:
                raise HttpError(404, "item_not_found", f"no item with barcode {code}")
            if it["locations"]:
                raise HttpError(409, "item_stored", "the item is stored: retrieve it first")
            if self.io == code:
                raise HttpError(409, "item_in_io_box", "the item is in the input box")
            del self.items[code]

    # ---- the person at the input box (mock only) -----------------------------------------------
    def io_place(self, body):
        with self.lock:
            if self.io or self.io_unknown_grams:
                raise HttpError(409, "io_box_occupied", "something is already in the input box")
            code = str(body.get("barcode") or "")
            if code and code in self.items:
                self.io = code
            else:
                self.io_unknown_grams = float(body.get("weight") or 50)

    def io_clear(self):
        with self.lock:
            self.io, self.io_unknown_grams = None, 0.0

    # ---- robot commands ------------------------------------------------------------------------
    def _fits(self, dims, cell_dims):
        return all(float(dims[k]) <= cd + 0.01 for k, cd in zip(("width", "length", "height"), cell_dims))

    def _pick_cell(self, dims):
        best = None
        for side, shelf, c, cd in self._cells():
            if (side, shelf, c) in self.disabled or self._occupant(side, shelf, c) or not self._fits(dims, cd):
                continue
            key = (cd[0] * cd[1] * cd[2], 0 if side == "front_module" else 1, shelf, c)
            if best is None or key < best[0]:
                best = (key, {"side": side, "shelf_idx": shelf, "cell_idx": c})
        return best[1] if best else None

    def _find(self, item):
        code = str((item or {}).get("barcode") or (item or {}).get("upca") or "")
        if code:
            return self.items.get(code)
        name = str((item or {}).get("name") or "").lower()
        m = [i for i in self.items.values() if i["name"].lower() == name]
        return m[0] if len(m) == 1 else None

    def command(self, body):
        cmd = body.get("command")
        if cmd not in ("store_item", "retrieve_item", "home"):
            raise HttpError(422, "unknown_command", f"unknown command {cmd!r}")
        with self.lock:
            if self.current and self.commands[self.current]["status"] in ("queued", "running", "awaiting_ack"):
                raise HttpError(409, "robot_busy", "the robot is running another command")
            item, loc = None, body.get("location") or None
            if cmd == "store_item":
                item = self._find(body.get("item"))
                it_in = body.get("item") or {}
                if item is None and it_in.get("barcode") and it_in.get("name") and it_in.get("dimensions"):
                    self.create_item(it_in)  # enrolment inside the store command, as the real API allows
                    item = self._find(it_in)
                if item is None:
                    raise HttpError(404, "item_not_found", "no item record: create it first (POST /api/storage/items)")
                if item["locations"]:
                    raise HttpError(409, "item_already_stored", f"{item['name']} is already stored")
                if self.io != item["barcode"] and not self.io_unknown_grams:
                    raise HttpError(409, "io_box_empty", "the input box is empty: put the item in first")
                if loc:
                    key = (loc.get("side"), loc.get("shelf_idx"), loc.get("cell_idx"))
                    cd = self._cell_dims(*key)
                    if cd is None:
                        raise HttpError(404, "cell_not_found", f"no cell {key}")
                    if key in self.disabled:
                        raise HttpError(409, "cell_disabled", "that cell is out of use")
                    if self._occupant(*key):
                        raise HttpError(409, "cell_occupied", "that cell is occupied")
                    if not self._fits(item["dimensions"], cd):
                        raise HttpError(409, "cell_too_small", "the item doesn't fit that cell")
                    loc = {"side": key[0], "shelf_idx": key[1], "cell_idx": key[2]}
                else:
                    loc = self._pick_cell(item["dimensions"])
                    if loc is None:
                        raise HttpError(409, "no_free_cell", "no free cell fits this item")
                if self.io_unknown_grams:  # what was put in becomes this item
                    self.io, self.io_unknown_grams = item["barcode"], 0.0
            elif cmd == "retrieve_item":
                item = self._find(body.get("item") or {"barcode": body.get("barcode")})
                if item is None:
                    raise HttpError(404, "item_not_found", "no such item")
                if not item["locations"]:
                    raise HttpError(409, "item_not_stored", f"{item['name']} is not stored")
                if self.io or self.io_unknown_grams:
                    raise HttpError(409, "io_box_occupied", "the input box is occupied: empty it first")
                loc = item["locations"][0]
            cid = f"cmd-{next(self.ids):04d}"
            rec = {"id": cid, "command_id": cid, "request_id": body.get("request_id"), "message": "success",
                   "command": cmd, "status": "queued", "phase": "Queued", "stage": "home",
                   "item": {"barcode": item["barcode"], "name": item["name"]} if item else None,
                   "location": loc, "result": None, "error": None,
                   "created_at": now_iso(), "updated_at": now_iso(), "progress": 0.0}
            self.commands[cid] = rec
            self.current = cid
        threading.Thread(target=self._run, args=(cid,), daemon=True).start()
        return copy.deepcopy(rec)

    def _phases(self, rec):
        loc = rec["location"] or {}
        where = (f"{'front' if loc.get('side') == 'front_module' else 'back'} module, "
                 f"shelf {loc.get('shelf_idx')}, cell {loc.get('cell_idx')}")
        if rec["command"] == "store_item":
            return [("Checking the input box", "io", 0.7), ("Picking up from the input box", "io", 1.6),
                    (f"Carrying to {where}", "travel_cell", 2.0), ("Placing in the cell", "cell", 1.5),
                    ("Returning home", "home", 1.2)]
        if rec["command"] == "retrieve_item":
            return [(f"Moving to {where}", "travel_cell", 2.0), ("Picking from the cell", "cell", 1.5),
                    ("Carrying to the input box", "travel_io", 1.9), ("Placing in the input box", "io", 1.3),
                    ("Weighing", "io", 0.6), ("Returning home", "home", 1.0)]
        return [("Homing", "home", 2.0)]

    def _run(self, cid):
        with self.lock:
            rec = self.commands[cid]
            rec["status"] = "running"
        phases = self._phases(rec)
        total = sum(p[2] for p in phases)
        done = 0.0
        for label, stage, dur in phases:
            with self.lock:
                rec.update(phase=label, stage=stage, updated_at=now_iso(), progress=round(done / total, 3))
                if rec["command"] == "store_item" and stage == "travel_cell" and self.io == rec["item"]["barcode"]:
                    self.io = None  # it left the input box
                if rec["command"] == "retrieve_item" and stage == "cell":
                    pass
            time.sleep(dur / max(self.speed, 0.1))
            done += dur
            with self.lock:
                if rec["command"] == "retrieve_item" and label.startswith("Picking"):
                    it = self.items.get(rec["item"]["barcode"])
                    if it:
                        it["locations"] = []  # it is on the gripper now
                if rec["command"] == "retrieve_item" and label.startswith("Placing"):
                    self.io = rec["item"]["barcode"]
                if rec["command"] == "store_item" and label.startswith("Placing"):
                    it = self.items.get(rec["item"]["barcode"])
                    if it:
                        it["locations"] = [dict(rec["location"])]
        with self.lock:
            it = self.items.get((rec.get("item") or {}).get("barcode") or "")
            rec.update(status="succeeded", phase="Done", stage="home", progress=1.0, updated_at=now_iso(),
                       result={"location": rec["location"],
                               **({"weight": it.get("weight") or 75} if it and rec["command"] == "retrieve_item" else {})})

    def get_command(self, cid):
        with self.lock:
            rec = self.commands.get(cid)
            if not rec:
                raise HttpError(404, "command_not_found", f"no command {cid}")
            return copy.deepcopy(rec)

    def status(self):
        with self.lock:
            cur = self.commands.get(self.current) if self.current else None
            busy = bool(cur and cur["status"] in ("queued", "running", "awaiting_ack"))
            return {"state": "busy" if busy else "idle", "current_command": copy.deepcopy(cur) if busy else None,
                    "io_box": {"occupied": bool(self.io or self.io_unknown_grams), "barcode": self.io},
                    "mode": "mock", "speed": self.speed, "layout_source": self.source}


SNAP_DIR = ROOT / "snapshots"


def load_snapshot() -> dict | None:
    f = SNAP_DIR / "latest.json"
    try:
        return json.loads(f.read_text()) if f.is_file() else None
    except (OSError, json.JSONDecodeError):
        return None


MOCK = MockCabinet()

# The mock's own API description, so the UI's feature detection works the same against mock and device.
MOCK_OPENAPI = {
    "openapi": "3.0.0", "info": {"title": "OpenShelf (mock)", "version": "demo"},
    "paths": {
        "/api/storage/grid": {"get": {}},
        "/api/storage/items": {"get": {}, "post": {}},
        "/api/storage/items/update": {"post": {}},
        "/api/storage/items/delete": {"post": {}},
        "/api/robot/commands": {"post": {}},
        "/api/robot/commands/{command_id}": {"get": {}},
        "/api/robot/status": {"get": {}},
        "/api/robot/debug/scale": {"get": {}},
    },
}


def mock_route(method: str, path: str, body: dict):
    """(status, payload) for a /mock/... request; path is without the /mock prefix."""
    m = MOCK
    if path == "/openapi.json" and method == "GET":
        return 200, MOCK_OPENAPI
    if path == "/api/storage/grid" and method == "GET":
        return 200, m.grid()
    if path == "/api/storage/items":
        if method == "GET":
            return 200, m.list_items()
        if method == "POST":
            return 201, m.create_item(body)
    if path == "/api/storage/items/update" and method == "POST":
        return 200, m.update_item(str(body.get("barcode") or ""), body)
    if path == "/api/storage/items/delete" and method == "POST":
        m.delete_item(str(body.get("barcode") or ""))
        return 200, {"message": "deleted"}
    mm = re.fullmatch(r"/api/storage/items/([^/]+)", path)
    if mm:
        if method in ("PUT", "PATCH"):
            return 200, m.update_item(mm.group(1), body)
        if method == "DELETE":
            m.delete_item(mm.group(1))
            return 200, {"deleted": mm.group(1)}
    if path == "/api/robot/commands" and method == "POST":
        return 202, m.command(body)
    mm = re.fullmatch(r"/api/robot/commands/([^/]+)", path)
    if mm and method == "GET":
        return 200, m.get_command(mm.group(1))
    if path == "/api/robot/status" and method == "GET":
        return 200, m.status()
    if path == "/api/robot/debug/scale" and method == "GET":
        return 200, m.scale()
    # mock-only controls: the person at the input box, reset, speed
    if path == "/sim/io/place" and method == "POST":
        m.io_place(body)
        return 200, m.status()
    if path == "/sim/io/clear" and method == "POST":
        m.io_clear()
        return 200, m.status()
    if path == "/sim/reset" and method == "POST":
        m.reset()
        return 200, {"ok": True}
    if path == "/sim/speed" and method == "POST":
        m.speed = max(0.25, min(8.0, float(body.get("speed") or 1)))
        return 200, {"speed": m.speed}
    raise HttpError(404, "not_found", f"{method} {path} is not part of the mock")


# ------------------------------------------------------------------------------------------------
# HTTP
# ------------------------------------------------------------------------------------------------

CONFIG = {"device": os.environ.get("OPENSHELF_URL", ""), "token": os.environ.get("OPENSHELF_TOKEN", ""),
          "email": os.environ.get("OPENSHELF_EMAIL", ""), "pin": os.environ.get("OPENSHELF_PIN", ""),
          "sim_only": os.environ.get("OPENSHELF_SIM_ONLY", "").lower() in ("1", "true", "yes")}
MAX_BODY = 64 * 1024  # bytes; every request body the UI sends is tiny
MAX_ITEMS = 1000  # item records the simulator keeps, so a public link can't be filled without limit

# The calls the UI makes to a live cabinet. The proxy holds a login, so it forwards nothing else: no homing,
# calibration, config, motor or power route reaches the cabinet through it.
DEVICE_ROUTES = [("GET", r"/openapi\.json"), ("GET", r"/api/storage/grid"), ("GET", r"/api/storage/items"),
                 ("POST", r"/api/storage/items"), ("POST", r"/api/storage/items/update"),
                 ("POST", r"/api/storage/items/delete"), ("GET", r"/api/robot/debug/scale"),
                 ("POST", r"/api/robot/commands"), ("GET", r"/api/robot/commands/[^/]+"),
                 ("POST", r"/api/robot/safety/acknowledge")]
DEVICE_COMMANDS = ("store_item", "retrieve_item")

AUTH = {"access": "", "refresh": "", "expires": 0.0, "blocked_until": 0.0}
AUTH_LOCK = threading.Lock()


def _auth_post(path: str, body: dict) -> tuple[int, dict, str | None]:
    req = urllib.request.Request(CONFIG["device"] + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read() or b"{}"), None
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}"), e.headers.get("Retry-After")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise HttpError(502, "device_unreachable", f"can't reach {CONFIG['device']}: {getattr(e, 'reason', e)}")


def device_token(renew: bool = False) -> str:
    """A bearer token for the cabinet: OPENSHELF_TOKEN as given, else a login as OPENSHELF_EMAIL / OPENSHELF_PIN.

    The access token is refreshed a minute before it expires (or when `renew`), and a failed refresh logs in
    again. A failed login is not retried before the cabinet's Retry-After, so the UI's polling can't keep
    hitting the cabinet's login back-off."""
    if CONFIG["token"] or not CONFIG["email"]:
        return CONFIG["token"]
    with AUTH_LOCK:
        if AUTH["access"] and not renew and time.time() < AUTH["expires"] - 60:
            return AUTH["access"]
        if time.time() < AUTH["blocked_until"]:
            until = time.strftime("%H:%M:%S", time.localtime(AUTH["blocked_until"]))
            raise HttpError(502, "device_login_failed", f"login to the cabinet failed; next attempt after {until}")
        status, body = 0, {}
        if AUTH["refresh"]:
            status, body, _ = _auth_post("/api/auth/refresh", {"refresh_token": AUTH["refresh"]})
        if status != 200:
            status, body, retry = _auth_post("/api/auth/login/json", {"email": CONFIG["email"], "pin": CONFIG["pin"]})
            if status != 200:
                AUTH.update(access="", refresh="", blocked_until=time.time() + float(retry or 60))
                raise HttpError(502, "device_login_failed",
                                f"login as {CONFIG['email']} failed: HTTP {status} {json.dumps(body.get('detail'))[:200]}")
            AUTH["refresh"] = body["refresh_token"]
        AUTH.update(access=body["access_token"], expires=time.time() + float(body.get("expires_in") or 1800),
                    blocked_until=0.0)
        return AUTH["access"]


def device_request(method: str, path: str, data: bytes | None = None, timeout: float = 12) -> tuple[int, bytes, str]:
    """Send one request to the cabinet with the bearer token; a 401 renews the token once and resends.

    Returns:
        (status, body, content type) of the cabinet's answer, error statuses included.
    """
    if not CONFIG["device"]:
        raise HttpError(503, "no_device", "no device address set: connect first")
    for renew in (False, True):
        req = urllib.request.Request(CONFIG["device"] + path, data=data, method=method, headers={"Accept": "application/json"})
        if data is not None:
            req.add_header("Content-Type", "application/json")
        token = device_token(renew)
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.read(), r.headers.get("Content-Type") or "application/json"
        except urllib.error.HTTPError as e:
            if e.code == 401 and not renew and CONFIG["email"] and not CONFIG["token"]:
                continue
            return e.code, e.read(), e.headers.get("Content-Type") or "application/json"
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise HttpError(502, "device_unreachable", f"can't reach {CONFIG['device']}: {getattr(e, 'reason', e)}")


def device_get(path: str, timeout: float = 15):
    status, data, _ = device_request("GET", path, timeout=timeout)
    if status >= 400:
        raise HttpError(502, "device_error", f"{path}: HTTP {status} {data[:200]!r}")
    return json.loads(data or b"null")


def sync_device() -> dict:
    """Read the connected machine's layout and inventory (GET only) and save them under snapshots/.

    snapshots/latest.json is what the simulator mirrors (on start and on Reset), and the reference for
    updating the demo's machine layout. Each sync also keeps a timestamped copy."""
    grid = device_get("/api/storage/grid")
    items = device_get("/api/storage/items")
    try:
        spec = device_get("/openapi.json")
        api = {"title": (spec.get("info") or {}).get("title"), "version": (spec.get("info") or {}).get("version"),
               "paths": sorted((spec.get("paths") or {}).keys())}
    except HttpError:
        api = None
    shelves = {s: grid.get(s) or [] for s in ("front_module", "back_module")}
    item_list = items.get("items", []) if isinstance(items, dict) else (items or [])
    stocked = set()
    for it in item_list:
        for l in it.get("locations") or []:
            stocked.add((l.get("side"), l.get("shelf_idx")))
    for side, sh in shelves.items():
        for i, shelf in enumerate(sh):
            if any(c.get("item") or str(c.get("status")) == "occupied" for c in shelf.get("cells") or []):
                stocked.add((side, shelf.get("shelf_idx", i)))
    all_shelves = [(side, shelf.get("shelf_idx", i)) for side, sh in shelves.items() for i, shelf in enumerate(sh)]
    empty = [f"{'front' if s == 'front_module' else 'back'} shelf {i}" for s, i in all_shelves if (s, i) not in stocked]
    summary = {"shelves": len(all_shelves), "cells": sum(len(x.get("cells") or []) for sh in shelves.values() for x in sh),
               "items": len(item_list), "stored": sum(1 for it in item_list if it.get("locations")),
               "empty_shelves": empty}
    taken = time.strftime("%Y-%m-%d %H:%M:%S")
    snap = {"taken_at": taken, "device": CONFIG["device"], "summary": summary, "api": api, "grid": grid, "items": items}
    SNAP_DIR.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    (SNAP_DIR / f"device-{stamp}.json").write_text(json.dumps(snap, indent=1))
    (SNAP_DIR / "latest.json").write_text(json.dumps(snap, indent=1))
    MOCK.reset()  # the simulator now mirrors this machine
    return {"saved": f"snapshots/device-{stamp}.json", "latest": "snapshots/latest.json", "taken_at": taken, "summary": summary}


class Handler(BaseHTTPRequestHandler):
    server_version = "OpenShelfDemo/1.0"

    def log_message(self, fmt, *args):  # quieter: skip the UI's polling
        if "/api/storage" in self.path or "/api/robot/commands/" in self.path or "/scale" in self.path \
                or "/api/robot/status" in self.path:
            return
        super().log_message(fmt, *args)

    def _send(self, status: int, payload, ctype="application/json"):
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise HttpError(413, "too_large", "request body too large")
        return self.rfile.read(n) if n else b""

    def _handle(self, method: str):
        url = urlparse(self.path)
        path = url.path
        try:
            if path.startswith("/mock/"):
                raw = self._body()
                body = json.loads(raw) if raw else {}
                status, payload = mock_route(method, path[len("/mock"):], body if isinstance(body, dict) else {})
                return self._send(status, payload)
            if CONFIG["sim_only"] and (path.startswith("/device/") or path == "/demo/sync"
                                       or (path == "/demo/config" and method != "GET")):
                raise HttpError(403, "sim_only", "this server runs the simulator only")
            if path.startswith("/device/"):
                return self._proxy(method, path[len("/device"):], url.query)
            if path == "/demo/sync" and method == "POST":
                return self._send(200, sync_device())
            if path == "/demo/snapshot" and method == "GET":
                snap = load_snapshot()
                return self._send(200, {"exists": bool(snap), **({k: snap.get(k) for k in ("taken_at", "device", "summary")} if snap else {})})
            if path == "/demo/config":
                if method == "POST":
                    body = json.loads(self._body() or b"{}")
                    dev = str(body.get("device") or "").strip().rstrip("/")
                    if dev and not re.match(r"^https?://", dev):
                        dev = "http://" + dev
                    if dev:  # no port given: the cabinet's API is on :8000
                        scheme, rest = dev.split("//", 1)
                        host, sep, path = rest.partition("/")
                        if not re.search(r":\d+$", host):
                            dev = f"{scheme}//{host}:8000{sep}{path}"
                    if dev != CONFIG["device"]:  # a login belongs to one cabinet
                        AUTH.update(access="", refresh="", expires=0.0, blocked_until=0.0)
                    CONFIG["device"] = dev
                return self._send(200, {"device": "" if CONFIG["sim_only"] else CONFIG["device"], "simOnly": CONFIG["sim_only"]})
            if method == "GET":
                return self._static(path)
            raise HttpError(404, "not_found", path)
        except HttpError as e:
            return self._send(e.status, {"detail": {"code": e.code, "message": e.message}})
        except json.JSONDecodeError:
            return self._send(400, {"detail": {"code": "bad_json", "message": "request body is not JSON"}})
        except Exception as e:  # noqa: BLE001
            return self._send(500, {"detail": {"code": "server_error", "message": f"{type(e).__name__}: {e}"}})

    def _proxy(self, method: str, path: str, query: str):
        if not any(m == method and re.fullmatch(p, path) for m, p in DEVICE_ROUTES):
            raise HttpError(403, "not_forwarded", f"{method} {path} is not forwarded to the cabinet")
        data = self._body() if method == "POST" else None
        if path == "/api/robot/commands":
            cmd = json.loads(data or b"{}")
            cmd = cmd.get("command") if isinstance(cmd, dict) else None
            if cmd not in DEVICE_COMMANDS:
                raise HttpError(403, "not_forwarded", f"robot command {cmd!r} is not forwarded to the cabinet")
        status, body, ctype = device_request(method, path + (f"?{query}" if query else ""), data)
        return self._send(status, body, ctype)

    def _static(self, path: str):
        if not DIST.exists():
            msg = b"<h2>UI not built</h2><p>Run <code>cd web && npm install && npm run build</code>, or ./run.sh</p>"
            return self._send(500, msg, "text/html")
        f = (DIST / path.lstrip("/")).resolve()
        if not str(f).startswith(str(DIST.resolve())) or not f.is_file():
            f = DIST / "index.html"
        ctype = mimetypes.guess_type(str(f))[0] or "application/octet-stream"
        return self._send(200, f.read_bytes(), ctype)

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_PUT(self):
        self._handle("PUT")

    def do_PATCH(self):
        self._handle("PATCH")

    def do_DELETE(self):
        self._handle("DELETE")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT") or 8090))
    ap.add_argument("--sim-only", action="store_true", default=CONFIG["sim_only"],
                    help="simulator only: refuse the device proxy, Sync and device addresses (for a public link)")
    ap.add_argument("--device", default=CONFIG["device"], help="real OpenShelf API, e.g. http://192.168.1.16:8000")
    a = ap.parse_args()
    CONFIG["sim_only"] = a.sim_only
    CONFIG["device"] = "" if a.sim_only else a.device.rstrip("/")
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    print(f"OpenShelf demo on http://{'localhost' if a.host in ('127.0.0.1', '0.0.0.0') else a.host}:{a.port}"
          + ("  (simulator only)" if CONFIG["sim_only"] else f"  (device: {CONFIG['device']})" if CONFIG["device"]
             else "  (mock; set a device in the UI)"))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
