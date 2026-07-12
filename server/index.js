import bcrypt from "bcryptjs";
import express from "express";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const dataDir = path.join(projectRoot, "data");
const databasePath = path.join(dataDir, "unitrix.sqlite");
const serveClient = process.argv.includes("--serve-client") || process.env.SERVE_CLIENT === "true";
const port = Number(process.env.PORT ?? (serveClient ? 5176 : 5177));
const SESSION_COOKIE = "unitrix_session";
const SESSION_DAYS = 7;
const DEFAULT_LAYOUT_ID = "default";
const MIN_ROWS = 1;
const MAX_ROWS = 1000;
const MIN_COLS = 1;
const MAX_COLS = 250;
const MAX_GRID_CELLS = 50000;
const DEFAULT_AISLE_COLOR = "#ffc400";
const CELL_ACTIVITY_ACTIONS = new Set(["assign_stock", "update_stock", "clear_cells", "delete_stock"]);
const baseLayoutBlueprint = JSON.parse(fs.readFileSync(path.join(projectRoot, "src", "hestonLayout.json"), "utf8"));
const BASE_CELL_TYPES = new Set([
  "storage",
  "overhead",
  "behind",
  "aisle",
  "pillar",
  "unusable",
  "entrance",
  "corridor",
  "retail",
  "office",
  "utility",
  "wc",
  "kitchen",
]);
const LOCKED_BASE_TYPES = new Set(["aisle", "pillar", "unusable", "entrance", "corridor", "retail", "office", "utility", "wc", "kitchen"]);
const NON_STOCK_BASE_TYPES = new Set(["aisle", "pillar", "unusable", "entrance", "corridor", "retail", "office", "utility", "wc", "kitchen"]);

const defaultLayout = createDefaultLayout();

fs.mkdirSync(dataDir, { recursive: true });

const SQL = await initSqlJs({
  locateFile: (file) => path.join(projectRoot, "node_modules", "sql.js", "dist", file),
});

const db = fs.existsSync(databasePath)
  ? new SQL.Database(fs.readFileSync(databasePath))
  : new SQL.Database();

db.run(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'assistant')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS layouts (
    id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    summary TEXT NOT NULL,
    user_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

seedDatabase();
saveDatabase();

const app = express();
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/auth/login", (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password ?? "");
  const user = get(
    "SELECT id, name, username, password_hash, role FROM users WHERE username = ?",
    [username],
  );

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    res.status(401).json({ error: "Invalid username or password." });
    return;
  }

  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);

  run(
    "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
    [token, user.id, expiresAt.toISOString(), now.toISOString()],
  );
  saveDatabase();
  setSessionCookie(res, token, expiresAt);

  res.json({ user: serializeUser(user) });
});

app.post("/api/auth/logout", requireAuth, (_req, res) => {
  const token = getSessionToken(_req);

  if (token) {
    run("DELETE FROM sessions WHERE token = ?", [token]);
    saveDatabase();
  }

  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.get("/api/layout", requireAuth, (_req, res) => {
  res.json({ layout: getStoredLayout() });
});

app.put("/api/layout", requireAuth, (req, res) => {
  const nextLayout = normalizeLayout(req.body?.layout);

  if (!nextLayout) {
    res.status(400).json({ error: "Invalid warehouse layout." });
    return;
  }

  const currentLayout = getStoredLayout();

  if (
    req.user.role !== "admin" &&
    (nextLayout.rows !== currentLayout.rows ||
      nextLayout.cols !== currentLayout.cols ||
      nextLayout.warehouseName !== currentLayout.warehouseName ||
      nextLayout.baseLayoutId !== currentLayout.baseLayoutId ||
      !baseCellsMatch(nextLayout.baseCells, currentLayout.baseCells) ||
      !lockedCellsMatch(nextLayout.lockedCells, currentLayout.lockedCells) ||
      !aisleCellsMatch(nextLayout.aisleCells, currentLayout.aisleCells) ||
      !lockedCellContentsMatch(nextLayout.cells, currentLayout.cells, currentLayout.lockedCells) ||
      !lockedStockDetailsMatch(nextLayout.stocks, currentLayout.stocks, currentLayout.cells, currentLayout.lockedCells) ||
      !stockRecordsPreserved(nextLayout.stocks, currentLayout.stocks))
  ) {
    res.status(403).json({ error: "Only admins can change the warehouse name, grid size, base layout, locked cells, aisle cells, or remove legend stock." });
    return;
  }

  const now = new Date().toISOString();
  run("UPDATE layouts SET state_json = ?, updated_at = ?, updated_by = ? WHERE id = ?", [
    JSON.stringify(nextLayout),
    now,
    req.user.id,
    DEFAULT_LAYOUT_ID,
  ]);
  const action = sanitizeAction(req.body?.action);

  if (CELL_ACTIVITY_ACTIONS.has(action)) {
    addAuditLog({
      action,
      entity: "layout",
      summary: sanitizeSummary(req.body?.summary),
      userId: req.user.id,
    });
  }
  saveDatabase();

  res.json({ layout: nextLayout, history: getAuditHistory() });
});

app.get("/api/history", requireAdmin, (_req, res) => {
  res.json({ history: getAuditHistory() });
});

app.get("/api/users", requireAdmin, (_req, res) => {
  res.json({
    users: all("SELECT id, name, username, role, created_at FROM users ORDER BY created_at ASC"),
  });
});

app.post("/api/users", requireAdmin, (req, res) => {
  const name = sanitizeText(req.body?.name, 80) || "Warehouse user";
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password ?? "");
  const role = req.body?.role === "admin" ? "admin" : "assistant";

  if (!username || username.length < 3) {
    res.status(400).json({ error: "Username must be at least 3 characters." });
    return;
  }

  if (password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters." });
    return;
  }

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  try {
    run(
      "INSERT INTO users (id, name, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, name, username, bcrypt.hashSync(password, 10), role, createdAt],
    );
  } catch {
    res.status(409).json({ error: "That username is already in use." });
    return;
  }

  addAuditLog({
    action: "create_user",
    entity: "user",
    summary: `Created ${role} account for ${username}`,
    userId: req.user.id,
  });
  saveDatabase();

  res.status(201).json({
    user: { id, name, username, role, created_at: createdAt },
    users: all("SELECT id, name, username, role, created_at FROM users ORDER BY created_at ASC"),
  });
});

app.patch("/api/users/:id", requireAdmin, (req, res) => {
  const id = sanitizeText(req.params.id, 80);
  const existing = get("SELECT id, name, username, role FROM users WHERE id = ?", [id]);

  if (!existing) {
    res.status(404).json({ error: "User not found." });
    return;
  }

  const username = normalizeUsername(req.body?.username);
  const role = req.body?.role === "admin" ? "admin" : "assistant";
  const password = String(req.body?.password ?? "");

  if (!username || username.length < 3) {
    res.status(400).json({ error: "Username must be at least 3 characters." });
    return;
  }

  if (password && password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters." });
    return;
  }

  if (existing.role === "admin" && role !== "admin" && getAdminCount() <= 1) {
    res.status(400).json({ error: "At least one admin account is required." });
    return;
  }

  try {
    if (password) {
      run("UPDATE users SET username = ?, password_hash = ?, role = ? WHERE id = ?", [
        username,
        bcrypt.hashSync(password, 10),
        role,
        id,
      ]);
    } else {
      run("UPDATE users SET username = ?, role = ? WHERE id = ?", [username, role, id]);
    }
  } catch {
    res.status(409).json({ error: "That username is already in use." });
    return;
  }

  addAuditLog({
    action: "update_user",
    entity: "user",
    summary: `Updated account for ${username}`,
    userId: req.user.id,
  });
  saveDatabase();

  const user = get("SELECT id, name, username, role, created_at FROM users WHERE id = ?", [id]);

  res.json({
    user,
    users: getUserList(),
  });
});

if (serveClient) {
  const distDir = path.join(projectRoot, "dist");
  app.use(express.static(distDir));
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

app.listen(port, "0.0.0.0", () => {
  const mode = serveClient ? "web app + API" : "API";
  console.log(`Unitrix ${mode} listening on http://0.0.0.0:${port}`);
});

function createDefaultLayout() {
  const expanded = expandBaseLayoutBlueprint(baseLayoutBlueprint);

  return {
    version: 1,
    baseLayoutId: baseLayoutBlueprint.baseLayoutId,
    warehouseName: sanitizeText(baseLayoutBlueprint.warehouseName, 80) || "Heston Warehouse",
    rows: clamp(Number(baseLayoutBlueprint.rows), MIN_ROWS, MAX_ROWS),
    cols: clamp(Number(baseLayoutBlueprint.cols), MIN_COLS, MAX_COLS),
    baseCells: expanded.baseCells,
    cells: {},
    lockedCells: expanded.lockedCells,
    aisleCells: {},
    stocks: [],
  };
}

function expandBaseLayoutBlueprint(blueprint) {
  const baseCells = {};
  const lockedCells = {};
  const rows = clamp(Number(blueprint.rows), MIN_ROWS, MAX_ROWS);
  const cols = clamp(Number(blueprint.cols), MIN_COLS, MAX_COLS);

  function applyCell(row, col, zone) {
    if (row < 1 || row > rows || col < 1 || col > cols || !BASE_CELL_TYPES.has(zone.type)) {
      return;
    }

    const key = `${row}:${col}`;
    const baseCell = {
      type: zone.type,
      label: sanitizeText(zone.label, 40),
    };

    if (baseCell.type === "storage" && !baseCell.label) {
      delete baseCells[key];
    } else {
      baseCells[key] = baseCell;
    }

    if (LOCKED_BASE_TYPES.has(baseCell.type)) {
      lockedCells[key] = true;
    }
  }

  (blueprint.zones ?? []).forEach((zone) => {
    (zone.ranges ?? []).forEach(([startRow, endRow, startCol, endCol]) => {
      for (let row = Number(startRow); row <= Number(endRow); row += 1) {
        for (let col = Number(startCol); col <= Number(endCol); col += 1) {
          applyCell(row, col, zone);
        }
      }
    });

    (zone.cells ?? []).forEach(([row, col]) => applyCell(Number(row), Number(col), zone));
  });

  return { baseCells, lockedCells };
}

function normalizeBaseCells(value, rows, cols) {
  if (!value || typeof value !== "object") {
    return expandBaseLayoutBlueprint(baseLayoutBlueprint).baseCells;
  }

  return Object.fromEntries(
    Object.entries(value)
      .slice(0, rows * cols)
      .flatMap(([key, rawBaseCell]) => {
        const match = /^(\d+):(\d+)$/.exec(key);
        const baseCell = normalizeBaseCell(rawBaseCell);

        if (!match || !baseCell) {
          return [];
        }

        const row = Number(match[1]);
        const col = Number(match[2]);

        if (row < 1 || row > rows || col < 1 || col > cols || (baseCell.type === "storage" && !baseCell.label)) {
          return [];
        }

        return [[key, baseCell]];
      }),
  );
}

function normalizeBaseCell(value) {
  if (!value || typeof value !== "object" || !BASE_CELL_TYPES.has(value.type)) {
    return null;
  }

  return {
    type: value.type,
    label: sanitizeText(value.label, 40),
  };
}

function getBaseCell(baseCells, key) {
  return baseCells?.[key] ?? { type: "storage", label: "" };
}

function isBaseCellStockAssignable(baseCell) {
  return !NON_STOCK_BASE_TYPES.has(baseCell.type);
}

function seedDatabase() {
  const now = new Date().toISOString();
  const userCount = get("SELECT COUNT(*) AS count FROM users")?.count ?? 0;

  if (Number(userCount) === 0) {
    run(
      "INSERT INTO users (id, name, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [
        crypto.randomUUID(),
        "Warehouse Admin",
        "admin",
        bcrypt.hashSync("Unitrix2026!", 10),
        "admin",
        now,
      ],
    );
    run(
      "INSERT INTO users (id, name, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [
        crypto.randomUUID(),
        "Warehouse Assistant",
        "assistant",
        bcrypt.hashSync("Warehouse2026!", 10),
        "assistant",
        now,
      ],
    );
  }

  const layoutCount = get("SELECT COUNT(*) AS count FROM layouts WHERE id = ?", [DEFAULT_LAYOUT_ID])?.count ?? 0;

  if (Number(layoutCount) === 0) {
    run("INSERT INTO layouts (id, state_json, updated_at, updated_by) VALUES (?, ?, ?, ?)", [
      DEFAULT_LAYOUT_ID,
      JSON.stringify(defaultLayout),
      now,
      null,
    ]);
    addAuditLog({
      action: "create_layout",
      entity: "layout",
      summary: "Created the shared warehouse layout",
      userId: null,
    });
  }
}

function requireAuth(req, res, next) {
  const token = getSessionToken(req);

  if (!token) {
    res.status(401).json({ error: "Not signed in." });
    return;
  }

  const now = new Date().toISOString();
  const session = get(
    `SELECT users.id, users.name, users.username, users.role, sessions.expires_at
     FROM sessions
     JOIN users ON users.id = sessions.user_id
     WHERE sessions.token = ?`,
    [token],
  );

  if (!session || session.expires_at <= now) {
    run("DELETE FROM sessions WHERE token = ?", [token]);
    saveDatabase();
    clearSessionCookie(res);
    res.status(401).json({ error: "Session expired." });
    return;
  }

  req.user = serializeUser(session);
  next();
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== "admin") {
      res.status(403).json({ error: "Admin access required." });
      return;
    }

    next();
  });
}

function getStoredLayout() {
  const row = get("SELECT state_json FROM layouts WHERE id = ?", [DEFAULT_LAYOUT_ID]);
  const parsed = row ? normalizeLayout(JSON.parse(row.state_json)) : null;
  return parsed ?? defaultLayout;
}

function normalizeLayout(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const rows = clamp(Number(value.rows), MIN_ROWS, MAX_ROWS);
  const cols = clamp(Number(value.cols), MIN_COLS, MAX_COLS);

  if (!Number.isFinite(rows) || !Number.isFinite(cols)) {
    return null;
  }

  if (!isGridSizeAllowed(rows, cols)) {
    return null;
  }

  if (value.baseLayoutId !== baseLayoutBlueprint.baseLayoutId || !value.baseCells) {
    return createDefaultLayout();
  }

  const stocks = Array.isArray(value.stocks)
    ? value.stocks.slice(0, 500).map((stock) => normalizeStock(stock)).filter(Boolean)
    : [];
  const stockIds = new Set(stocks.map((stock) => stock.id));
  const baseCells = normalizeBaseCells(value.baseCells, Math.round(rows), Math.round(cols));
  const cells = {};
  const lockedCells = {};
  const aisleCells = {};
  const sourceCells = value.cells && typeof value.cells === "object" ? value.cells : {};
  const sourceLockedCells = value.lockedCells && typeof value.lockedCells === "object" ? value.lockedCells : {};
  const sourceAisleCells = value.aisleCells && typeof value.aisleCells === "object" ? value.aisleCells : {};

  Object.entries(sourceCells)
    .slice(0, rows * cols)
    .forEach(([key, stockId]) => {
      const match = /^(\d+):(\d+)$/.exec(key);

      if (!match || typeof stockId !== "string" || !stockIds.has(stockId)) {
        return;
      }

      const row = Number(match[1]);
      const col = Number(match[2]);

      if (row >= 1 && row <= rows && col >= 1 && col <= cols && isBaseCellStockAssignable(getBaseCell(baseCells, key))) {
        cells[key] = stockId;
      }
    });

  Object.entries(sourceLockedCells)
    .slice(0, rows * cols)
    .forEach(([key, locked]) => {
      const match = /^(\d+):(\d+)$/.exec(key);

      if (!match || locked !== true) {
        return;
      }

      const row = Number(match[1]);
      const col = Number(match[2]);

      if (row >= 1 && row <= rows && col >= 1 && col <= cols) {
        lockedCells[key] = true;
      }
    });

  Object.entries(sourceAisleCells)
    .slice(0, rows * cols)
    .forEach(([key, aisle]) => {
      const match = /^(\d+):(\d+)$/.exec(key);

      const normalizedAisle = normalizeAisleCell(key, aisle);

      if (!match || !normalizedAisle) {
        return;
      }

      const row = Number(match[1]);
      const col = Number(match[2]);

      if (row >= 1 && row <= rows && col >= 1 && col <= cols) {
        aisleCells[key] = normalizedAisle;
        delete cells[key];
        delete lockedCells[key];
      }
    });

  return {
    version: 1,
    baseLayoutId: baseLayoutBlueprint.baseLayoutId,
    warehouseName: sanitizeText(value.warehouseName, 80) || baseLayoutBlueprint.warehouseName || "Heston Warehouse",
    rows: Math.round(rows),
    cols: Math.round(cols),
    baseCells,
    cells,
    lockedCells,
    aisleCells,
    stocks,
  };
}

function lockedCellsMatch(nextLockedCells, currentLockedCells) {
  return cellKeySetMatch(nextLockedCells, currentLockedCells);
}

function baseCellsMatch(nextBaseCells, currentBaseCells) {
  const nextEntries = Object.entries(nextBaseCells ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const currentEntries = Object.entries(currentBaseCells ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return (
    nextEntries.length === currentEntries.length &&
    nextEntries.every(
      ([key, baseCell], index) =>
        key === currentEntries[index][0] && baseCellFingerprint(baseCell) === baseCellFingerprint(currentEntries[index][1]),
    )
  );
}

function aisleCellsMatch(nextAisleCells, currentAisleCells) {
  const nextEntries = Object.entries(nextAisleCells ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const currentEntries = Object.entries(currentAisleCells ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return (
    nextEntries.length === currentEntries.length &&
    nextEntries.every(
      ([key, aisle], index) =>
        key === currentEntries[index][0] && aisleCellFingerprint(aisle) === aisleCellFingerprint(currentEntries[index][1]),
    )
  );
}

function cellKeySetMatch(nextCells, currentCells) {
  const nextKeys = Object.keys(nextCells ?? {}).sort();
  const currentKeys = Object.keys(currentCells ?? {}).sort();

  return nextKeys.length === currentKeys.length && nextKeys.every((key, index) => key === currentKeys[index]);
}

function baseCellFingerprint(baseCell) {
  const normalized = normalizeBaseCell(baseCell);
  return normalized ? JSON.stringify([normalized.type, normalized.label]) : "";
}

function normalizeAisleCell(key, value) {
  if (value === "start" || value === "middle" || value === "end" || value === "single") {
    return {
      role: value,
      direction: "vertical",
      color: DEFAULT_AISLE_COLOR,
      label: "",
      groupId: key,
    };
  }

  if (value === true) {
    return {
      role: "middle",
      direction: "vertical",
      color: DEFAULT_AISLE_COLOR,
      label: "",
      groupId: key,
    };
  }

  if (!value || typeof value !== "object") {
    return null;
  }

  const role = ["start", "middle", "end", "single"].includes(value.role) ? value.role : "middle";
  const direction = value.direction === "horizontal" ? "horizontal" : "vertical";
  const color = /^#[0-9a-f]{6}$/i.test(String(value.color ?? "")) ? String(value.color) : DEFAULT_AISLE_COLOR;

  return {
    role,
    direction,
    color,
    label: sanitizeText(value.label, 28),
    groupId: sanitizeText(value.groupId, 80) || key,
  };
}

function aisleCellFingerprint(aisle) {
  const normalized = normalizeAisleCell("", aisle);
  return normalized
    ? JSON.stringify([normalized.role, normalized.direction, normalized.color, normalized.label, normalized.groupId])
    : "";
}

function lockedCellContentsMatch(nextCells, currentCells, lockedCells) {
  return Object.keys(lockedCells ?? {}).every((key) => (nextCells?.[key] ?? null) === (currentCells?.[key] ?? null));
}

function lockedStockDetailsMatch(nextStocks, currentStocks, currentCells, lockedCells) {
  const lockedStockIds = new Set(
    Object.keys(lockedCells ?? {})
      .map((key) => currentCells?.[key])
      .filter((stockId) => typeof stockId === "string"),
  );
  const nextById = new Map((nextStocks ?? []).map((stock) => [stock.id, stock]));
  const currentById = new Map((currentStocks ?? []).map((stock) => [stock.id, stock]));

  return [...lockedStockIds].every((stockId) => stockDetailsFingerprint(nextById.get(stockId)) === stockDetailsFingerprint(currentById.get(stockId)));
}

function stockDetailsFingerprint(stock) {
  if (!stock) {
    return "";
  }

  return JSON.stringify([stock.name, stock.sku, stock.quantity, stock.zone, stock.notes, stock.color]);
}

function stockRecordsPreserved(nextStocks, currentStocks) {
  const nextIds = new Set((nextStocks ?? []).map((stock) => stock.id));
  return (currentStocks ?? []).every((stock) => nextIds.has(stock.id));
}

function normalizeStock(stock) {
  if (!stock || typeof stock !== "object") {
    return null;
  }

  const id = sanitizeText(stock.id, 80) || crypto.randomUUID();

  return {
    id,
    name: sanitizeText(stock.name, 100) || "Unnamed stock",
    sku: sanitizeText(stock.sku, 80),
    quantity: sanitizeText(stock.quantity, 40),
    zone: sanitizeText(stock.zone, 80),
    notes: sanitizeText(stock.notes, 500),
    color: /^#[0-9a-f]{6}$/i.test(String(stock.color ?? "")) ? stock.color : "#2f80ed",
    updatedAt: sanitizeText(stock.updatedAt, 40) || new Date().toISOString(),
  };
}

function addAuditLog({ action, entity, summary, userId }) {
  run("INSERT INTO audit_log (id, action, entity, summary, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
    crypto.randomUUID(),
    action,
    entity,
    summary,
    userId,
    new Date().toISOString(),
  ]);
}

function getAuditHistory() {
  return all(
    `SELECT audit_log.id,
            audit_log.action,
            audit_log.entity,
            audit_log.summary,
            audit_log.created_at AS createdAt,
            users.name AS userName,
            users.username AS username
     FROM audit_log
     LEFT JOIN users ON users.id = audit_log.user_id
     WHERE audit_log.action IN ('assign_stock', 'update_stock', 'clear_cells', 'delete_stock')
     ORDER BY audit_log.created_at DESC
     LIMIT 50`,
  );
}

function getUserList() {
  return all("SELECT id, name, username, role, created_at FROM users ORDER BY created_at ASC");
}

function getAdminCount() {
  return Number(get("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'")?.count ?? 0);
}

function saveDatabase() {
  fs.writeFileSync(databasePath, Buffer.from(db.export()));
}

function run(sql, params = []) {
  const statement = db.prepare(sql);

  try {
    statement.run(params);
  } finally {
    statement.free();
  }
}

function get(sql, params = []) {
  const statement = db.prepare(sql);

  try {
    statement.bind(params);
    return statement.step() ? statement.getAsObject() : null;
  } finally {
    statement.free();
  }
}

function all(sql, params = []) {
  const statement = db.prepare(sql);
  const rows = [];

  try {
    statement.bind(params);

    while (statement.step()) {
      rows.push(statement.getAsObject());
    }

    return rows;
  } finally {
    statement.free();
  }
}

function getSessionToken(req) {
  return parseCookies(req.headers.cookie ?? "")[SESSION_COOKIE];
}

function parseCookies(cookieHeader) {
  return cookieHeader.split(";").reduce((cookies, item) => {
    const [key, ...valueParts] = item.trim().split("=");

    if (!key) {
      return cookies;
    }

    cookies[key] = decodeURIComponent(valueParts.join("="));
    return cookies;
  }, {});
}

function setSessionCookie(res, token, expiresAt) {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`,
  );
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function serializeUser(user) {
  return {
    id: String(user.id),
    name: String(user.name),
    username: String(user.username),
    role: user.role === "admin" ? "admin" : "assistant",
  };
}

function normalizeUsername(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 40);
}

function sanitizeText(value, maxLength) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function sanitizeSummary(value) {
  return sanitizeText(value, 160) || "Updated warehouse layout";
}

function sanitizeAction(value) {
  return (
    sanitizeText(value, 40)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "") || "update_layout"
  );
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function isGridSizeAllowed(rows, cols) {
  return rows * cols <= MAX_GRID_CELLS;
}
