import {
  Boxes,
  Check,
  Clock,
  Database,
  Download,
  Eraser,
  FileDown,
  Grid3X3,
  Lock,
  LogIn,
  LogOut,
  MapPinned,
  Palette,
  RefreshCcw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
} from "lucide-react";
import { ChangeEvent, FormEvent, PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  createUser,
  getCurrentUser,
  getHistory,
  getLayout,
  getUsers,
  login,
  logout,
  saveLayout,
} from "./api";
import { AuditEntry, AuthUser, SaveAudit, StockDraft, StockItem, WarehouseLayout, WarehouseUser } from "./types";

const MIN_ROWS = 4;
const MAX_ROWS = 40;
const MIN_COLS = 4;
const MAX_COLS = 60;

const palette = [
  "#2f80ed",
  "#27ae60",
  "#f2c94c",
  "#eb5757",
  "#9b51e0",
  "#00a0a8",
  "#ff7a1a",
  "#5f6f52",
  "#111827",
  "#f2994a",
];

const emptyDraft: StockDraft = {
  name: "",
  sku: "",
  quantity: "",
  zone: "",
  notes: "",
  color: palette[0],
};

function createInitialLayout(): WarehouseLayout {
  return {
    version: 1,
    warehouseName: "Unitrix Warehouse",
    rows: 14,
    cols: 22,
    cells: {},
    stocks: [],
  };
}

function createId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function cellKey(row: number, col: number) {
  return `${row}:${col}`;
}

function parseCellKey(key: string) {
  const [row, col] = key.split(":").map(Number);
  return { row, col };
}

function columnName(index: number) {
  let name = "";
  let value = index;

  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }

  return name;
}

function cellLabel(row: number, col: number) {
  return `${columnName(col)}${row}`;
}

function getSelectionRectangle(startKey: string, endKey: string) {
  const start = parseCellKey(startKey);
  const end = parseCellKey(endKey);
  const minRow = Math.min(start.row, end.row);
  const maxRow = Math.max(start.row, end.row);
  const minCol = Math.min(start.col, end.col);
  const maxCol = Math.max(start.col, end.col);
  const keys: string[] = [];

  for (let row = minRow; row <= maxRow; row += 1) {
    for (let col = minCol; col <= maxCol; col += 1) {
      keys.push(cellKey(row, col));
    }
  }

  return keys;
}

function normalizeLayout(value: unknown): WarehouseLayout | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const layout = value as Partial<WarehouseLayout>;

  if (
    typeof layout.warehouseName !== "string" ||
    typeof layout.rows !== "number" ||
    typeof layout.cols !== "number" ||
    !layout.cells ||
    typeof layout.cells !== "object" ||
    !Array.isArray(layout.stocks)
  ) {
    return null;
  }

  return {
    version: 1,
    warehouseName: layout.warehouseName,
    rows: clamp(Math.round(layout.rows), MIN_ROWS, MAX_ROWS),
    cols: clamp(Math.round(layout.cols), MIN_COLS, MAX_COLS),
    cells: layout.cells,
    stocks: layout.stocks,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function readableTextColor(hex: string) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "#172033" : "#ffffff";
}

function downloadFile(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function csvValue(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function formatTime(value: string) {
  return new Date(value).toLocaleString([], {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [loginForm, setLoginForm] = useState({ username: "admin", password: "" });
  const [loginError, setLoginError] = useState("");
  const [layout, setLayout] = useState<WarehouseLayout>(createInitialLayout);
  const [history, setHistory] = useState<AuditEntry[]>([]);
  const [users, setUsers] = useState<WarehouseUser[]>([]);
  const [newUser, setNewUser] = useState<{
    name: string;
    username: string;
    password: string;
    role: "admin" | "assistant";
  }>({
    name: "",
    username: "",
    password: "",
    role: "assistant",
  });
  const [teamError, setTeamError] = useState("");
  const [loadingLayout, setLoadingLayout] = useState(false);
  const [syncStatus, setSyncStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [syncError, setSyncError] = useState("");
  const [selectedCells, setSelectedCells] = useState<string[]>([]);
  const [dragStart, setDragStart] = useState<string | null>(null);
  const [draft, setDraft] = useState<StockDraft>(emptyDraft);
  const [editingStockId, setEditingStockId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [savedAt, setSavedAt] = useState("");
  const importInputRef = useRef<HTMLInputElement>(null);
  const saveSequence = useRef(0);
  const syncStatusRef = useRef(syncStatus);

  const isAdmin = user?.role === "admin";

  const stockById = useMemo(() => {
    return new Map(layout.stocks.map((stock) => [stock.id, stock]));
  }, [layout.stocks]);

  const selectedSet = useMemo(() => new Set(selectedCells), [selectedCells]);

  const selectedStockIds = useMemo(() => {
    const ids = new Set<string>();

    selectedCells.forEach((key) => {
      const stockId = layout.cells[key];
      if (stockId) {
        ids.add(stockId);
      }
    });

    return ids;
  }, [layout.cells, selectedCells]);

  const cells = useMemo(() => {
    const next = [];

    for (let row = 1; row <= layout.rows; row += 1) {
      for (let col = 1; col <= layout.cols; col += 1) {
        const key = cellKey(row, col);
        next.push({ key, row, col, stock: stockById.get(layout.cells[key]) });
      }
    }

    return next;
  }, [layout.rows, layout.cols, layout.cells, stockById]);

  const searchMatches = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();

    if (!term) {
      return new Set<string>();
    }

    return new Set(
      layout.stocks
        .filter((stock) =>
          [stock.name, stock.sku, stock.zone, stock.notes].some((value) =>
            value.toLowerCase().includes(term),
          ),
        )
        .map((stock) => stock.id),
    );
  }, [layout.stocks, searchTerm]);

  const stockCounts = useMemo(() => {
    const counts = new Map<string, number>();
    Object.values(layout.cells).forEach((stockId) => {
      counts.set(stockId, (counts.get(stockId) ?? 0) + 1);
    });
    return counts;
  }, [layout.cells]);

  const filledCells = Object.keys(layout.cells).length;
  const totalCells = layout.rows * layout.cols;

  useEffect(() => {
    async function restoreSession() {
      try {
        const response = await getCurrentUser();
        setUser(response.user);
        await loadWorkspace(response.user);
      } catch {
        setUser(null);
      } finally {
        setAuthChecked(true);
      }
    }

    void restoreSession();
  }, []);

  useEffect(() => {
    syncStatusRef.current = syncStatus;
  }, [syncStatus]);

  useEffect(() => {
    if (!user) {
      return;
    }

    const interval = window.setInterval(() => {
      void refreshSharedData();
    }, 15000);

    return () => window.clearInterval(interval);
  }, [user]);

  useEffect(() => {
    function stopDragging() {
      setDragStart(null);
    }

    window.addEventListener("pointerup", stopDragging);
    window.addEventListener("pointercancel", stopDragging);

    return () => {
      window.removeEventListener("pointerup", stopDragging);
      window.removeEventListener("pointercancel", stopDragging);
    };
  }, []);

  useEffect(() => {
    if (selectedCells.length === 0) {
      setEditingStockId(null);
      setDraft(emptyDraft);
      return;
    }

    if (selectedStockIds.size === 1) {
      const [stockId] = Array.from(selectedStockIds);
      const stock = stockById.get(stockId);

      if (stock) {
        setEditingStockId(stockId);
        setDraft({
          name: stock.name,
          sku: stock.sku,
          quantity: stock.quantity,
          zone: stock.zone,
          notes: stock.notes,
          color: stock.color,
        });
      }

      return;
    }

    setEditingStockId(null);
    setDraft({ ...emptyDraft, color: palette[layout.stocks.length % palette.length] });
  }, [layout.stocks.length, selectedCells, selectedStockIds, stockById]);

  async function loadWorkspace(nextUser = user) {
    if (!nextUser) {
      return;
    }

    setLoadingLayout(true);
    setSyncError("");

    try {
      const [layoutResponse, historyResponse, usersResponse] = await Promise.all([
        getLayout(),
        getHistory(),
        nextUser.role === "admin" ? getUsers() : Promise.resolve({ users: [] }),
      ]);

      setLayout(layoutResponse.layout);
      setHistory(historyResponse.history);
      setUsers(usersResponse.users);
      setSavedAt(
        new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
      setSyncStatus("saved");
    } catch (error) {
      setSyncStatus("error");
      setSyncError(getErrorMessage(error));
    } finally {
      setLoadingLayout(false);
    }
  }

  async function refreshSharedData() {
    if (syncStatusRef.current === "saving") {
      return;
    }

    try {
      const [layoutResponse, historyResponse] = await Promise.all([getLayout(), getHistory()]);
      setLayout(layoutResponse.layout);
      setHistory(historyResponse.history);
      setSavedAt(
        new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );

      if (syncStatusRef.current !== "error") {
        setSyncStatus("saved");
      }
    } catch (error) {
      setSyncStatus("error");
      setSyncError(getErrorMessage(error));
    }
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginError("");

    try {
      const response = await login(loginForm.username, loginForm.password);
      setUser(response.user);
      await loadWorkspace(response.user);
      setLoginForm({ username: response.user.username, password: "" });
    } catch (error) {
      setLoginError(getErrorMessage(error));
    }
  }

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // Local state still needs to clear if the session was already gone.
    }

    setUser(null);
    setHistory([]);
    setUsers([]);
    setSelectedCells([]);
    setEditingStockId(null);
    setDraft(emptyDraft);
  }

  function updateSharedLayout(updater: (current: WarehouseLayout) => WarehouseLayout, audit: SaveAudit) {
    if (!isAdmin) {
      setSyncStatus("error");
      setSyncError("Only admins can change the warehouse map.");
      return;
    }

    setLayout((current) => {
      const next = updater(current);
      void persistLayout(next, audit);
      return next;
    });
  }

  async function persistLayout(nextLayout: WarehouseLayout, audit: SaveAudit) {
    const sequence = saveSequence.current + 1;
    saveSequence.current = sequence;
    setSyncStatus("saving");
    setSyncError("");

    try {
      const response = await saveLayout(nextLayout, audit);

      if (sequence === saveSequence.current) {
        setLayout(response.layout);
        setHistory(response.history);
        setSavedAt(
          new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        );
        setSyncStatus("saved");
      }
    } catch (error) {
      if (sequence === saveSequence.current) {
        setSyncStatus("error");
        setSyncError(getErrorMessage(error));
      }
    }
  }

  function updateLayoutName(value: string) {
    if (!isAdmin) {
      return;
    }

    updateSharedLayout((current) => ({ ...current, warehouseName: value }), {
      action: "update_name",
      summary: `Renamed warehouse to ${value || "Untitled warehouse"}`,
    });
  }

  function resizeWarehouse(nextRows: number, nextCols: number) {
    if (!isAdmin) {
      return;
    }

    const rows = clamp(nextRows, MIN_ROWS, MAX_ROWS);
    const cols = clamp(nextCols, MIN_COLS, MAX_COLS);

    updateSharedLayout(
      (current) => {
        const cells: Record<string, string> = {};

        Object.entries(current.cells).forEach(([key, stockId]) => {
          const { row, col } = parseCellKey(key);
          if (row <= rows && col <= cols) {
            cells[key] = stockId;
          }
        });

        return { ...current, rows, cols, cells };
      },
      {
        action: "resize_map",
        summary: `Resized map to ${rows} rows by ${cols} columns`,
      },
    );

    setSelectedCells((current) =>
      current.filter((key) => {
        const { row, col } = parseCellKey(key);
        return row <= rows && col <= cols;
      }),
    );
  }

  function handleCellPointerDown(event: PointerEvent<HTMLButtonElement>, key: string) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragStart(key);
    setSelectedCells([key]);
  }

  function handleCellPointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (!dragStart) {
      return;
    }

    const nextKey = getCellKeyFromPoint(event.clientX, event.clientY);

    if (nextKey) {
      setSelectedCells(getSelectionRectangle(dragStart, nextKey));
    }
  }

  function handleCellPointerEnter(key: string) {
    if (!dragStart) {
      return;
    }

    setSelectedCells(getSelectionRectangle(dragStart, key));
  }

  function clearSelection() {
    setDragStart(null);
    setSelectedCells([]);
  }

  function getCellKeyFromPoint(x: number, y: number) {
    const element = document.elementFromPoint(x, y);
    const cell = element?.closest<HTMLElement>("[data-cell-key]");
    return cell?.dataset.cellKey ?? null;
  }

  function selectStockCells(stockId: string) {
    setSelectedCells(
      Object.entries(layout.cells)
        .filter(([, assignedStockId]) => assignedStockId === stockId)
        .map(([key]) => key),
    );
  }

  function loadStock(stockId: string) {
    const stock = stockById.get(stockId);

    if (!stock) {
      setEditingStockId(null);
      setDraft({ ...emptyDraft, color: palette[layout.stocks.length % palette.length] });
      return;
    }

    setEditingStockId(stock.id);
    setDraft({
      name: stock.name,
      sku: stock.sku,
      quantity: stock.quantity,
      zone: stock.zone,
      notes: stock.notes,
      color: stock.color,
    });
  }

  function applyStockToSelection() {
    if (!isAdmin || selectedCells.length === 0 || (!draft.name.trim() && !draft.sku.trim())) {
      return;
    }

    const now = new Date().toISOString();
    const stockId = editingStockId ?? createId("stock");
    const stock: StockItem = {
      id: stockId,
      name: draft.name.trim() || "Unnamed stock",
      sku: draft.sku.trim(),
      quantity: draft.quantity.trim(),
      zone: draft.zone.trim(),
      notes: draft.notes.trim(),
      color: draft.color,
      updatedAt: now,
    };

    updateSharedLayout(
      (current) => {
        const cells = { ...current.cells };
        selectedCells.forEach((key) => {
          cells[key] = stockId;
        });

        const existing = current.stocks.some((item) => item.id === stockId);
        const stocks = existing
          ? current.stocks.map((item) => (item.id === stockId ? stock : item))
          : [...current.stocks, stock];

        return { ...current, cells, stocks };
      },
      {
        action: editingStockId ? "update_stock" : "assign_stock",
        summary: `${editingStockId ? "Updated" : "Assigned"} ${stock.name} to ${selectedCells.length} cell${
          selectedCells.length === 1 ? "" : "s"
        }`,
      },
    );

    setEditingStockId(stockId);
  }

  function clearSelectedCells() {
    if (!isAdmin || selectedCells.length === 0) {
      return;
    }

    updateSharedLayout(
      (current) => {
        const cells = { ...current.cells };
        selectedCells.forEach((key) => {
          delete cells[key];
        });
        return { ...current, cells };
      },
      {
        action: "clear_cells",
        summary: `Cleared ${selectedCells.length} selected cell${selectedCells.length === 1 ? "" : "s"}`,
      },
    );
  }

  function deleteStock(stockId: string) {
    if (!isAdmin) {
      return;
    }

    const stock = stockById.get(stockId);

    updateSharedLayout(
      (current) => {
        const cells = { ...current.cells };
        Object.entries(cells).forEach(([key, assignedStockId]) => {
          if (assignedStockId === stockId) {
            delete cells[key];
          }
        });

        return {
          ...current,
          cells,
          stocks: current.stocks.filter((item) => item.id !== stockId),
        };
      },
      {
        action: "delete_stock",
        summary: `Deleted ${stock?.name ?? "stock"} from the map`,
      },
    );

    if (editingStockId === stockId) {
      setEditingStockId(null);
      setDraft(emptyDraft);
    }
  }

  function resetMap() {
    if (!isAdmin) {
      return;
    }

    const confirmed = window.confirm("Reset this warehouse layout for every user?");

    if (!confirmed) {
      return;
    }

    updateSharedLayout(() => createInitialLayout(), {
      action: "reset_map",
      summary: "Reset the shared warehouse layout",
    });
    setSelectedCells([]);
    setEditingStockId(null);
    setDraft(emptyDraft);
    setSearchTerm("");
  }

  function exportJson() {
    downloadFile(
      `${layout.warehouseName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "warehouse"}-layout.json`,
      JSON.stringify(layout, null, 2),
      "application/json",
    );
  }

  function exportCsv() {
    const rows = [
      ["Location", "Row", "Column", "Stock", "SKU", "Quantity", "Zone", "Notes", "Colour"].map(csvValue),
    ];

    cells.forEach((cell) => {
      rows.push(
        [
          cellLabel(cell.row, cell.col),
          String(cell.row),
          columnName(cell.col),
          cell.stock?.name ?? "",
          cell.stock?.sku ?? "",
          cell.stock?.quantity ?? "",
          cell.stock?.zone ?? "",
          cell.stock?.notes ?? "",
          cell.stock?.color ?? "",
        ].map(csvValue),
      );
    });

    downloadFile(
      `${layout.warehouseName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "warehouse"}-stock-map.csv`,
      rows.map((row) => row.join(",")).join("\n"),
      "text/csv",
    );
  }

  function importJson(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file || !isAdmin) {
      return;
    }

    const reader = new FileReader();

    reader.onload = () => {
      try {
        const imported = normalizeLayout(JSON.parse(String(reader.result)));

        if (!imported) {
          window.alert("That file does not look like a Unitrix warehouse layout.");
          return;
        }

        updateSharedLayout(() => imported, {
          action: "import_layout",
          summary: "Imported a warehouse layout JSON file",
        });
        setSelectedCells([]);
        setEditingStockId(null);
        setDraft(emptyDraft);
      } catch {
        window.alert("The selected file could not be imported.");
      }
    };

    reader.readAsText(file);
  }

  async function createTeamMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTeamError("");

    try {
      const response = await createUser(newUser);
      setUsers(response.users);
      setNewUser({ name: "", username: "", password: "", role: "assistant" });
      const historyResponse = await getHistory();
      setHistory(historyResponse.history);
    } catch (error) {
      setTeamError(getErrorMessage(error));
    }
  }

  if (!authChecked) {
    return (
      <main className="auth-shell">
        <section className="login-card">
          <div className="brand-mark">
            <MapPinned size={24} aria-hidden="true" />
          </div>
          <h1>Unitrix Warehouse Layout</h1>
          <p>Connecting to the shared warehouse database.</p>
        </section>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="auth-shell">
        <form className="login-card" onSubmit={handleLogin}>
          <div className="brand-mark">
            <Lock size={24} aria-hidden="true" />
          </div>
          <h1>Warehouse Sign In</h1>
          <p>Use a warehouse assistant or admin account to open the shared map.</p>

          <label className="field">
            <span>Username</span>
            <input
              value={loginForm.username}
              onChange={(event) => setLoginForm({ ...loginForm, username: event.target.value })}
              autoComplete="username"
            />
          </label>

          <label className="field">
            <span>Password</span>
            <input
              value={loginForm.password}
              onChange={(event) => setLoginForm({ ...loginForm, password: event.target.value })}
              type="password"
              autoComplete="current-password"
            />
          </label>

          {loginError && <p className="notice error">{loginError}</p>}

          <button type="submit" className="primary-button">
            <LogIn size={17} aria-hidden="true" />
            Sign in
          </button>

          <p className="credential-hint">First run: admin / Unitrix2026! or assistant / Warehouse2026!</p>
        </form>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <MapPinned size={24} aria-hidden="true" />
          </div>
          <div>
            <p>Unitrix</p>
            <h1>Warehouse Layout</h1>
          </div>
        </div>

        <label className="search-box">
          <Search size={18} aria-hidden="true" />
          <input
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder="Search stock, SKU, zone"
            type="search"
          />
        </label>

        <div className="top-actions">
          <span className={`sync-pill ${syncStatus}`}>
            {syncStatus === "error" ? <WifiOff size={15} aria-hidden="true" /> : <Wifi size={15} aria-hidden="true" />}
            {syncStatus === "saving" ? "Saving" : syncStatus === "error" ? "Offline" : "Shared"}
          </span>
          <span className="user-pill">
            <ShieldCheck size={15} aria-hidden="true" />
            {user.name} ({user.role})
          </span>
          <button
            type="button"
            className="ghost-button"
            onClick={() => importInputRef.current?.click()}
            disabled={!isAdmin}
            title={isAdmin ? "Import layout" : "Admins only"}
          >
            <Upload size={17} aria-hidden="true" />
            Import
          </button>
          <button type="button" className="ghost-button" onClick={exportJson}>
            <Download size={17} aria-hidden="true" />
            JSON
          </button>
          <button type="button" className="ghost-button" onClick={exportCsv}>
            <FileDown size={17} aria-hidden="true" />
            CSV
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={resetMap}
            disabled={!isAdmin}
            title={isAdmin ? "Reset map" : "Admins only"}
            aria-label="Reset map"
          >
            <RefreshCcw size={18} aria-hidden="true" />
          </button>
          <button type="button" className="icon-button" onClick={handleLogout} title="Sign out" aria-label="Sign out">
            <LogOut size={18} aria-hidden="true" />
          </button>
          <input ref={importInputRef} className="hidden-input" type="file" accept="application/json" onChange={importJson} />
        </div>
      </header>

      {syncError && <p className="global-notice">{syncError}</p>}

      <section className="workspace">
        <aside className="control-panel">
          <section className="panel-block">
            <div className="panel-heading">
              <Grid3X3 size={18} aria-hidden="true" />
              <h2>Map</h2>
              {loadingLayout && <span className="count-pill">Loading</span>}
            </div>

            <label className="field">
              <span>Warehouse</span>
              <input
                value={layout.warehouseName}
                onChange={(event) => updateLayoutName(event.target.value)}
                disabled={!isAdmin}
              />
            </label>

            <div className="field-row">
              <label className="field">
                <span>Rows</span>
                <input
                  value={layout.rows}
                  min={MIN_ROWS}
                  max={MAX_ROWS}
                  type="number"
                  disabled={!isAdmin}
                  onChange={(event) => resizeWarehouse(Number(event.target.value), layout.cols)}
                />
              </label>
              <label className="field">
                <span>Columns</span>
                <input
                  value={layout.cols}
                  min={MIN_COLS}
                  max={MAX_COLS}
                  type="number"
                  disabled={!isAdmin}
                  onChange={(event) => resizeWarehouse(layout.rows, Number(event.target.value))}
                />
              </label>
            </div>

            {!isAdmin && <p className="notice">View/search/select only. Admin login is required to change the map.</p>}

            <div className="stat-grid">
              <div>
                <span>{totalCells}</span>
                <p>Cells</p>
              </div>
              <div>
                <span>{filledCells}</span>
                <p>Filled</p>
              </div>
              <div>
                <span>{layout.stocks.length}</span>
                <p>Stocks</p>
              </div>
            </div>
          </section>

          <section className="panel-block">
            <div className="panel-heading">
              <Boxes size={18} aria-hidden="true" />
              <h2>Selection</h2>
              <span className="count-pill">{selectedCells.length}</span>
            </div>

            <label className="field">
              <span>Stock</span>
              <select value={editingStockId ?? "new"} onChange={(event) => loadStock(event.target.value)} disabled={!isAdmin}>
                <option value="new">New stock</option>
                {layout.stocks.map((stock) => (
                  <option key={stock.id} value={stock.id}>
                    {stock.sku || stock.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Name</span>
              <input
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                disabled={!isAdmin}
              />
            </label>

            <div className="field-row">
              <label className="field">
                <span>SKU</span>
                <input
                  value={draft.sku}
                  onChange={(event) => setDraft({ ...draft, sku: event.target.value })}
                  disabled={!isAdmin}
                />
              </label>
              <label className="field">
                <span>Qty</span>
                <input
                  value={draft.quantity}
                  onChange={(event) => setDraft({ ...draft, quantity: event.target.value })}
                  disabled={!isAdmin}
                />
              </label>
            </div>

            <label className="field">
              <span>Zone</span>
              <input
                value={draft.zone}
                onChange={(event) => setDraft({ ...draft, zone: event.target.value })}
                disabled={!isAdmin}
              />
            </label>

            <label className="field">
              <span>Notes</span>
              <textarea
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                disabled={!isAdmin}
              />
            </label>

            <div className="field">
              <span>Colour</span>
              <div className="swatches" role="list">
                {palette.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`swatch ${draft.color === color ? "active" : ""}`}
                    style={{ backgroundColor: color }}
                    onClick={() => setDraft({ ...draft, color })}
                    title={color}
                    aria-label={`Select ${color}`}
                    disabled={!isAdmin}
                  >
                    {draft.color === color && <Check size={14} aria-hidden="true" />}
                  </button>
                ))}
                <label className="custom-colour" title="Custom colour">
                  <Palette size={15} aria-hidden="true" />
                  <input
                    type="color"
                    value={draft.color}
                    onChange={(event) => setDraft({ ...draft, color: event.target.value })}
                    disabled={!isAdmin}
                  />
                </label>
              </div>
            </div>

            <div className="button-row">
              <button type="button" className="primary-button" onClick={applyStockToSelection} disabled={!isAdmin}>
                <Check size={17} aria-hidden="true" />
                Apply
              </button>
              <button type="button" className="secondary-button" onClick={clearSelectedCells} disabled={!isAdmin}>
                <Eraser size={17} aria-hidden="true" />
                Clear cells
              </button>
            </div>
          </section>

          {isAdmin && (
            <section className="panel-block">
              <div className="panel-heading">
                <Users size={18} aria-hidden="true" />
                <h2>Team</h2>
              </div>

              <div className="team-list">
                {users.map((teamUser) => (
                  <div className="team-user" key={teamUser.id}>
                    <strong>{teamUser.name}</strong>
                    <span>
                      {teamUser.username} | {teamUser.role}
                    </span>
                  </div>
                ))}
              </div>

              <form className="team-form" onSubmit={createTeamMember}>
                <label className="field">
                  <span>Name</span>
                  <input value={newUser.name} onChange={(event) => setNewUser({ ...newUser, name: event.target.value })} />
                </label>
                <div className="field-row">
                  <label className="field">
                    <span>Username</span>
                    <input
                      value={newUser.username}
                      onChange={(event) => setNewUser({ ...newUser, username: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>Role</span>
                    <select
                      value={newUser.role}
                      onChange={(event) =>
                        setNewUser({ ...newUser, role: event.target.value === "admin" ? "admin" : "assistant" })
                      }
                    >
                      <option value="assistant">Assistant</option>
                      <option value="admin">Admin</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  <span>Password</span>
                  <input
                    value={newUser.password}
                    type="password"
                    onChange={(event) => setNewUser({ ...newUser, password: event.target.value })}
                  />
                </label>
                {teamError && <p className="notice error">{teamError}</p>}
                <button type="submit" className="secondary-button">
                  <UserPlus size={17} aria-hidden="true" />
                  Add user
                </button>
              </form>
            </section>
          )}
        </aside>

        <section className="map-area" aria-label="Warehouse grid">
          <div className="map-toolbar">
            <div>
              <h2>{layout.warehouseName}</h2>
              <p>{savedAt ? `Synced ${savedAt}` : "Shared database"}</p>
            </div>
            <button type="button" className="secondary-button" onClick={clearSelection}>
              <Eraser size={17} aria-hidden="true" />
              Clear selection
            </button>
          </div>

          <div className="grid-scroll">
            <div className="warehouse-grid" style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(34px, 1fr))` }}>
              {cells.map((cell) => {
                const selected = selectedSet.has(cell.key);
                const searchActive = searchTerm.trim().length > 0;
                const matchesSearch = cell.stock ? searchMatches.has(cell.stock.id) : false;
                const dimmed = searchActive && !matchesSearch;
                const textColor = cell.stock ? readableTextColor(cell.stock.color) : undefined;
                const title = cell.stock
                  ? `${cellLabel(cell.row, cell.col)} | ${cell.stock.name} ${cell.stock.sku}`.trim()
                  : cellLabel(cell.row, cell.col);

                return (
                  <button
                    key={cell.key}
                    type="button"
                    data-cell-key={cell.key}
                    className={`cell ${selected ? "selected" : ""} ${cell.stock ? "filled" : ""} ${
                      matchesSearch ? "search-match" : ""
                    } ${dimmed ? "dimmed" : ""}`}
                    style={{
                      backgroundColor: cell.stock?.color,
                      color: textColor,
                    }}
                    onPointerDown={(event) => handleCellPointerDown(event, cell.key)}
                    onPointerMove={handleCellPointerMove}
                    onPointerEnter={() => handleCellPointerEnter(cell.key)}
                    title={title}
                    aria-label={title}
                  >
                    <span>{cellLabel(cell.row, cell.col)}</span>
                    {cell.stock && <strong>{cell.stock.sku || cell.stock.name.slice(0, 8)}</strong>}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <aside className="right-panel">
          <section className="legend-panel">
            <div className="panel-heading">
              <Palette size={18} aria-hidden="true" />
              <h2>Legend</h2>
            </div>

            <div className="legend-list">
              {layout.stocks.length === 0 ? (
                <div className="empty-state">
                  <Boxes size={30} aria-hidden="true" />
                  <p>No stock assigned</p>
                </div>
              ) : (
                layout.stocks.map((stock) => {
                  const count = stockCounts.get(stock.id) ?? 0;
                  const highlighted = searchTerm.trim() && searchMatches.has(stock.id);

                  return (
                    <article key={stock.id} className={`legend-item ${highlighted ? "highlighted" : ""}`}>
                      <button
                        type="button"
                        className="legend-main"
                        onClick={() => selectStockCells(stock.id)}
                        title="Select cells"
                      >
                        <span className="legend-swatch" style={{ backgroundColor: stock.color }} />
                        <span>
                          <strong>{stock.name}</strong>
                          <small>
                            {stock.sku || "No SKU"} | {count} cells
                          </small>
                        </span>
                      </button>
                      <div className="legend-meta">
                        {stock.quantity && <span>Qty {stock.quantity}</span>}
                        {stock.zone && <span>{stock.zone}</span>}
                      </div>
                      <button
                        type="button"
                        className="icon-button danger"
                        onClick={() => deleteStock(stock.id)}
                        disabled={!isAdmin}
                        title={isAdmin ? "Delete stock" : "Admins only"}
                        aria-label={`Delete ${stock.name}`}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </article>
                  );
                })
              )}
            </div>
          </section>

          <section className="history-panel">
            <div className="panel-heading">
              <Clock size={18} aria-hidden="true" />
              <h2>Activity</h2>
            </div>
            <div className="history-list">
              {history.length === 0 ? (
                <div className="empty-state compact">
                  <Database size={24} aria-hidden="true" />
                  <p>No activity yet</p>
                </div>
              ) : (
                history.map((entry) => (
                  <article className="history-item" key={entry.id}>
                    <strong>{entry.summary}</strong>
                    <span>
                      {entry.userName ?? "System"} | {formatTime(entry.createdAt)}
                    </span>
                  </article>
                ))
              )}
            </div>
          </section>
        </aside>
      </section>
    </main>
  );
}

export default App;
