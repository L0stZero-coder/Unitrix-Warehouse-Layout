# Unitrix Warehouse Layout

Interactive multi-user warehouse mapping app for assigning stock to colour-coded grid areas.

## Run locally

```bash
npm install
npm run dev
```

The app is configured for:

- PC: http://localhost:5176
- Local Wi-Fi: http://192.168.1.121:5176

`npm run dev` starts both the web app and the local API/database server. The web app runs on port `5176`; the API runs behind `/api` and stores shared data in `data/unitrix.sqlite`.

## First login

The first run creates two starter accounts:

- Admin: `admin` / `Unitrix2026!`
- Assistant: `assistant` / `Warehouse2026!`

Admins can resize/reset/import layouts, create users, and change stock placement. Assistants can view, search, select, and export the map.

## Features

- Drag-select warehouse grid cells
- Assign stock name, SKU, quantity, zone, notes, and colour
- Search stock, SKU, zone, or notes
- Click legend items to reselect mapped stock areas
- Shared database-backed save across devices
- Login sessions with admin and assistant roles
- Admin team/user creation
- Activity history showing who changed what and when
- Periodic refresh for multi-user updates
- Import and export JSON layouts
- Export a CSV stock map
