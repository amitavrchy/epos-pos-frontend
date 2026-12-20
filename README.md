# epos-pos-frontend

Cashier till application for touch terminals. React + TypeScript + Vite.

The till shows a product grid, the current sale (cart) and a payment panel (Cash / Card).
It talks to **epos-backend** for business data and to the local **epos-device-integration** bridge for hardware:

- Barcode scanning: USB / wireless HID keyboard-wedge capture with scanner-vs-typing detection, optional camera scanning (BarcodeDetector API), serial scanner events over WebSocket. Scans are parsed by the bridge (EAN-13 check digit, price/weight embedded barcodes).
- Receipt printing and test print.
- Cash drawer open on cash sales / no sale.
- Scale reading for weighed products.
- Card payments through the bridge payment-terminal adapter.
- Pushes the live cart to the customer display (`/customer-display` route renders the customer-facing screen).
- Sends orders to the kitchen.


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
