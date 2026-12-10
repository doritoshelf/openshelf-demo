# OpenShelf demo UI

A standalone demo console for the OpenShelf storage cabinet. The left side shows the cabinet in **2D or 3D** (toggle above it), drawn after the real machine: a black body with a control tower on the left (e-stop, touchscreen and the **cavity**, the green-lit input box), and the storage behind glass doors (the front module, then the back module across the aisle). The gantry in the aisle moves for every command. 3D: drag to orbit, scroll to zoom, "Doors off" to see inside. There's no public CAD for the OpenShelf, so the model is built from the storage grid plus the product photos on opshelf.com. The right side is the operator panel, where you can:

- **Inventory**: search, multi-select and retrieve items. Rename items and delete records for items that aren't stored.
- **Store**: pick a labware type or "something else", name it and say how many. Set the size (a cell size or custom W×L×H mm), and either let the cabinet choose a cell or choose one yourself (click a green cell on the left).
- **Activity**: a log of everything that happened.

Store and retrieve requests go into a queue that runs one at a time. Between jobs it asks you to put an item in the input box or take one out, as you would at the real cabinet.

## Run it

```bash
./run.sh                    # builds the UI the first time, then http://localhost:8090
```

It needs Python 3 (standard library only) and Node 18 or later. Node is only used for the build.

### Simulator vs live device

The header switch picks the back end:

- **Simulator** (default) is a mock cabinet inside `server.py`. It answers the same API as the real one, and its commands take a few seconds and move through phases. It mirrors the real cabinet's refusals: robot busy, input box occupied or empty, cell too small, cell out of use. Speed (0.5×–4×), "Auto-handle input box" and Reset are in the header.
- **Live device**: join the OpenShelf's Wi-Fi/LAN, type its address (e.g. `192.168.1.16:8000`) and press Connect. `server.py` proxies `/device/*` to it, so the browser has no CORS issues. You can also start it with `./run.sh --device http://192.168.1.16:8000`.

  A cabinet in production mode answers its data routes only after a login. Start the server with `OPENSHELF_EMAIL` and `OPENSHELF_PIN` set and it logs in (`POST /api/auth/login/json`), refreshes the 30-minute token before it lapses, and logs in again when the 7-day refresh token runs out. A refused login is not retried before the cabinet's `Retry-After`. `OPENSHELF_TOKEN` instead passes a token you got yourself, unchanged. The proxy forwards only the requests in the table below, and of the robot commands only `store_item` and `retrieve_item`; anything else gets `403 not_forwarded`.

  **Sync layout** (next to Connect) reads the machine's grid and items with GET requests only. It saves them to `snapshots/latest.json`, plus a dated copy, and reports any empty shelves. From then on the simulator mirrors that machine; Reset reloads it. Move `latest.json` away to go back to the built-in layout.

  To find the cabinet if the address changed: `openshelf.local` doesn't resolve, so look for a Raspberry Pi MAC (`2c:cf:67…`) in `arp -a` after a ping sweep.

### What the live mode sends

These match the OpenShelf OS source ([github.com/opshelf/os](https://github.com/opshelf/os)):

| Action | Request |
|---|---|
| Feature check | `GET /openapi.json` |
| Read cells | `GET /api/storage/grid` |
| Read items | `GET /api/storage/items` |
| New item record | `POST /api/storage/items {barcode, name, dimensions}` |
| Store | `POST /api/robot/commands {command: "store_item", request_id, item: {barcode, name, dimensions}, location?}`, then poll `GET /api/robot/commands/{command_id}` |
| Retrieve | `POST /api/robot/commands {command: "retrieve_item", request_id, barcode, location}`, then poll |
| Rename | `POST /api/storage/items/update {barcode, name}` |
| Delete a record | `POST /api/storage/items/delete {barcode}` (only for items that aren't stored) |
| Input-box weight | `GET /api/robot/debug/scale` (read-only) |
| Safety stop | an **Acknowledge** button appears only while a command is `awaiting_ack` |

The UI never tares the scale, never restarts the robot and never sends a command you didn't ask for.

Known real-cabinet quirks (from testing on 25 Nov 2026):
- **A chosen cell may be ignored.** The cabinet picked its own cell from the item record, so the log tells you where it actually went.
- **A retrieve is refused while the input box scale reads occupied.** Empty the box first. Don't tare it unless the box is confirmed empty.
- **A retrieve can report success with no weight** (the box stayed in its cell). The log warns you when that happens.

### Public web version (website / Webflow)

`./build-static.sh` builds a version that needs no server: the simulator runs in each visitor's browser (`web/src/sim.ts`, a port of the mock in `server.py`), so everyone gets their own cabinet and there is no Live device. It writes plain files to `docs/`, which GitHub Pages can publish as they are:

1. `./build-static.sh` (only after changing the UI; `docs/` is already built).
2. Push this folder to a GitHub repo. In the repo: **Settings → Pages → Deploy from a branch**, branch `main`, folder `/docs`. The page appears at `https://<user>.github.io/<repo>/`.
3. On the website, embed that address in an iframe (Webflow: a **Code Embed** element on a full-height section).

If you change the simulator in `server.py`, make the same change in `web/src/sim.ts`.

### Public link with the Python server (alternative)

`--sim-only` (or `OPENSHELF_SIM_ONLY=1`) runs just the simulator on the server: the Live device switch is hidden and the server refuses `/device/...`, Sync and setting a device address. `render.yaml` hosts it that way on Render (**New → Blueprint**); `web/dist` must be built and committed first. Everyone on the link shares one simulated cabinet, and the free plan sleeps after 15 minutes idle.

## Developing

`~/Desktop` is synced by iCloud Drive, which stalls and mangles `node_modules`. So `./build.sh` builds in a copy under `~/Library/Caches/openshelf-demo-web` and copies only `web/dist` back. `run.sh` calls it whenever `web/src` has changed.

```bash
./build.sh                   # rebuild the UI
python3 server.py            # API + mock on :8090
```

Files:
- `server.py`: static files, the mock cabinet (`/mock/api/...`, plus `/mock/sim/...` for the person at the input box) and the device proxy (`/device/...`).
- `web/src/api.ts`: API calls, with normalisers that accept the slightly different shapes different firmware returns.
- `web/src/sim.ts`: the simulator in the browser, for the public web version (`./build-static.sh` → `docs/`).
- `web/src/App.tsx`: state, polling and the job queue.
- `web/src/geometry.ts`: the cabinet's layout in mm, from the grid (shared by both views).
- `web/src/Cabinet.tsx`: the 2D view. `web/src/Cabinet3D.tsx`: the 3D view (three.js, loaded on first use).
- `web/src/Panels.tsx`: header, Store / Inventory / Activity, queue and prompts.
- `web/src/labware.ts`: labware types, cell sizes and colours.
