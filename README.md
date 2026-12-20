# epos-pos-frontend

Cashier till application for touch terminals. React + TypeScript + Vite.

Flow: **activate** (Back Office login, pick a till licence, bound to this terminal) → **catalogue sync** (`/v1/sync/pull`) → **staff PIN login** → **opening float** (when the previous End of Day was completed) → **till**.

Till features:

- Category tiles (dark teal, child categories lighter) and product tiles with button colours, search / manual barcode entry, popup notes, age-restriction prompt.
- Basket: quantities, line notes, item and basket discounts (4 modes, reasons with default %), modifiers popup (min/max per group), variable price prompt, Delete (unordered) vs Void (ordered, with void tickets), refund without receipt (reason required), refund with receipt (receipt code lookup, refundable quantities), customer attach / quick add, mandatory customer per device, dining option (Eat In / Take Away / Delivery, eat-out pricing).
- Hospitality: tabs and table plan screen (free / occupied with timer and amount), Order (kitchen/bar tickets per order channel, routed to configured order printers through the device bridge and posted to the bridge kitchen board for KDS screens), print bill, hold / recall.
- Pay screen: split tenders, keypad and quick cash, change due, integrated card through the bridge payment terminal (mock terminal), receipt print and cash drawer through the bridge.
- Cash: No Sale, petty cash, float adjustments, End of Day (checklist, totals, counted vs expected, blind EOD for roles without the report permission, printed report).
- Offline: when the server is unreachable a sale can still be paid (cash / card); it is stored on the till and pushed with `/v1/sync/push` (idempotent by clientRef) when the connection returns. Totals use the same calculation engine as the server (`src/lib/calc.ts`, ported from epos-backend).
- Settings: hardware assignment (receipt printer, drawer, terminal, customer display), test print, order printer setup wizard (type → connection → channels & copies → test), cloud sync and offline queue.
- Customer display at `/customer-display` follows the basket in real time.

Hardware is reached only through the local device bridge (epos-device-integration). Only its simulators and virtual devices have been exercised; nothing has been verified on real devices.

## Epos repositories

This project is split into separate repositories (no monorepo). They talk to each other over HTTP/WebSocket APIs only.

| Repository | Purpose | Default port |
| --- | --- | --- |
| epos-pos-frontend | Cashier till app for touch terminals, plus customer-facing screen at /customer-display | 5173 |
| epos-backoffice-frontend | Back office web app: products, inventory, staff, reports, devices, settings | 5174 |
| epos-backend | Main API (NestJS + PostgreSQL) | 4000 |
| epos-kitchen-display | Kitchen display screen for hospitality orders | 5175 |
| epos-online-ordering | Customer-facing online ordering for collection and delivery (Next.js) | 3000 |
| epos-device-integration | Local device bridge on the till machine: scanners, printers, cash drawer, scales, displays, kitchen routing, payment terminals | 4100 |

## Run

```bash
npm install
cp .env.example .env   # adjust URLs if needed
npm run dev            # http://localhost:5173
npm run build
npm run lint
```

## Environment

| Variable | Default | Description |
| --- | --- | --- |
| VITE_API_URL | http://localhost:4000/api | epos-backend base URL |
| VITE_DEVICE_SERVICE_URL | http://localhost:4100 | device bridge HTTP URL |
| VITE_DEVICE_WS_URL | ws://localhost:4100/ws | device bridge WebSocket URL |

The till keeps working with demo products when the backend or bridge is offline.
