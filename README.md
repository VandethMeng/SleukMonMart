# Sleuk Mon Mart POS

Backend and frontend are separate packages. Either side can be replaced without rewriting the other. New tenders, promotions, routes, and cashier chips load from extension folders.

## Run

```bash
npm install
npm run dev
```

- API: http://127.0.0.1:8787
- Cashier: http://127.0.0.1:5173
- Customer display: http://127.0.0.1:5173/customer

Login uses username and PIN. One starter account exists for each role: `cashier` / `1234`, `inventory` / `1357`, `manager` / `2468`, `admin` / `3579`.

## Layout

| Package | Role |
|---|---|
| `backend/` | Fastify API, SQLite ledger, hardware bridge, extension host |
| `frontend/` | React cashier and customer display. Talks to the API only |
| `shared/` | Money rules, ESC/POS helpers, and API types |
| `backend/extensions/` | Drop-in backend plugins |
| `frontend/extensions/` | Drop-in cashier UI plugins |

## Extend

Backend: add `backend/extensions/my-plugin.ts` that default-exports a `BackendExtension`. It can register a tender, a promotion, a UI slot, or an extra route. See `backend/extensions/README.md`.

Frontend: add `frontend/extensions/my-chip.tsx` that default-exports a `FrontendExtension`. Tender buttons are rendered from `GET /api/extensions`, so a backend tender appears without editing the cashier screen.

Hardware daemon, optional: `npm run daemon`, then start the backend. If port 39711 is closed, the API uses the in-process bridge.

Environment: `PRINTER_HOST`, `LABELER_HOST`, `EDC_HOST`, `PORT`.
