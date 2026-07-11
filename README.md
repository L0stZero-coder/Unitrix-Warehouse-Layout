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

Admins can resize/reset/import layouts, lock protected cells, and manage users. Assistants can add/remove selected stock cells and update stock details, but locked cells, warehouse name, and grid size are admin-only.

## Features

- Drag-select warehouse grid cells, with mobile tap-to-add/remove selection and quick row/column selection
- Undo the last map/layout edit from the current session
- Zoomable `/map-image` page for viewing the whole warehouse as a visual canvas on mobile or PC
- Copy and paste selected stock and aisle cell patterns to another part of the grid
- Admin-only aisle marking for selected cells with vertical or horizontal lanes, labels, custom colours, and black endpoint blocks
- Select a whole saved aisle again from any selected aisle cell
- Mobile quick search, SKU/barcode entry, camera-image scan fallback, and stock move workflow
- Assign stock name, SKU, quantity, and colour
- Search stock or SKU
- Click legend items to reselect mapped stock areas
- Assistant logins see the legend as read-only; stock deletion is admin-only
- Download a visual PNG image of the colour-coded grid
- Shared database-backed save across devices
- Login sessions with admin and assistant roles
- Admin-only `/staff` page for user creation and username, role, or password edits with password show/hide controls
- Admin-only activity history for completed cell changes
- Admin lock/unlock controls for selected grid cells
- Periodic refresh for multi-user updates
- Import and export JSON layouts
- Export a CSV stock map
