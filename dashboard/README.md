# Dashboard

Static HTML, CSS and JS. No build step. Chart.js 4.4.7 is vendored in `vendor/`, so charts work without internet (the page falls back to system fonts if Google Fonts can't load).

## Run it

On the server VM, from the repo root:

```bash
python3 -m http.server 8080 --directory dashboard
```

Open `http://<server-ip>:8080`. Port 8080 needs to be open in the firewall (Daniel). The API must be running on port 5000.

By default the page calls the API on the same host at port 5000. To point it somewhere else, edit `config.js`:

```js
window.MONITOR_CONFIG = { apiUrl: "http://10.0.0.5:5000", refreshSeconds: 15, staleAfterSeconds: 60 };
```

The view is saved in the URL (`#range=24h&vm=vm1`), so a link opens the same VM and range.

## What it calls

| Call | When |
|---|---|
| `GET /vms`, `GET /alerts`, `GET /thresholds` | every 15 s |
| `GET /metrics?vm_id=&from=&to=` | when the VM or time range changes, then on a timer (15 s for 1 h, 60 s for 24 h, 5 min for 7 d) |
| `PUT /thresholds` | Save in the Thresholds dialog |

## Behavior worth knowing

- **The API caps `/metrics` at 1000 rows.** At 15 s readings that is about 4 hours, so 24 h and 7 d are fetched in 3 h windows (about 9 and 50 requests on first load). Finished windows are cached, so refreshes only fetch the newest one. A window that comes back full is split and refetched.
- **24 h and 7 d charts show the highest reading in each time bucket**, so a short spike stays visible. The History line says when this is happening.
- **Alerts are grouped.** The API records one alert per reading over a limit, so repeats on the same VM and metric within 90 s become one incident. Untick "Group repeats" for the raw list.
- **`/alerts` returns only the latest 100.** If the selected range reaches past that, the panel says so.
- **A VM with no reading for 60 s is marked stale** and its numbers are dimmed.
- **If the API is down**, a banner appears and the last data stays on screen.
- VM names come from whatever a collector sends, so everything is written with `textContent`, never `innerHTML`.
