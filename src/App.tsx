import {
  ArrowRightLeft,
  Boxes,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Clock,
  Database,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileDown,
  Grid3X3,
  ImageDown,
  LocateFixed,
  Lock,
  LogIn,
  LogOut,
  MapPinned,
  Move,
  Palette,
  RefreshCcw,
  Search,
  ShieldCheck,
  ScanLine,
  Trash2,
  Unlock,
  Undo2,
  Upload,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { CSSProperties, ChangeEvent, FormEvent, PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  createUser,
  getCurrentUser,
  getHistory,
  getLayout,
  getUsers,
  login,
  logout,
  saveLayout,
  updateUser,
} from "./api";
import hestonLayoutBlueprint from "./hestonLayout.json";
import {
  AisleCell,
  AisleDirection,
  BaseCell,
  BaseCellType,
  AuditEntry,
  AuthUser,
  SaveAudit,
  StockDraft,
  StockItem,
  WarehouseLayout,
  WarehouseUser,
} from "./types";

type BarcodeDetectorLike = {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue: string }>>;
};

type BarcodeDetectorWindow = Window & {
  BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
};

type CopiedCell = {
  rowOffset: number;
  colOffset: number;
  stockId: string | null;
  aisle: AisleCell | null;
  baseCell: BaseCell | null;
};

type CopiedCells = {
  cells: CopiedCell[];
  width: number;
  height: number;
};

type SelectionMergeMode = "replace" | "add" | "toggle";

const MIN_ROWS = 1;
const MAX_ROWS = 1000;
const MIN_COLS = 1;
const MAX_COLS = 250;
const MAX_GRID_CELLS = 50000;
const UNDO_LIMIT = 25;
const defaultAisleColor = "#ffc400";
const defaultBaseCell: BaseCell = { type: "storage", label: "" };

type BaseLayoutZone = {
  type: BaseCellType;
  label?: string;
  ranges?: number[][];
  cells?: number[][];
};

type BaseLayoutBlueprint = {
  baseLayoutId: string;
  warehouseName: string;
  rows: number;
  cols: number;
  zones: BaseLayoutZone[];
};

const baseLayoutBlueprint = hestonLayoutBlueprint as BaseLayoutBlueprint;
const lockedBaseTypes = new Set<BaseCellType>([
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
const nonStockBaseTypes = new Set<BaseCellType>([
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
const baseCellOptions: Array<{ type: BaseCellType; label: string }> = [
  { type: "storage", label: "Box storage" },
  { type: "overhead", label: "Overhead storage" },
  { type: "behind", label: "Behind aisle storage" },
  { type: "aisle", label: "Aisle" },
  { type: "pillar", label: "Pillar" },
  { type: "unusable", label: "Unusable" },
  { type: "entrance", label: "Entrance / exit" },
  { type: "corridor", label: "Corridor" },
  { type: "retail", label: "Retail space" },
  { type: "office", label: "Office" },
  { type: "utility", label: "Utility room" },
  { type: "wc", label: "WC" },
  { type: "kitchen", label: "Kitchen" },
];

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

function cloneLayout(layout: WarehouseLayout): WarehouseLayout {
  return {
    ...layout,
    baseCells: Object.fromEntries(Object.entries(layout.baseCells).map(([key, baseCell]) => [key, { ...baseCell }])),
    cells: { ...layout.cells },
    lockedCells: { ...layout.lockedCells },
    aisleCells: Object.fromEntries(Object.entries(layout.aisleCells).map(([key, aisle]) => [key, { ...aisle }])),
    stocks: layout.stocks.map((stock) => ({ ...stock })),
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

function formatCellSelection(keys: string[]) {
  const labels = keys
    .map(parseCellKey)
    .sort((a, b) => a.row - b.row || a.col - b.col)
    .map(({ row, col }) => cellLabel(row, col));

  if (labels.length === 0) {
    return "no cells";
  }

  if (labels.length === 1) {
    return labels[0];
  }

  if (labels.length <= 5) {
    return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  }

  return `${labels.slice(0, 5).join(", ")} and ${labels.length - 5} more cells`;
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

function getSelectionBounds(keys: string[]) {
  if (keys.length === 0) {
    return null;
  }

  const positions = keys.map(parseCellKey);
  const rows = positions.map((position) => position.row);
  const cols = positions.map((position) => position.col);

  return {
    minRow: Math.min(...rows),
    maxRow: Math.max(...rows),
    minCol: Math.min(...cols),
    maxCol: Math.max(...cols),
  };
}

function uniqueCellKeys(keys: string[]) {
  return Array.from(new Set(keys));
}

function mergeCellSelection(current: string[], keys: string[], mode: SelectionMergeMode) {
  if (mode === "replace") {
    return uniqueCellKeys(keys);
  }

  const selected = new Set(current);

  keys.forEach((key) => {
    if (mode === "toggle" && selected.has(key)) {
      selected.delete(key);
      return;
    }

    selected.add(key);
  });

  return Array.from(selected);
}

function shiftKeyForInsert(key: string, axis: "row" | "col", index: number) {
  const { row, col } = parseCellKey(key);

  if (axis === "row") {
    return cellKey(row >= index ? row + 1 : row, col);
  }

  return cellKey(row, col >= index ? col + 1 : col);
}

function shiftRecordForInsert<T>(
  source: Record<string, T>,
  axis: "row" | "col",
  index: number,
  rows: number,
  cols: number,
  cloneValue: (value: T) => T = (value) => value,
) {
  const result: Record<string, T> = {};

  Object.entries(source).forEach(([key, value]) => {
    const nextKey = shiftKeyForInsert(key, axis, index);
    const { row, col } = parseCellKey(nextKey);

    if (row >= 1 && row <= rows && col >= 1 && col <= cols) {
      result[nextKey] = cloneValue(value);
    }
  });

  return result;
}

function expandBaseLayoutBlueprint(blueprint: BaseLayoutBlueprint) {
  const baseCells: Record<string, BaseCell> = {};
  const lockedCells: Record<string, true> = {};

  function applyCell(row: number, col: number, zone: BaseLayoutZone) {
    if (row < 1 || row > blueprint.rows || col < 1 || col > blueprint.cols) {
      return;
    }

    const key = `${row}:${col}`;
    const baseCell = {
      type: zone.type,
      label: (zone.label ?? "").slice(0, 40),
    };

    if (baseCell.type === "storage" && !baseCell.label) {
      delete baseCells[key];
    } else {
      baseCells[key] = baseCell;
    }

    if (lockedBaseTypes.has(baseCell.type)) {
      lockedCells[key] = true;
    }
  }

  blueprint.zones.forEach((zone) => {
    zone.ranges?.forEach(([startRow, endRow, startCol, endCol]) => {
      for (let row = startRow; row <= endRow; row += 1) {
        for (let col = startCol; col <= endCol; col += 1) {
          applyCell(row, col, zone);
        }
      }
    });

    zone.cells?.forEach(([row, col]) => applyCell(row, col, zone));
  });

  return { baseCells, lockedCells };
}

function createInitialLayout(): WarehouseLayout {
  const expanded = expandBaseLayoutBlueprint(baseLayoutBlueprint);

  return {
    version: 1,
    baseLayoutId: baseLayoutBlueprint.baseLayoutId,
    warehouseName: baseLayoutBlueprint.warehouseName,
    rows: clamp(Math.round(baseLayoutBlueprint.rows), MIN_ROWS, MAX_ROWS),
    cols: clamp(Math.round(baseLayoutBlueprint.cols), MIN_COLS, MAX_COLS),
    baseCells: expanded.baseCells,
    cells: {},
    lockedCells: expanded.lockedCells,
    aisleCells: {},
    stocks: [],
  };
}

function normalizeBaseCell(value: unknown): BaseCell | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Partial<BaseCell>;
  const type = baseCellOptions.find((option) => option.type === candidate.type)?.type;

  if (!type) {
    return null;
  }

  return {
    type,
    label: String(candidate.label ?? "").slice(0, 40),
  };
}

function normalizeBaseCells(value: unknown, rows: number, cols: number) {
  if (!value || typeof value !== "object") {
    return expandBaseLayoutBlueprint(baseLayoutBlueprint).baseCells;
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, rawBaseCell]) => {
      const { row, col } = parseCellKey(key);
      const baseCell = normalizeBaseCell(rawBaseCell);

      if (!baseCell || row < 1 || row > rows || col < 1 || col > cols) {
        return [];
      }

      if (baseCell.type === "storage" && !baseCell.label) {
        return [];
      }

      return [[key, baseCell]];
    }),
  );
}

function isBaseCellStockAssignable(baseCell: BaseCell) {
  return !nonStockBaseTypes.has(baseCell.type);
}

function getBaseCell(layout: WarehouseLayout, key: string) {
  return layout.baseCells[key] ?? defaultBaseCell;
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

  if (layout.baseLayoutId !== baseLayoutBlueprint.baseLayoutId || !layout.baseCells) {
    return createInitialLayout();
  }

  const rows = clamp(Math.round(layout.rows), MIN_ROWS, MAX_ROWS);
  const cols = clamp(Math.round(layout.cols), MIN_COLS, MAX_COLS);
  const baseCells = normalizeBaseCells(layout.baseCells, rows, cols);

  return {
    version: 1,
    baseLayoutId: baseLayoutBlueprint.baseLayoutId,
    warehouseName: layout.warehouseName,
    rows,
    cols,
    baseCells,
    cells: layout.cells,
    lockedCells: layout.lockedCells && typeof layout.lockedCells === "object" ? layout.lockedCells : {},
    aisleCells: normalizeAisleCells(layout.aisleCells),
    stocks: layout.stocks,
  };
}

function normalizeAisleCells(value: unknown): Record<string, AisleCell> {
  if (!value || typeof value !== "object") {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, aisle]) => {
      const normalized = normalizeAisleCell(key, aisle);
      return normalized ? [[key, normalized]] : [];
    }),
  );
}

function normalizeAisleCell(key: string, value: unknown): AisleCell | null {
  if (value === "start" || value === "middle" || value === "end" || value === "single") {
    return {
      role: value,
      direction: "vertical",
      color: defaultAisleColor,
      label: "",
      groupId: key,
    };
  }

  if (value === true) {
    return {
      role: "middle",
      direction: "vertical",
      color: defaultAisleColor,
      label: "",
      groupId: key,
    };
  }

  if (!value || typeof value !== "object") {
    return null;
  }

  const aisle = value as Partial<AisleCell>;
  const role = aisle.role === "start" || aisle.role === "middle" || aisle.role === "end" || aisle.role === "single" ? aisle.role : "middle";
  const direction = aisle.direction === "horizontal" ? "horizontal" : "vertical";
  const color = /^#[0-9a-f]{6}$/i.test(String(aisle.color ?? "")) ? String(aisle.color) : defaultAisleColor;

  return {
    role,
    direction,
    color,
    label: String(aisle.label ?? "").slice(0, 28),
    groupId: String(aisle.groupId ?? key).slice(0, 80) || key,
  };
}

function createAisleSelection(keys: string[], direction: AisleDirection, color: string, label: string) {
  const roles: Record<string, AisleCell> = {};
  const groupId = createId("aisle");
  const cleanColor = /^#[0-9a-f]{6}$/i.test(color) ? color : defaultAisleColor;
  const cleanLabel = label.trim().slice(0, 28);

  keys.forEach((key, index) => {
    roles[key] = {
      role: keys.length === 1 ? "single" : index === 0 ? "start" : index === keys.length - 1 ? "end" : "middle",
      direction,
      color: cleanColor,
      label: cleanLabel,
      groupId,
    };
  });

  return roles;
}

function aisleGroupLabel(cells: Record<string, AisleCell>, groupId: string) {
  const groupCells = Object.values(cells).filter((aisle) => aisle.groupId === groupId);
  const labelled = groupCells.find((aisle) => aisle.label.trim());

  return labelled?.label || "Aisle";
}

function aisleGroupKeys(cells: Record<string, AisleCell>, groupId: string) {
  return Object.entries(cells)
    .filter(([, aisle]) => aisle.groupId === groupId)
    .map(([key]) => key);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function isGridSizeAllowed(rows: number, cols: number) {
  return rows * cols <= MAX_GRID_CELLS;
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
  downloadBlob(filename, blob);
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function fileSlug(value: string, fallback: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || fallback;
}

function baseCellFill(baseType: BaseCellType) {
  switch (baseType) {
    case "overhead":
      return "#d9dddc";
    case "behind":
      return "#2f80ed";
    case "aisle":
      return "#f4a300";
    case "pillar":
      return "#050505";
    case "unusable":
      return "#f2d23b";
    case "entrance":
      return "#2f8d57";
    case "corridor":
      return "#8e44ad";
    case "retail":
      return "#f6eef7";
    case "office":
      return "#e7efe8";
    case "utility":
      return "#fff176";
    case "wc":
      return "#f8fbff";
    case "kitchen":
      return "#f2e4d6";
    case "storage":
    default:
      return "#ffffff";
  }
}

function baseCellTextColor(baseType: BaseCellType) {
  if (baseType === "pillar" || baseType === "behind" || baseType === "entrance" || baseType === "corridor") {
    return "#ffffff";
  }

  return "#172033";
}

function csvValue(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function normaliseSearch(value: string) {
  return value.trim().toLowerCase();
}

function stockMatchesTerm(stock: StockItem, term: string, locations: string[]) {
  if (!term) {
    return false;
  }

  return [stock.name, stock.sku, stock.quantity, ...locations].some((value) => value.toLowerCase().includes(term));
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function parseGridSizeInput(value: string, min: number, max: number) {
  if (!value.trim()) {
    return null;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    return null;
  }

  return clamp(Math.round(parsed), min, max);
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
  const [gridSizeDraft, setGridSizeDraft] = useState(() => ({
    rows: String(layout.rows),
    cols: String(layout.cols),
  }));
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
  const [userEdits, setUserEdits] = useState<
    Record<string, { username: string; password: string; role: "admin" | "assistant" }>
  >({});
  const [visiblePasswords, setVisiblePasswords] = useState<Record<string, boolean>>({});
  const [teamError, setTeamError] = useState("");
  const [path, setPath] = useState(window.location.pathname);
  const [loadingLayout, setLoadingLayout] = useState(false);
  const [syncStatus, setSyncStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [syncError, setSyncError] = useState("");
  const [selectedCells, setSelectedCells] = useState<string[]>([]);
  const [copiedCells, setCopiedCells] = useState<CopiedCells | null>(null);
  const [undoStack, setUndoStack] = useState<WarehouseLayout[]>([]);
  const [dragStart, setDragStart] = useState<string | null>(null);
  const [dragMoveTarget, setDragMoveTarget] = useState<string | null>(null);
  const [gridMode, setGridMode] = useState<"pan" | "select">(() =>
    window.matchMedia?.("(pointer: coarse)").matches ? "pan" : "select",
  );
  const [aisleDirection, setAisleDirection] = useState<AisleDirection>("vertical");
  const [aisleLabel, setAisleLabel] = useState("");
  const [aisleColor, setAisleColor] = useState(defaultAisleColor);
  const [baseCellType, setBaseCellType] = useState<BaseCellType>("overhead");
  const [baseCellLabel, setBaseCellLabel] = useState("");
  const [draft, setDraft] = useState<StockDraft>(emptyDraft);
  const [editingStockId, setEditingStockId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [scanTerm, setScanTerm] = useState("");
  const [quickMessage, setQuickMessage] = useState("");
  const [movingStockId, setMovingStockId] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState("");
  const [visualZoom, setVisualZoom] = useState(0.5);
  const [visualCanvasSize, setVisualCanvasSize] = useState({ width: 0, height: 0 });
  const importInputRef = useRef<HTMLInputElement>(null);
  const scanImageInputRef = useRef<HTMLInputElement>(null);
  const visualMapCanvasRef = useRef<HTMLCanvasElement>(null);
  const visualMapViewportRef = useRef<HTMLDivElement>(null);
  const visualAutoFitRef = useRef(true);
  const pointerStartKeyRef = useRef<string | null>(null);
  const pointerMovedRef = useRef(false);
  const pointerTypeRef = useRef("");
  const dragActionRef = useRef<"select" | "move" | "">("");
  const dragMoveTargetRef = useRef<string | null>(null);
  const pointerBaseSelectionRef = useRef<string[]>([]);
  const pointerSelectionModeRef = useRef<SelectionMergeMode>("replace");
  const selectionAnchorRef = useRef<string | null>(null);
  const saveSequence = useRef(0);
  const syncStatusRef = useRef(syncStatus);

  const isAdmin = user?.role === "admin";
  const currentPage = path === "/map-image" || path === "/image-map" ? "image" : isAdmin && path === "/staff" ? "staff" : "map";

  const stockById = useMemo(() => {
    return new Map(layout.stocks.map((stock) => [stock.id, stock]));
  }, [layout.stocks]);

  const lockedSet = useMemo(() => new Set(Object.keys(layout.lockedCells)), [layout.lockedCells]);
  const aisleSet = useMemo(() => new Set(Object.keys(layout.aisleCells)), [layout.aisleCells]);
  const selectedSet = useMemo(() => new Set(selectedCells), [selectedCells]);
  const selectedRows = useMemo(() => new Set(selectedCells.map((key) => parseCellKey(key).row)), [selectedCells]);
  const selectedCols = useMemo(() => new Set(selectedCells.map((key) => parseCellKey(key).col)), [selectedCells]);
  const selectedUnlockedCells = useMemo(
    () =>
      selectedCells.filter((key) => {
        const baseCell = getBaseCell(layout, key);
        return !aisleSet.has(key) && isBaseCellStockAssignable(baseCell) && (isAdmin || !lockedSet.has(key));
      }),
    [aisleSet, isAdmin, layout, lockedSet, selectedCells],
  );
  const selectedLockedCount = selectedCells.filter((key) => !isAdmin && !aisleSet.has(key) && lockedSet.has(key)).length;
  const selectedAisleCount = selectedCells.filter((key) => aisleSet.has(key) || getBaseCell(layout, key).type === "aisle").length;
  const selectedUnavailableCount = selectedCells.filter(
    (key) => aisleSet.has(key) || !isBaseCellStockAssignable(getBaseCell(layout, key)),
  ).length;
  const totalLockedCells = Object.keys(layout.lockedCells).length;
  const totalAisleCells = Object.keys(layout.aisleCells).length + Object.values(layout.baseCells).filter((cell) => cell.type === "aisle").length;
  const totalBoxSlots = useMemo(() => {
    let total = 0;

    for (let row = 1; row <= layout.rows; row += 1) {
      for (let col = 1; col <= layout.cols; col += 1) {
        if (isBaseCellStockAssignable(getBaseCell(layout, cellKey(row, col)))) {
          total += 1;
        }
      }
    }

    return total;
  }, [layout]);
  const selectedAisleGroups = useMemo(() => {
    return Array.from(
      new Set(
        selectedCells
          .map((key) => layout.aisleCells[key]?.groupId)
          .filter((groupId): groupId is string => Boolean(groupId)),
      ),
    );
  }, [layout.aisleCells, selectedCells]);
  const selectedAisleGroupId = selectedAisleGroups.length === 1 ? selectedAisleGroups[0] : "";
  const selectedAisleGroupName = selectedAisleGroupId ? aisleGroupLabel(layout.aisleCells, selectedAisleGroupId) : "";

  const selectedStockIds = useMemo(() => {
    const ids = new Set<string>();

    selectedCells.forEach((key) => {
      const stockId = layout.cells[key];
      if (stockId && !aisleSet.has(key) && isBaseCellStockAssignable(getBaseCell(layout, key))) {
        ids.add(stockId);
      }
    });

    return ids;
  }, [aisleSet, layout, selectedCells]);

  const cells = useMemo(() => {
    const next = [];

    for (let row = 1; row <= layout.rows; row += 1) {
      for (let col = 1; col <= layout.cols; col += 1) {
        const key = cellKey(row, col);
        const aisleCell = layout.aisleCells[key];
        const aisle = Boolean(aisleCell);
        const baseCell = getBaseCell(layout, key);
        const baseAssignable = isBaseCellStockAssignable(baseCell);
        next.push({
          key,
          row,
          col,
          baseCell,
          baseType: baseCell.type,
          baseLabel: baseCell.label,
          baseAssignable,
          aisle,
          aisleRole: aisleCell?.role,
          aisleDirection: aisleCell?.direction,
          aisleColor: aisleCell?.color,
          aisleLabel: aisleCell?.label,
          aisleGroupId: aisleCell?.groupId,
          locked: Boolean(layout.lockedCells[key]),
          stock: aisle || !baseAssignable ? undefined : stockById.get(layout.cells[key]),
        });
      }
    }

    return next;
  }, [layout, stockById]);

  const stockLocations = useMemo(() => {
    const locations = new Map<string, string[]>();

    cells.forEach((cell) => {
      if (!cell.stock) {
        return;
      }

      const next = locations.get(cell.stock.id) ?? [];
      next.push(cellLabel(cell.row, cell.col));
      locations.set(cell.stock.id, next);
    });

    return locations;
  }, [cells]);

  const searchMatches = useMemo(() => {
    const term = normaliseSearch(searchTerm);

    if (!term) {
      return new Set<string>();
    }

    return new Set(
      layout.stocks.filter((stock) => stockMatchesTerm(stock, term, stockLocations.get(stock.id) ?? [])).map((stock) => stock.id),
    );
  }, [layout.stocks, searchTerm, stockLocations]);

  const cellSearchMatches = useMemo(() => {
    const term = normaliseSearch(searchTerm);

    if (!term) {
      return new Set<string>();
    }

    return new Set(
      cells
        .filter((cell) => cellLabel(cell.row, cell.col).toLowerCase().includes(term) || (cell.stock && searchMatches.has(cell.stock.id)))
        .map((cell) => cell.key),
    );
  }, [cells, searchMatches, searchTerm]);

  const quickResults = useMemo(() => {
    const term = normaliseSearch(scanTerm || searchTerm);
    const stocks = [...layout.stocks].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

    if (!term) {
      return stocks.slice(0, 5);
    }

    return stocks.filter((stock) => stockMatchesTerm(stock, term, stockLocations.get(stock.id) ?? [])).slice(0, 8);
  }, [layout.stocks, scanTerm, searchTerm, stockLocations]);

  const activeStock = editingStockId ? stockById.get(editingStockId) ?? null : null;
  const movingStock = movingStockId ? stockById.get(movingStockId) ?? null : null;
  const activeStockLockedCellCount = useMemo(() => {
    if (!editingStockId) {
      return 0;
    }

    return cells.filter((cell) => cell.stock?.id === editingStockId && cell.locked).length;
  }, [cells, editingStockId]);

  const stockCounts = useMemo(() => {
    const counts = new Map<string, number>();
    cells.forEach((cell) => {
      if (cell.stock) {
        counts.set(cell.stock.id, (counts.get(cell.stock.id) ?? 0) + 1);
      }
    });
    return counts;
  }, [cells]);

  const filledCells = cells.filter((cell) => cell.stock).length;
  const totalCells = layout.rows * layout.cols;
  const canApplyGridSize =
    isAdmin && (gridSizeDraft.rows !== String(layout.rows) || gridSizeDraft.cols !== String(layout.cols));
  const canPasteCopiedCells = Boolean(copiedCells && selectedCells.length > 0);
  const canUndoLayout = undoStack.length > 0 && syncStatus !== "saving";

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
    setGridSizeDraft({ rows: String(layout.rows), cols: String(layout.cols) });
  }, [layout.rows, layout.cols]);

  useEffect(() => {
    function handlePopState() {
      setPath(window.location.pathname);
    }

    window.addEventListener("popstate", handlePopState);

    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    setUserEdits(
      Object.fromEntries(
        users.map((teamUser) => [
          teamUser.id,
          {
            username: teamUser.username,
            password: "",
            role: teamUser.role,
          },
        ]),
      ),
    );
  }, [users]);

  useEffect(() => {
    if (currentPage === "staff" && isAdmin) {
      void refreshUsers();
    }
  }, [currentPage, isAdmin]);

  useEffect(() => {
    if (currentPage === "image") {
      visualAutoFitRef.current = true;
    }
  }, [currentPage]);

  useEffect(() => {
    if (currentPage !== "image" || !visualMapCanvasRef.current) {
      return;
    }

    const size = drawWarehouseImage(visualMapCanvasRef.current);
    setVisualCanvasSize(size);

    if (visualAutoFitRef.current) {
      window.requestAnimationFrame(() => {
        const viewportWidth = visualMapViewportRef.current?.clientWidth ?? 0;
        const nextZoom = viewportWidth > 0 ? clamp((viewportWidth - 32) / size.width, 0.12, 1) : 0.5;
        setVisualZoom(Number(nextZoom.toFixed(2)));
        visualAutoFitRef.current = false;
      });
    }
  }, [cells, currentPage, filledCells, layout, stockCounts, totalAisleCells, totalBoxSlots, totalLockedCells]);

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
      const startKey = pointerStartKeyRef.current;
      const moveTargetKey = dragMoveTargetRef.current;

      if (
        dragActionRef.current === "move" &&
        startKey &&
        moveTargetKey &&
        moveTargetKey !== startKey &&
        pointerMovedRef.current
      ) {
        moveSelectedCellsTo(moveTargetKey);
      }

      if (dragActionRef.current === "select" && startKey && pointerTypeRef.current === "touch" && !pointerMovedRef.current) {
        setSelectedCells((current) =>
          current.includes(startKey) ? current.filter((key) => key !== startKey) : [...current, startKey],
        );
        selectionAnchorRef.current = startKey;
      }

      pointerStartKeyRef.current = null;
      pointerMovedRef.current = false;
      pointerTypeRef.current = "";
      dragActionRef.current = "";
      dragMoveTargetRef.current = null;
      pointerBaseSelectionRef.current = [];
      pointerSelectionModeRef.current = "replace";
      setDragMoveTarget(null);
      setDragStart(null);
    }

    window.addEventListener("pointerup", stopDragging);
    window.addEventListener("pointercancel", stopDragging);

    return () => {
      window.removeEventListener("pointerup", stopDragging);
      window.removeEventListener("pointercancel", stopDragging);
    };
  }, [isAdmin, layout, selectedCells, selectedUnlockedCells, user]);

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
        nextUser.role === "admin" ? getHistory() : Promise.resolve({ history: [] }),
        nextUser.role === "admin" ? getUsers() : Promise.resolve({ users: [] }),
      ]);

      setLayout(layoutResponse.layout);
      setUndoStack([]);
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
      const [layoutResponse, historyResponse] = await Promise.all([
        getLayout(),
        user?.role === "admin" ? getHistory() : Promise.resolve({ history: [] }),
      ]);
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
    setUndoStack([]);
    setEditingStockId(null);
    setDraft(emptyDraft);
    setScanTerm("");
    setQuickMessage("");
    setMovingStockId(null);
  }

  function navigate(nextPath: string) {
    window.history.pushState({}, "", nextPath);
    setPath(nextPath);
  }

  async function refreshUsers() {
    if (!isAdmin) {
      return;
    }

    try {
      const response = await getUsers();
      setUsers(response.users);
    } catch (error) {
      setTeamError(getErrorMessage(error));
    }
  }

  function updateSharedLayout(updater: (current: WarehouseLayout) => WarehouseLayout, audit: SaveAudit) {
    setLayout((current) => {
      const snapshot = cloneLayout(current);
      const next = updater(current);
      setUndoStack((stack) => [...stack, snapshot].slice(-UNDO_LIMIT));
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

  function createUndoLayout(previousLayout: WarehouseLayout) {
    if (isAdmin) {
      return cloneLayout(previousLayout);
    }

    const current = cloneLayout(layout);
    const previous = cloneLayout(previousLayout);
    const previousStockIds = new Set(previous.stocks.map((stock) => stock.id));
    const lockedStockIds = new Set(
      Object.keys(current.lockedCells)
        .map((key) => current.cells[key])
        .filter((stockId): stockId is string => Boolean(stockId)),
    );
    const currentStockById = new Map(current.stocks.map((stock) => [stock.id, stock]));
    const stocks = [
      ...previous.stocks,
      ...current.stocks.filter((stock) => !previousStockIds.has(stock.id)),
    ].map((stock) => ({ ...(lockedStockIds.has(stock.id) ? currentStockById.get(stock.id) ?? stock : stock) }));
    const stockIds = new Set(stocks.map((stock) => stock.id));
    const cells: Record<string, string> = {};

    Object.entries(previous.cells).forEach(([key, stockId]) => {
      const { row, col } = parseCellKey(key);

      if (
        row >= 1 &&
        row <= current.rows &&
        col >= 1 &&
        col <= current.cols &&
        !current.aisleCells[key] &&
        isBaseCellStockAssignable(getBaseCell(current, key)) &&
        stockIds.has(stockId)
      ) {
        cells[key] = stockId;
      }
    });

    Object.keys(current.lockedCells).forEach((key) => {
      const stockId = current.cells[key];

      if (stockId && isBaseCellStockAssignable(getBaseCell(current, key)) && stockIds.has(stockId)) {
        cells[key] = stockId;
      } else {
        delete cells[key];
      }
    });

    Object.keys(current.aisleCells).forEach((key) => {
      delete cells[key];
    });

    return {
      ...previous,
      warehouseName: current.warehouseName,
      rows: current.rows,
      cols: current.cols,
      baseLayoutId: current.baseLayoutId,
      baseCells: current.baseCells,
      cells,
      lockedCells: current.lockedCells,
      aisleCells: current.aisleCells,
      stocks,
    };
  }

  function undoLastLayoutChange() {
    const previousLayout = undoStack[undoStack.length - 1];

    if (!previousLayout || syncStatus === "saving") {
      return;
    }

    const nextLayout = createUndoLayout(previousLayout);
    setUndoStack((stack) => stack.slice(0, -1));
    setLayout(nextLayout);
    setSelectedCells((current) =>
      current.filter((key) => {
        const { row, col } = parseCellKey(key);
        return row >= 1 && row <= nextLayout.rows && col >= 1 && col <= nextLayout.cols;
      }),
    );
    void persistLayout(nextLayout, {
      action: "undo_layout",
      summary: `${user?.name ?? "User"} undid the last layout change`,
    });
    setQuickMessage("Undid last change");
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

    if (!isGridSizeAllowed(rows, cols)) {
      setSyncStatus("error");
      setSyncError(`This map would have ${rows * cols} cells. Keep the map under ${MAX_GRID_CELLS.toLocaleString()} cells.`);
      return;
    }

    updateSharedLayout(
      (current) => {
        const cells: Record<string, string> = {};
        const baseCells: Record<string, BaseCell> = {};
        const lockedCells: Record<string, true> = {};
        const aisleCells: Record<string, AisleCell> = {};

        Object.entries(current.baseCells).forEach(([key, baseCell]) => {
          const { row, col } = parseCellKey(key);
          if (row <= rows && col <= cols) {
            baseCells[key] = { ...baseCell };
          }
        });

        Object.entries(current.cells).forEach(([key, stockId]) => {
          const { row, col } = parseCellKey(key);
          if (row <= rows && col <= cols) {
            cells[key] = stockId;
          }
        });

        Object.entries(current.lockedCells).forEach(([key, locked]) => {
          const { row, col } = parseCellKey(key);
          if (locked && row <= rows && col <= cols) {
            lockedCells[key] = true;
          }
        });

        Object.entries(current.aisleCells).forEach(([key, aisle]) => {
          const { row, col } = parseCellKey(key);
          if (aisle && row <= rows && col <= cols) {
            aisleCells[key] = aisle;
            delete cells[key];
            delete lockedCells[key];
          }
        });

        return { ...current, rows, cols, baseCells, cells, lockedCells, aisleCells };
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

  function insertGridLine(axis: "row" | "col", placement: "before" | "after") {
    if (!isAdmin) {
      return;
    }

    const bounds = getSelectionBounds(selectedCells);
    const insertingRow = axis === "row";
    const currentSize = insertingRow ? layout.rows : layout.cols;
    const maxSize = insertingRow ? MAX_ROWS : MAX_COLS;

    if (currentSize >= maxSize) {
      setSyncStatus("error");
      setSyncError(`The map is already at the ${maxSize} ${insertingRow ? "row" : "column"} limit.`);
      return;
    }

    const insertIndex = bounds
      ? placement === "before"
        ? insertingRow
          ? bounds.minRow
          : bounds.minCol
        : (insertingRow ? bounds.maxRow : bounds.maxCol) + 1
      : currentSize + 1;
    const nextRows = insertingRow ? layout.rows + 1 : layout.rows;
    const nextCols = insertingRow ? layout.cols : layout.cols + 1;
    const safeIndex = clamp(insertIndex, 1, currentSize + 1);

    if (!isGridSizeAllowed(nextRows, nextCols)) {
      setSyncStatus("error");
      setSyncError(`This map would go over ${MAX_GRID_CELLS.toLocaleString()} cells.`);
      return;
    }

    updateSharedLayout(
      (current) => {
        const rows = insertingRow ? current.rows + 1 : current.rows;
        const cols = insertingRow ? current.cols : current.cols + 1;

        return {
          ...current,
          rows,
          cols,
          baseCells: shiftRecordForInsert(current.baseCells, axis, safeIndex, rows, cols, (baseCell) => ({ ...baseCell })),
          cells: shiftRecordForInsert(current.cells, axis, safeIndex, rows, cols),
          lockedCells: shiftRecordForInsert(current.lockedCells, axis, safeIndex, rows, cols),
          aisleCells: shiftRecordForInsert(current.aisleCells, axis, safeIndex, rows, cols, (aisle) => ({ ...aisle })),
        };
      },
      {
        action: "resize_map",
        summary: `${user?.name ?? "Admin"} inserted ${insertingRow ? "row" : "column"} ${safeIndex}`,
      },
    );

    const insertedKeys = insertingRow
      ? Array.from({ length: nextCols }, (_, index) => cellKey(safeIndex, index + 1))
      : Array.from({ length: nextRows }, (_, index) => cellKey(index + 1, safeIndex));

    setSelectedCells(insertedKeys);
  }

  function applyGridSize() {
    if (!isAdmin) {
      return;
    }

    const rows = parseGridSizeInput(gridSizeDraft.rows, MIN_ROWS, MAX_ROWS);
    const cols = parseGridSizeInput(gridSizeDraft.cols, MIN_COLS, MAX_COLS);

    if (rows === null || cols === null) {
      setSyncStatus("error");
      setSyncError(`Enter rows from 1 to ${MAX_ROWS} and columns from 1 to ${MAX_COLS} before applying.`);
      return;
    }

    if (!isGridSizeAllowed(rows, cols)) {
      setSyncStatus("error");
      setSyncError(`This map would have ${rows * cols} cells. Keep the map under ${MAX_GRID_CELLS.toLocaleString()} cells.`);
      return;
    }

    setGridSizeDraft({ rows: String(rows), cols: String(cols) });

    if (rows === layout.rows && cols === layout.cols) {
      setSyncError("");
      return;
    }

    resizeWarehouse(rows, cols);
  }

  function handleCellPointerDown(event: PointerEvent<HTMLButtonElement>, key: string) {
    if (gridMode !== "select") {
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const additive = event.ctrlKey || event.metaKey;
    const extending = event.shiftKey && Boolean(selectionAnchorRef.current);
    const anchorKey = extending ? selectionAnchorRef.current ?? key : key;

    pointerStartKeyRef.current = key;
    pointerMovedRef.current = false;
    pointerTypeRef.current = event.pointerType;

    if (event.pointerType !== "touch" && !additive && !extending && selectedCells.includes(key) && selectedCells.length > 0) {
      dragActionRef.current = "move";
      dragMoveTargetRef.current = key;
      setDragMoveTarget(key);
      return;
    }

    dragActionRef.current = "select";
    pointerBaseSelectionRef.current = additive ? selectedCells : [];
    pointerSelectionModeRef.current = additive && !extending ? "toggle" : additive ? "add" : "replace";
    setDragStart(anchorKey);

    if (event.pointerType !== "touch") {
      const keys = getSelectionRectangle(anchorKey, key);
      setSelectedCells(mergeCellSelection(pointerBaseSelectionRef.current, keys, pointerSelectionModeRef.current));
      selectionAnchorRef.current = anchorKey;
    }
  }

  function handleCellPointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (gridMode !== "select" || !pointerStartKeyRef.current) {
      return;
    }

    event.preventDefault();
    const nextKey = getCellKeyFromPoint(event.clientX, event.clientY);

    if (nextKey) {
      if (nextKey !== pointerStartKeyRef.current) {
        pointerMovedRef.current = true;
      }

      if (dragActionRef.current === "move") {
        dragMoveTargetRef.current = nextKey;
        setDragMoveTarget(nextKey);
        return;
      }

      if (dragStart) {
        const mode = pointerSelectionModeRef.current === "toggle" ? "add" : pointerSelectionModeRef.current;
        setSelectedCells(mergeCellSelection(pointerBaseSelectionRef.current, getSelectionRectangle(dragStart, nextKey), mode));
      }
    }
  }

  function handleCellPointerEnter(key: string) {
    if (gridMode !== "select" || !dragStart || dragActionRef.current !== "select") {
      return;
    }

    if (key !== pointerStartKeyRef.current) {
      pointerMovedRef.current = true;
    }
    const mode = pointerSelectionModeRef.current === "toggle" ? "add" : pointerSelectionModeRef.current;
    setSelectedCells(mergeCellSelection(pointerBaseSelectionRef.current, getSelectionRectangle(dragStart, key), mode));
  }

  function clearSelection() {
    setDragStart(null);
    selectionAnchorRef.current = null;
    setSelectedCells([]);
  }

  function getCellKeyFromPoint(x: number, y: number) {
    const element = document.elementFromPoint(x, y);
    const cell = element?.closest<HTMLElement>("[data-cell-key]");
    return cell?.dataset.cellKey ?? null;
  }

  function scrollCellIntoView(key: string) {
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-cell-key="${key}"]`)?.scrollIntoView({
        block: "center",
        inline: "center",
      });
    });
  }

  function selectCell(key: string) {
    setGridMode("select");
    setSelectedCells([key]);
    selectionAnchorRef.current = key;
    scrollCellIntoView(key);
  }

  function applySelection(keys: string[], mode: SelectionMergeMode = "replace") {
    setGridMode("select");
    setSelectedCells((current) => mergeCellSelection(current, keys, mode));

    if (keys[0]) {
      selectionAnchorRef.current = keys[0];
      scrollCellIntoView(keys[0]);
    }
  }

  function selectRow(row: number, mode: SelectionMergeMode = "replace") {
    const keys = Array.from({ length: layout.cols }, (_, index) => cellKey(row, index + 1));
    applySelection(keys, mode);
  }

  function selectColumn(col: number, mode: SelectionMergeMode = "replace") {
    const keys = Array.from({ length: layout.rows }, (_, index) => cellKey(index + 1, col));
    applySelection(keys, mode);
  }

  function selectSelectedRows() {
    const rows = new Set(selectedCells.map((key) => parseCellKey(key).row));

    if (rows.size === 0) {
      return;
    }

    const keys = Array.from(rows).flatMap((row) =>
      Array.from({ length: layout.cols }, (_, index) => cellKey(row, index + 1)),
    );
    setGridMode("select");
    setSelectedCells(keys);
    selectionAnchorRef.current = keys[0] ?? null;
    scrollCellIntoView(keys[0]);
  }

  function selectSelectedColumns() {
    const cols = new Set(selectedCells.map((key) => parseCellKey(key).col));

    if (cols.size === 0) {
      return;
    }

    const keys = Array.from(cols).flatMap((col) =>
      Array.from({ length: layout.rows }, (_, index) => cellKey(index + 1, col)),
    );
    setGridMode("select");
    setSelectedCells(keys);
    selectionAnchorRef.current = keys[0] ?? null;
    scrollCellIntoView(keys[0]);
  }

  function selectAisleGroup(groupId: string) {
    const keys = aisleGroupKeys(layout.aisleCells, groupId);

    if (keys.length === 0) {
      return;
    }

    setGridMode("select");
    setSelectedCells(keys);
    scrollCellIntoView(keys[0]);
  }

  function selectStockCells(stockId: string) {
    const keys = Object.entries(layout.cells)
      .filter(([, assignedStockId]) => assignedStockId === stockId)
      .map(([key]) => key);

    setGridMode("select");
    setSelectedCells(keys);

    if (keys[0]) {
      scrollCellIntoView(keys[0]);
    }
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

  function chooseStock(stockId: string) {
    const stock = stockById.get(stockId);

    loadStock(stockId);
    selectStockCells(stockId);
    setSearchTerm(stock?.sku || stock?.name || "");
    setQuickMessage(stock ? `${stock.name} selected` : "");
  }

  function startMoveStock(stockId: string) {
    const stock = stockById.get(stockId);

    if (!stock) {
      return;
    }

    setMovingStockId(stock.id);
    setEditingStockId(stock.id);
    setDraft({
      name: stock.name,
      sku: stock.sku,
      quantity: stock.quantity,
      zone: stock.zone,
      notes: stock.notes,
      color: stock.color,
    });
    setGridMode("select");
    setSelectedCells([]);
    setQuickMessage(`${stock.name} ready to move`);
  }

  function handleScanSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    runQuickSearch(scanTerm);
  }

  function runQuickSearch(value: string) {
    const term = normaliseSearch(value);

    if (!term) {
      setQuickMessage("");
      return;
    }

    setSearchTerm(value.trim());

    const exactCell = cells.find((cell) => cellLabel(cell.row, cell.col).toLowerCase() === term);

    if (exactCell) {
      selectCell(exactCell.key);
      setQuickMessage(`${cellLabel(exactCell.row, exactCell.col)} selected`);
      return;
    }

    const matches = layout.stocks.filter((stock) => stockMatchesTerm(stock, term, stockLocations.get(stock.id) ?? []));
    const exactStock =
      matches.find((stock) => stock.sku.toLowerCase() === term || stock.name.toLowerCase() === term) ??
      (matches.length === 1 ? matches[0] : null);

    if (exactStock) {
      chooseStock(exactStock.id);
      return;
    }

    setQuickMessage(matches.length > 0 ? `${matches.length} matches found` : "No matching stock");
  }

  async function handleScanImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    const Detector = (window as BarcodeDetectorWindow).BarcodeDetector;

    if (!Detector || !("createImageBitmap" in window)) {
      setSyncStatus("error");
      setSyncError("Camera barcode detection is not available in this browser. Use the scan field instead.");
      return;
    }

    try {
      const bitmap = await createImageBitmap(file);
      const detector = new Detector({
        formats: ["aztec", "code_128", "code_39", "code_93", "data_matrix", "ean_13", "ean_8", "itf", "pdf417", "qr_code", "upc_a", "upc_e"],
      });
      const results = await detector.detect(bitmap);
      bitmap.close();
      const value = results[0]?.rawValue?.trim();

      if (!value) {
        setSyncStatus("error");
        setSyncError("No barcode was found in that image.");
        return;
      }

      setScanTerm(value);
      runQuickSearch(value);
    } catch (error) {
      setSyncStatus("error");
      setSyncError(getErrorMessage(error));
    }
  }

  function copySelectedCells() {
    const bounds = getSelectionBounds(selectedCells);

    if (!bounds) {
      setSyncStatus("error");
      setSyncError("Select cells before copying.");
      return;
    }

    const cellsToCopy = selectedCells
      .map((key) => {
        const { row, col } = parseCellKey(key);
        const aisle = layout.aisleCells[key];

        return {
          rowOffset: row - bounds.minRow,
          colOffset: col - bounds.minCol,
          stockId: aisle ? null : layout.cells[key] ?? null,
          aisle: aisle ? { ...aisle } : null,
          baseCell: layout.baseCells[key] ? { ...layout.baseCells[key] } : null,
        };
      })
      .sort((a, b) => a.rowOffset - b.rowOffset || a.colOffset - b.colOffset);

    setCopiedCells({
      cells: cellsToCopy,
      width: bounds.maxCol - bounds.minCol + 1,
      height: bounds.maxRow - bounds.minRow + 1,
    });
    setSyncError("");
    setQuickMessage(`Copied ${cellsToCopy.length} cell${cellsToCopy.length === 1 ? "" : "s"}`);
  }

  function pasteCopiedCells() {
    if (!copiedCells) {
      setSyncStatus("error");
      setSyncError("Copy cells before pasting.");
      return;
    }

    const destinationBounds = getSelectionBounds(selectedCells);

    if (!destinationBounds) {
      setSyncStatus("error");
      setSyncError("Select a destination cell before pasting.");
      return;
    }

    const copiedAisleCount = copiedCells.cells.filter((cell) => cell.aisle).length;
    const copiedBaseCellCount = copiedCells.cells.filter((cell) => cell.baseCell).length;

    if ((copiedAisleCount > 0 || copiedBaseCellCount > 0) && !isAdmin) {
      setSyncStatus("error");
      setSyncError("Only admins can paste copied warehouse structure.");
      return;
    }

    const missingCopiedStock = copiedCells.cells.some((cell) => !cell.aisle && cell.stockId && !stockById.has(cell.stockId));

    if (missingCopiedStock) {
      setSyncStatus("error");
      setSyncError("One of the copied stock items no longer exists.");
      return;
    }

    const pasteTargets = copiedCells.cells.flatMap((copiedCell) => {
      const row = destinationBounds.minRow + copiedCell.rowOffset;
      const col = destinationBounds.minCol + copiedCell.colOffset;

      if (row < 1 || row > layout.rows || col < 1 || col > layout.cols) {
        return [];
      }

      return [{ key: cellKey(row, col), copiedCell }];
    });
    const editableTargets = pasteTargets.filter(({ key, copiedCell }) => {
      const targetBaseCell = copiedCell.baseCell ?? getBaseCell(layout, key);

      if (isAdmin) {
        return Boolean(copiedCell.aisle || copiedCell.baseCell || isBaseCellStockAssignable(targetBaseCell));
      }

      return (
        !copiedCell.aisle &&
        !copiedCell.baseCell &&
        !layout.aisleCells[key] &&
        isBaseCellStockAssignable(targetBaseCell) &&
        !layout.lockedCells[key]
      );
    });

    if (editableTargets.length === 0) {
      setSyncStatus("error");
      setSyncError("Copied cells cannot be pasted into locked, structural, or out-of-map cells.");
      return;
    }

    const editableAisleCount = editableTargets.filter(({ copiedCell }) => copiedCell.aisle).length;
    const editableBaseCount = editableTargets.filter(({ copiedCell }) => copiedCell.baseCell).length;
    const onlyPastingStructure =
      editableTargets.length > 0 &&
      editableTargets.every(({ copiedCell }) => Boolean(copiedCell.aisle || copiedCell.baseCell) && !copiedCell.stockId);

    updateSharedLayout(
      (current) => {
        const baseCells = { ...current.baseCells };
        const cells = { ...current.cells };
        const lockedCells = { ...current.lockedCells };
        const aisleCells = { ...current.aisleCells };
        const stockIds = new Set(current.stocks.map((stock) => stock.id));
        const pastedAisleGroups = new Map<string, string>();

        editableTargets.forEach(({ key, copiedCell }) => {
          if (copiedCell.aisle) {
            const sourceGroupId = copiedCell.aisle.groupId || key;
            let targetGroupId = pastedAisleGroups.get(sourceGroupId);

            if (!targetGroupId) {
              targetGroupId = createId("aisle");
              pastedAisleGroups.set(sourceGroupId, targetGroupId);
            }

            aisleCells[key] = { ...copiedCell.aisle, groupId: targetGroupId };
            delete cells[key];
            delete lockedCells[key];
            return;
          }

          if (copiedCell.baseCell) {
            if (copiedCell.baseCell.type === "storage" && !copiedCell.baseCell.label) {
              delete baseCells[key];
            } else {
              baseCells[key] = { ...copiedCell.baseCell };
            }

            delete aisleCells[key];

            if (lockedBaseTypes.has(copiedCell.baseCell.type)) {
              lockedCells[key] = true;
            } else {
              delete lockedCells[key];
            }
          }

          if (isAdmin) {
            delete aisleCells[key];
          }

          const targetBaseCell = copiedCell.baseCell ?? getBaseCell({ ...current, baseCells }, key);

          if (!isBaseCellStockAssignable(targetBaseCell)) {
            delete cells[key];
          } else if (copiedCell.stockId && stockIds.has(copiedCell.stockId)) {
            cells[key] = copiedCell.stockId;
          } else {
            delete cells[key];
          }
        });

        return { ...current, baseCells, cells, lockedCells, aisleCells };
      },
      {
        action: onlyPastingStructure ? "update_base_layout" : "assign_stock",
        summary: `${user?.name ?? "User"} pasted ${editableBaseCount + editableAisleCount > 0 ? "copied structure" : "copied cells"} to ${formatCellSelection(editableTargets.map(({ key }) => key))}`,
      },
    );

    setQuickMessage(`Pasted ${editableTargets.length} cell${editableTargets.length === 1 ? "" : "s"}`);
  }

  function moveSelectedCellsTo(destinationKey: string) {
    const bounds = getSelectionBounds(selectedCells);

    if (!bounds) {
      return;
    }

    const destination = parseCellKey(destinationKey);
    const targets = selectedCells.map((sourceKey) => {
      const source = parseCellKey(sourceKey);
      return {
        sourceKey,
        targetKey: cellKey(destination.row + source.row - bounds.minRow, destination.col + source.col - bounds.minCol),
      };
    });
    const outsideMap = targets.some(({ targetKey }) => {
      const { row, col } = parseCellKey(targetKey);
      return row < 1 || row > layout.rows || col < 1 || col > layout.cols;
    });

    if (outsideMap) {
      setSyncStatus("error");
      setSyncError("Dragged cells would land outside the map.");
      return;
    }

    const unchanged = targets.every(({ sourceKey, targetKey }) => sourceKey === targetKey);

    if (unchanged) {
      return;
    }

    if (!isAdmin) {
      const editableSourceSet = new Set(selectedUnlockedCells);
      const editableTargets = targets.filter(({ sourceKey, targetKey }) => {
        const targetBaseCell = getBaseCell(layout, targetKey);
        return (
          editableSourceSet.has(sourceKey) &&
          !layout.aisleCells[targetKey] &&
          isBaseCellStockAssignable(targetBaseCell) &&
          !layout.lockedCells[targetKey]
        );
      });

      if (editableTargets.length === 0) {
        setSyncStatus("error");
        setSyncError("Dragged cells cannot be moved into locked or structural cells.");
        return;
      }

      updateSharedLayout(
        (current) => {
          const cells = { ...current.cells };
          const snapshots = editableTargets.map(({ sourceKey, targetKey }) => ({
            sourceKey,
            targetKey,
            stockId: cells[sourceKey] ?? null,
          }));

          snapshots.forEach(({ sourceKey }) => {
            delete cells[sourceKey];
          });
          snapshots.forEach(({ targetKey, stockId }) => {
            if (stockId) {
              cells[targetKey] = stockId;
            } else {
              delete cells[targetKey];
            }
          });

          return { ...current, cells };
        },
        {
          action: "assign_stock",
          summary: `${user?.name ?? "User"} moved ${formatCellSelection(editableTargets.map(({ sourceKey }) => sourceKey))} to ${formatCellSelection(editableTargets.map(({ targetKey }) => targetKey))}`,
        },
      );

      setSelectedCells(editableTargets.map(({ targetKey }) => targetKey));
      setQuickMessage(`Moved ${editableTargets.length} cell${editableTargets.length === 1 ? "" : "s"}`);
      return;
    }

    updateSharedLayout(
      (current) => {
        const baseCells = { ...current.baseCells };
        const cells = { ...current.cells };
        const lockedCells = { ...current.lockedCells };
        const aisleCells = { ...current.aisleCells };
        const snapshots = targets.map(({ sourceKey, targetKey }) => ({
          sourceKey,
          targetKey,
          baseCell: baseCells[sourceKey] ? { ...baseCells[sourceKey] } : null,
          stockId: cells[sourceKey] ?? null,
          locked: Boolean(lockedCells[sourceKey]),
          aisle: aisleCells[sourceKey] ? { ...aisleCells[sourceKey] } : null,
        }));

        snapshots.forEach(({ sourceKey }) => {
          delete baseCells[sourceKey];
          delete cells[sourceKey];
          delete lockedCells[sourceKey];
          delete aisleCells[sourceKey];
        });

        snapshots.forEach(({ targetKey, baseCell, stockId, locked, aisle }) => {
          if (baseCell) {
            baseCells[targetKey] = baseCell;
          } else {
            delete baseCells[targetKey];
          }

          if (locked) {
            lockedCells[targetKey] = true;
          } else {
            delete lockedCells[targetKey];
          }

          if (aisle) {
            aisleCells[targetKey] = aisle;
          } else {
            delete aisleCells[targetKey];
          }

          if (stockId && isBaseCellStockAssignable(baseCell ?? getBaseCell({ ...current, baseCells }, targetKey))) {
            cells[targetKey] = stockId;
          } else {
            delete cells[targetKey];
          }
        });

        return { ...current, baseCells, cells, lockedCells, aisleCells };
      },
      {
        action: "update_base_layout",
        summary: `${user?.name ?? "Admin"} dragged ${formatCellSelection(selectedCells)} to ${formatCellSelection(targets.map(({ targetKey }) => targetKey))}`,
      },
    );

    setSelectedCells(targets.map(({ targetKey }) => targetKey));
    setQuickMessage(`Moved ${targets.length} cell${targets.length === 1 ? "" : "s"}`);
  }

  function moveStockToSelection() {
    if (!movingStockId || selectedUnlockedCells.length === 0) {
      setSyncStatus("error");
      setSyncError(
        selectedUnavailableCount > 0
          ? "Structural cells cannot be used as stock destinations."
          : "Select the destination cells before moving stock.",
      );
      return;
    }

    const stock = stockById.get(movingStockId);

    updateSharedLayout(
      (current) => {
        const cells = { ...current.cells };

        Object.entries(cells).forEach(([key, assignedStockId]) => {
          if (assignedStockId === movingStockId && (isAdmin || !current.lockedCells[key])) {
            delete cells[key];
          }
        });

        selectedUnlockedCells.forEach((key) => {
          cells[key] = movingStockId;
        });

        return { ...current, cells };
      },
      {
        action: "assign_stock",
        summary: `${user?.name ?? "User"} moved ${stock?.name ?? "stock"} to ${formatCellSelection(selectedUnlockedCells)}`,
      },
    );

    setMovingStockId(null);
    setQuickMessage(`${stock?.name ?? "Stock"} moved`);
  }

  function saveStockDetails() {
    if (!editingStockId) {
      return;
    }

    if (!isAdmin && activeStockLockedCellCount > 0) {
      setSyncStatus("error");
      setSyncError("That stock appears in locked cells. Ask an admin to unlock it before changing details.");
      return;
    }

    if (!draft.name.trim() && !draft.sku.trim()) {
      return;
    }

    const stock: StockItem = {
      id: editingStockId,
      name: draft.name.trim() || "Unnamed stock",
      sku: draft.sku.trim(),
      quantity: draft.quantity.trim(),
      zone: draft.zone.trim(),
      notes: draft.notes.trim(),
      color: draft.color,
      updatedAt: new Date().toISOString(),
    };

    updateSharedLayout(
      (current) => ({
        ...current,
        stocks: current.stocks.map((item) => (item.id === stock.id ? stock : item)),
      }),
      {
        action: "edit_stock",
        summary: `${user?.name ?? "User"} updated ${stock.name}`,
      },
    );

    setQuickMessage(`${stock.name} updated`);
  }

  function applyStockToSelection() {
    if (selectedUnlockedCells.length === 0) {
      if (selectedLockedCount > 0) {
        setSyncStatus("error");
        setSyncError("Selected cells are locked. Ask an admin to unlock them first.");
      } else if (selectedUnavailableCount > 0) {
        setSyncStatus("error");
        setSyncError("Selected cells are structural areas. Change them to storage slots before assigning stock.");
      }
      return;
    }

    if (!draft.name.trim() && !draft.sku.trim()) {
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
        selectedUnlockedCells.forEach((key) => {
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
        summary: `${user?.name ?? "User"} changed ${formatCellSelection(selectedUnlockedCells)} to ${stock.name}`,
      },
    );

    setEditingStockId(stockId);
  }

  function clearSelectedCells() {
    if (selectedUnlockedCells.length === 0) {
      if (selectedLockedCount > 0) {
        setSyncStatus("error");
        setSyncError("Selected cells are locked. Ask an admin to unlock them first.");
      } else if (selectedUnavailableCount > 0) {
        setSyncStatus("error");
        setSyncError("Selected cells are structural areas. Change them to storage slots before clearing stock.");
      }
      return;
    }

    updateSharedLayout(
      (current) => {
        const cells = { ...current.cells };
        selectedUnlockedCells.forEach((key) => {
          delete cells[key];
        });
        return { ...current, cells };
      },
      {
        action: "clear_cells",
        summary: `${user?.name ?? "User"} cleared ${formatCellSelection(selectedUnlockedCells)}`,
      },
    );
  }

  function setSelectedBaseCells() {
    if (!isAdmin || selectedCells.length === 0) {
      return;
    }

    const label = baseCellLabel.trim().slice(0, 40);
    const option = baseCellOptions.find((item) => item.type === baseCellType);

    updateSharedLayout(
      (current) => {
        const baseCells = { ...current.baseCells };
        const cells = { ...current.cells };
        const lockedCells = { ...current.lockedCells };
        const aisleCells = { ...current.aisleCells };

        selectedCells.forEach((key) => {
          if (baseCellType === "storage" && !label) {
            delete baseCells[key];
          } else {
            baseCells[key] = { type: baseCellType, label };
          }

          delete aisleCells[key];

          if (lockedBaseTypes.has(baseCellType)) {
            lockedCells[key] = true;
            delete cells[key];
          } else {
            delete lockedCells[key];
          }

          if (nonStockBaseTypes.has(baseCellType)) {
            delete cells[key];
          }
        });

        return { ...current, baseCells, cells, lockedCells, aisleCells };
      },
      {
        action: "update_base_layout",
        summary: `${user?.name ?? "Admin"} changed ${formatCellSelection(selectedCells)} to ${label || option?.label || "base cells"}`,
      },
    );

    setQuickMessage(`Updated ${selectedCells.length} base cell${selectedCells.length === 1 ? "" : "s"}`);
  }

  function lockSelectedCells() {
    if (!isAdmin || selectedCells.length === 0) {
      return;
    }

    updateSharedLayout(
      (current) => {
        const lockedCells = { ...current.lockedCells };
        selectedCells.forEach((key) => {
          lockedCells[key] = true;
        });
        return { ...current, lockedCells };
      },
      {
        action: "lock_cells",
        summary: `${user?.name ?? "Admin"} locked ${formatCellSelection(selectedCells)}`,
      },
    );
  }

  function unlockSelectedCells() {
    if (!isAdmin || selectedCells.length === 0) {
      return;
    }

    updateSharedLayout(
      (current) => {
        const lockedCells = { ...current.lockedCells };
        selectedCells.forEach((key) => {
          delete lockedCells[key];
        });
        return { ...current, lockedCells };
      },
      {
        action: "unlock_cells",
        summary: `${user?.name ?? "Admin"} unlocked ${formatCellSelection(selectedCells)}`,
      },
    );
  }

  function markSelectedAsAisles() {
    if (!isAdmin || selectedCells.length === 0) {
      return;
    }

    updateSharedLayout(
      (current) => {
        const cells = { ...current.cells };
        const lockedCells = { ...current.lockedCells };
        const aisleCells = { ...current.aisleCells };
        const nextAisleRoles = createAisleSelection(selectedCells, aisleDirection, aisleColor, aisleLabel);

        Object.entries(nextAisleRoles).forEach(([key, role]) => {
          aisleCells[key] = role;
          delete cells[key];
          delete lockedCells[key];
        });

        return { ...current, cells, lockedCells, aisleCells };
      },
      {
        action: "mark_aisles",
        summary: `${user?.name ?? "Admin"} marked ${formatCellSelection(selectedCells)} as aisles`,
      },
    );
  }

  function clearSelectedAisles() {
    if (!isAdmin || selectedCells.length === 0) {
      return;
    }

    updateSharedLayout(
      (current) => {
        const aisleCells = { ...current.aisleCells };
        selectedCells.forEach((key) => {
          delete aisleCells[key];
        });
        return { ...current, aisleCells };
      },
      {
        action: "clear_aisles",
        summary: `${user?.name ?? "Admin"} cleared aisles from ${formatCellSelection(selectedCells)}`,
      },
    );
  }

  function deleteStock(stockId: string) {
    const stock = stockById.get(stockId);
    const assignedCells = Object.entries(layout.cells).filter(([, assignedStockId]) => assignedStockId === stockId);
    const affectedCells = assignedCells.filter(([key]) => isAdmin || !layout.lockedCells[key]).map(([key]) => key);

    if (!isAdmin && assignedCells.length > 0 && affectedCells.length === 0) {
      setSyncStatus("error");
      setSyncError("That stock is only in locked cells. Ask an admin to unlock it first.");
      return;
    }

    updateSharedLayout(
      (current) => {
        const cells = { ...current.cells };
        Object.entries(cells).forEach(([key, assignedStockId]) => {
          if (assignedStockId === stockId && (isAdmin || !current.lockedCells[key])) {
            delete cells[key];
          }
        });

        const stockStillAssigned = Object.values(cells).includes(stockId);

        return {
          ...current,
          cells,
          stocks: stockStillAssigned ? current.stocks : current.stocks.filter((item) => item.id !== stockId),
        };
      },
      {
        action: "delete_stock",
        summary:
          affectedCells.length > 0
            ? `${user?.name ?? "User"} removed ${stock?.name ?? "stock"} from ${formatCellSelection(affectedCells)}`
            : `${user?.name ?? "User"} deleted ${stock?.name ?? "stock"}`,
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
    setScanTerm("");
    setQuickMessage("");
    setMovingStockId(null);
  }

  function exportJson() {
    downloadFile(
      `${fileSlug(layout.warehouseName, "warehouse")}-layout.json`,
      JSON.stringify(layout, null, 2),
      "application/json",
    );
  }

  function exportCsv() {
    const rows = [
      ["Location", "Row", "Column", "Stock", "SKU", "Quantity", "Colour"].map(csvValue),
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
          cell.stock?.color ?? "",
        ].map(csvValue),
      );
    });

    downloadFile(
      `${fileSlug(layout.warehouseName, "warehouse")}-stock-map.csv`,
      rows.map((row) => row.join(",")).join("\n"),
      "text/csv",
    );
  }

  function drawWarehouseImage(canvas: HTMLCanvasElement, renderScale = Math.min(2, window.devicePixelRatio || 1)) {
    const cellSize = layout.rows > 60 || layout.cols > 60 ? 22 : layout.rows > 36 || layout.cols > 36 ? 28 : 38;
    const headerHeight = 74;
    const rowHeaderWidth = 46;
    const columnHeaderHeight = 24;
    const gridWidth = layout.cols * cellSize;
    const gridHeight = layout.rows * cellSize;
    const legendRows = Math.ceil(Math.max(layout.stocks.length, 1) / 3);
    const legendHeight = 34 + legendRows * 28;
    const padding = 24;
    const width = rowHeaderWidth + gridWidth + padding * 2;
    const height = headerHeight + columnHeaderHeight + gridHeight + legendHeight + padding;
    const context = canvas.getContext("2d");

    if (!context) {
      return { width, height };
    }

    canvas.width = Math.ceil(width * renderScale);
    canvas.height = Math.ceil(height * renderScale);
    context.scale(renderScale, renderScale);
    context.fillStyle = "#f4f7f5";
    context.fillRect(0, 0, width, height);

    context.fillStyle = "#172033";
    context.font = "700 24px Inter, Arial, sans-serif";
    context.fillText(layout.warehouseName || "Warehouse Layout", padding, 34);
    context.fillStyle = "#63706a";
    context.font = "700 12px Inter, Arial, sans-serif";
    context.fillText(
      `${layout.rows} rows x ${layout.cols} columns | ${totalBoxSlots} box slots | ${filledCells} filled | ${totalLockedCells} locked | ${totalAisleCells} aisle`,
      padding,
      56,
    );

    const left = padding + rowHeaderWidth;
    const top = headerHeight + columnHeaderHeight;

    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillStyle = "#63706a";
    context.font = "700 9px Inter, Arial, sans-serif";

    for (let col = 1; col <= layout.cols; col += 1) {
      const label = columnName(col);
      context.fillText(label, left + (col - 0.5) * cellSize, headerHeight + columnHeaderHeight / 2);
    }

    for (let row = 1; row <= layout.rows; row += 1) {
      context.fillText(String(row), padding + rowHeaderWidth / 2, top + (row - 0.5) * cellSize);
    }

    cells.forEach((cell) => {
      const x = left + (cell.col - 1) * cellSize;
      const y = top + (cell.row - 1) * cellSize;
      const fill = cell.stock?.color ?? baseCellFill(cell.baseType);

      context.fillStyle = cell.aisle ? "#ffffff" : fill;
      context.fillRect(x, y, cellSize, cellSize);
      context.strokeStyle = "#d8dfda";
      context.lineWidth = 1;
      context.strokeRect(x, y, cellSize, cellSize);

      if (cell.aisle) {
        const stripeWidth = Math.max(5, Math.floor(cellSize * 0.18));
        const blockWidth = Math.max(8, Math.floor(cellSize * 0.28));
        const blockHeight = Math.max(5, Math.floor(cellSize * 0.16));

        context.fillStyle = cell.aisleColor ?? defaultAisleColor;

        if (cell.aisleDirection === "horizontal") {
          context.fillRect(x, y + cellSize / 2 - stripeWidth / 2, cellSize, stripeWidth);
        } else {
          context.fillRect(x + cellSize / 2 - stripeWidth / 2, y, stripeWidth, cellSize);
        }

        if (cell.aisleRole !== "middle") {
          context.fillStyle = "#050505";
          context.fillRect(x + cellSize / 2 - blockWidth / 2, y + cellSize / 2 - blockHeight / 2, blockWidth, blockHeight);
        }

        if (cell.aisleLabel && (cell.aisleRole === "start" || cell.aisleRole === "single") && cellSize >= 34) {
          context.fillStyle = "#172033";
          context.font = "800 8px Inter, Arial, sans-serif";
          context.fillText(cell.aisleLabel.slice(0, 6), x + cellSize / 2, y + cellSize - 6);
        }
      }

      if (cell.locked && !cell.aisle) {
        context.strokeStyle = "rgba(18, 24, 38, 0.58)";
        context.lineWidth = 2;
        context.strokeRect(x + 2, y + 2, cellSize - 4, cellSize - 4);
      }

      if (cell.stock && !cell.aisle && cellSize >= 28) {
        context.fillStyle = readableTextColor(cell.stock.color);
        context.font = `800 ${cellSize >= 36 ? 10 : 8}px Inter, Arial, sans-serif`;
        context.fillText((cell.stock.sku || cell.stock.name).slice(0, cellSize >= 36 ? 8 : 5), x + cellSize / 2, y + cellSize / 2);
      } else if (!cell.stock && cell.baseLabel && !cell.baseAssignable && cellSize >= 34) {
        context.fillStyle = baseCellTextColor(cell.baseType);
        context.font = "800 7px Inter, Arial, sans-serif";
        context.fillText(cell.baseLabel.slice(0, 6), x + cellSize / 2, y + cellSize / 2);
      }
    });

    const legendTop = top + gridHeight + 26;
    context.textAlign = "left";
    context.fillStyle = "#172033";
    context.font = "800 14px Inter, Arial, sans-serif";
    context.fillText("Legend", padding, legendTop);

    const legendColumnWidth = Math.max(180, (width - padding * 2) / 3);
    layout.stocks.forEach((stock, index) => {
      const x = padding + (index % 3) * legendColumnWidth;
      const y = legendTop + 26 + Math.floor(index / 3) * 28;
      context.fillStyle = stock.color;
      context.fillRect(x, y - 11, 16, 16);
      context.strokeStyle = "rgba(0, 0, 0, 0.18)";
      context.strokeRect(x, y - 11, 16, 16);
      context.fillStyle = "#172033";
      context.font = "700 11px Inter, Arial, sans-serif";
      context.fillText(`${stock.sku || stock.name} (${stockCounts.get(stock.id) ?? 0})`, x + 24, y + 1);
    });

    return { width, height };
  }

  function setVisualMapZoom(nextZoom: number) {
    visualAutoFitRef.current = false;
    setVisualZoom(Number(clamp(nextZoom, 0.12, 3).toFixed(2)));
  }

  function fitVisualMapToWidth() {
    if (!visualCanvasSize.width) {
      return;
    }

    const viewportWidth = visualMapViewportRef.current?.clientWidth ?? 0;

    if (!viewportWidth) {
      return;
    }

    setVisualMapZoom((viewportWidth - 32) / visualCanvasSize.width);
  }

  function exportGridImage() {
    const canvas = document.createElement("canvas");
    drawWarehouseImage(canvas);

    canvas.toBlob((blob) => {
      if (blob) {
        downloadBlob(`${fileSlug(layout.warehouseName, "warehouse")}-grid.png`, blob);
      }
    }, "image/png");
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
        setScanTerm("");
        setQuickMessage("");
        setMovingStockId(null);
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

  async function saveTeamMember(userId: string) {
    const draft = userEdits[userId];

    if (!draft) {
      return;
    }

    setTeamError("");

    try {
      const response = await updateUser(userId, draft);
      setUsers(response.users);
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

        {currentPage === "map" ? (
          <label className="search-box">
            <Search size={18} aria-hidden="true" />
            <input
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Search stock or SKU"
              type="search"
            />
          </label>
        ) : (
          <div className="page-context">
            {currentPage === "staff" ? <Users size={18} aria-hidden="true" /> : <ImageDown size={18} aria-hidden="true" />}
            <span>{currentPage === "staff" ? "Staff and roles" : "Visual map"}</span>
          </div>
        )}

        <div className="top-actions">
          <span className={`sync-pill ${syncStatus}`}>
            {syncStatus === "error" ? <WifiOff size={15} aria-hidden="true" /> : <Wifi size={15} aria-hidden="true" />}
            {syncStatus === "saving" ? "Saving" : syncStatus === "error" ? "Offline" : "Shared"}
          </span>
          <span className="user-pill">
            <ShieldCheck size={15} aria-hidden="true" />
            {user.name} ({user.role})
          </span>
          {currentPage !== "map" && (
            <button
              type="button"
              className="ghost-button"
              onClick={() => navigate("/")}
            >
              <MapPinned size={17} aria-hidden="true" />
              Map
            </button>
          )}
          {currentPage !== "image" && (
            <button type="button" className="ghost-button" onClick={() => navigate("/map-image")}>
              <ImageDown size={17} aria-hidden="true" />
              Visual Map
            </button>
          )}
          {isAdmin && currentPage !== "staff" && (
            <button
              type="button"
              className="ghost-button"
              onClick={() => navigate("/staff")}
            >
              <Users size={17} aria-hidden="true" />
              Staff
            </button>
          )}
          {isAdmin && currentPage === "map" && (
            <>
              <button type="button" className="ghost-button" onClick={() => importInputRef.current?.click()}>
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
              <button type="button" className="ghost-button" onClick={exportGridImage}>
                <ImageDown size={17} aria-hidden="true" />
                PNG
              </button>
              <button type="button" className="icon-button" onClick={resetMap} title="Reset map" aria-label="Reset map">
                <RefreshCcw size={18} aria-hidden="true" />
              </button>
              <input ref={importInputRef} className="hidden-input" type="file" accept="application/json" onChange={importJson} />
            </>
          )}
          <button type="button" className="icon-button" onClick={handleLogout} title="Sign out" aria-label="Sign out">
            <LogOut size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      {syncError && <p className="global-notice">{syncError}</p>}

      {currentPage === "staff" ? (
        <section className="staff-page">
          <section className="staff-main panel-block">
            <div className="panel-heading">
              <Users size={18} aria-hidden="true" />
              <h2>Staff</h2>
            </div>

            {teamError && <p className="notice error">{teamError}</p>}

            <div className="staff-list">
              {users.map((teamUser) => {
                const edit = userEdits[teamUser.id] ?? {
                  username: teamUser.username,
                  password: "",
                  role: teamUser.role,
                };

                return (
                  <article className="staff-card" key={teamUser.id}>
                    <div className="staff-card-heading">
                      <strong>{teamUser.name}</strong>
                      <span>{teamUser.role}</span>
                    </div>

                    <div className="field-row">
                      <label className="field">
                        <span>Username</span>
                        <input
                          value={edit.username}
                          onChange={(event) =>
                            setUserEdits({
                              ...userEdits,
                              [teamUser.id]: { ...edit, username: event.target.value },
                            })
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Role</span>
                        <select
                          value={edit.role}
                          onChange={(event) =>
                            setUserEdits({
                              ...userEdits,
                              [teamUser.id]: {
                                ...edit,
                                role: event.target.value === "admin" ? "admin" : "assistant",
                              },
                            })
                          }
                        >
                          <option value="assistant">Assistant</option>
                          <option value="admin">Admin</option>
                        </select>
                      </label>
                    </div>

                    <label className="field">
                      <span>New password</span>
                      <div className="password-field">
                        <input
                          value={edit.password}
                          type={visiblePasswords[teamUser.id] ? "text" : "password"}
                          onChange={(event) =>
                            setUserEdits({
                              ...userEdits,
                              [teamUser.id]: { ...edit, password: event.target.value },
                            })
                          }
                        />
                        <button
                          type="button"
                          className="password-toggle"
                          onClick={() =>
                            setVisiblePasswords({
                              ...visiblePasswords,
                              [teamUser.id]: !visiblePasswords[teamUser.id],
                            })
                          }
                          title={visiblePasswords[teamUser.id] ? "Hide password" : "Show password"}
                          aria-label={visiblePasswords[teamUser.id] ? "Hide password" : "Show password"}
                        >
                          {visiblePasswords[teamUser.id] ? (
                            <EyeOff size={17} aria-hidden="true" />
                          ) : (
                            <Eye size={17} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </label>

                    <button type="button" className="primary-button" onClick={() => saveTeamMember(teamUser.id)}>
                      <Check size={17} aria-hidden="true" />
                      Save
                    </button>
                  </article>
                );
              })}
            </div>
          </section>

          <aside className="staff-side panel-block">
            <div className="panel-heading">
              <UserPlus size={18} aria-hidden="true" />
              <h2>Add Staff</h2>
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
              <button type="submit" className="secondary-button">
                <UserPlus size={17} aria-hidden="true" />
                Add user
              </button>
            </form>
          </aside>
        </section>
      ) : currentPage === "image" ? (
        <section className="visual-map-page">
          <section className="visual-map-toolbar panel-block">
            <div className="panel-heading">
              <ImageDown size={18} aria-hidden="true" />
              <h2>Visual Map</h2>
              <span className="count-pill">{Math.round(visualZoom * 100)}%</span>
            </div>

            <div className="visual-map-actions">
              <button type="button" className="secondary-button" onClick={() => setVisualMapZoom(visualZoom - 0.15)}>
                <ZoomOut size={17} aria-hidden="true" />
                Zoom out
              </button>
              <button type="button" className="secondary-button" onClick={fitVisualMapToWidth}>
                Fit width
              </button>
              <button type="button" className="secondary-button" onClick={() => setVisualMapZoom(visualZoom + 0.15)}>
                <ZoomIn size={17} aria-hidden="true" />
                Zoom in
              </button>
              <button type="button" className="primary-button" onClick={exportGridImage}>
                <ImageDown size={17} aria-hidden="true" />
                PNG
              </button>
            </div>
          </section>

          <section className="visual-map-viewer" aria-label="Zoomable warehouse map image" ref={visualMapViewportRef}>
            <canvas
              ref={visualMapCanvasRef}
              className="visual-map-canvas"
              style={{
                width: visualCanvasSize.width ? `${visualCanvasSize.width * visualZoom}px` : undefined,
                height: visualCanvasSize.height ? `${visualCanvasSize.height * visualZoom}px` : undefined,
              }}
            />
          </section>
        </section>
      ) : (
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
                  value={gridSizeDraft.rows}
                  min={MIN_ROWS}
                  max={MAX_ROWS}
                  type="number"
                  disabled={!isAdmin}
                  onChange={(event) => setGridSizeDraft((current) => ({ ...current, rows: event.target.value }))}
                />
              </label>
              <label className="field">
                <span>Columns</span>
                <input
                  value={gridSizeDraft.cols}
                  min={MIN_COLS}
                  max={MAX_COLS}
                  type="number"
                  disabled={!isAdmin}
                  onChange={(event) => setGridSizeDraft((current) => ({ ...current, cols: event.target.value }))}
                />
              </label>
            </div>
            {isAdmin && (
              <div className="button-row grid-size-actions">
                <button type="button" className="secondary-button" onClick={applyGridSize} disabled={!canApplyGridSize}>
                  <Check size={17} aria-hidden="true" />
                  Apply size
                </button>
              </div>
            )}

            {!isAdmin && <p className="notice">Assistants can update stock cells. Size and warehouse name are admin-only.</p>}

            <div className="stat-grid">
              <div>
                <span>{totalCells}</span>
                <p>Cells</p>
              </div>
              <div>
                <span>{totalBoxSlots}</span>
                <p>Box slots</p>
              </div>
              <div>
                <span>{filledCells}</span>
                <p>Filled</p>
              </div>
              <div>
                <span>{totalLockedCells}</span>
                <p>Locked</p>
              </div>
              <div>
                <span>{totalAisleCells}</span>
                <p>Aisles</p>
              </div>
            </div>
          </section>

          <section className="panel-block">
            <div className="panel-heading">
              <Boxes size={18} aria-hidden="true" />
              <h2>Selection</h2>
              <span className="count-pill">{selectedCells.length}</span>
            </div>

            {selectedLockedCount > 0 && !isAdmin && (
              <p className="notice error">{selectedLockedCount} selected cell{selectedLockedCount === 1 ? " is" : "s are"} locked.</p>
            )}

            {selectedUnavailableCount > 0 && (
              <p className={`notice ${!isAdmin ? "error" : ""}`}>
                {selectedUnavailableCount} selected cell{selectedUnavailableCount === 1 ? " is" : "s are"} structural and cannot hold stock.
              </p>
            )}

            <div className="button-row compact-actions">
              <button type="button" className="secondary-button" onClick={selectSelectedRows} disabled={selectedCells.length === 0}>
                <Grid3X3 size={17} aria-hidden="true" />
                Select row
              </button>
              <button type="button" className="secondary-button" onClick={selectSelectedColumns} disabled={selectedCells.length === 0}>
                <Grid3X3 size={17} aria-hidden="true" />
                Select column
              </button>
            </div>

            {isAdmin && (
              <div className="sheet-tools">
                <div className="button-row compact-actions">
                  <button type="button" className="secondary-button" onClick={() => insertGridLine("row", "before")}>
                    <Grid3X3 size={17} aria-hidden="true" />
                    Row above
                  </button>
                  <button type="button" className="secondary-button" onClick={() => insertGridLine("row", "after")}>
                    <Grid3X3 size={17} aria-hidden="true" />
                    Row below
                  </button>
                </div>
                <div className="button-row compact-actions">
                  <button type="button" className="secondary-button" onClick={() => insertGridLine("col", "before")}>
                    <Grid3X3 size={17} aria-hidden="true" />
                    Column left
                  </button>
                  <button type="button" className="secondary-button" onClick={() => insertGridLine("col", "after")}>
                    <Grid3X3 size={17} aria-hidden="true" />
                    Column right
                  </button>
                </div>
              </div>
            )}

            <div className="button-row compact-actions">
              <button type="button" className="secondary-button" onClick={copySelectedCells} disabled={selectedCells.length === 0}>
                <ClipboardCopy size={17} aria-hidden="true" />
                Copy cells
              </button>
              <button type="button" className="secondary-button" onClick={pasteCopiedCells} disabled={!canPasteCopiedCells}>
                <ClipboardPaste size={17} aria-hidden="true" />
                Paste cells
              </button>
            </div>

            {copiedCells && (
              <p className="notice">
                Copied {copiedCells.cells.length} cell{copiedCells.cells.length === 1 ? "" : "s"} ({copiedCells.width} x {copiedCells.height})
              </p>
            )}

            {selectedAisleGroupId && (
              <button type="button" className="secondary-button full-width-button" onClick={() => selectAisleGroup(selectedAisleGroupId)}>
                <MapPinned size={17} aria-hidden="true" />
                Select full {selectedAisleGroupName}
              </button>
            )}

            <label className="field">
              <span>Stock</span>
              <select value={editingStockId ?? "new"} onChange={(event) => loadStock(event.target.value)}>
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
              />
            </label>

            <div className="field-row">
              <label className="field">
                <span>SKU</span>
                <input
                  value={draft.sku}
                  onChange={(event) => setDraft({ ...draft, sku: event.target.value })}
                />
              </label>
              <label className="field">
                <span>Qty</span>
                <input
                  value={draft.quantity}
                  onChange={(event) => setDraft({ ...draft, quantity: event.target.value })}
                />
              </label>
            </div>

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
                  />
                </label>
              </div>
            </div>

            <div className="button-row">
              <button type="button" className="primary-button" onClick={applyStockToSelection}>
                <Check size={17} aria-hidden="true" />
                Apply
              </button>
              <button type="button" className="secondary-button" onClick={clearSelectedCells}>
                <Eraser size={17} aria-hidden="true" />
                Clear cells
              </button>
            </div>

            {isAdmin && (
              <div className="button-row">
                <button type="button" className="secondary-button" onClick={lockSelectedCells}>
                  <Lock size={17} aria-hidden="true" />
                  Lock cells
                </button>
                <button type="button" className="secondary-button" onClick={unlockSelectedCells}>
                  <Unlock size={17} aria-hidden="true" />
                  Unlock cells
                </button>
              </div>
            )}

            {isAdmin && (
              <div className="base-layout-tools">
                <div className="panel-heading compact-heading">
                  <MapPinned size={17} aria-hidden="true" />
                  <h2>Base Layout</h2>
                </div>

                <label className="field">
                  <span>Cell type</span>
                  <select value={baseCellType} onChange={(event) => setBaseCellType(event.target.value as BaseCellType)}>
                    {baseCellOptions.map((option) => (
                      <option key={option.type} value={option.type}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">
                  <span>Section name</span>
                  <input
                    value={baseCellLabel}
                    maxLength={40}
                    placeholder={baseCellOptions.find((option) => option.type === baseCellType)?.label}
                    onChange={(event) => setBaseCellLabel(event.target.value)}
                  />
                </label>

                <button type="button" className="secondary-button full-width-button" onClick={setSelectedBaseCells} disabled={selectedCells.length === 0}>
                  <MapPinned size={17} aria-hidden="true" />
                  Set base cells
                </button>
              </div>
            )}
          </section>
        </aside>

        <section className="map-area" aria-label="Warehouse grid">
          <div className="map-toolbar">
            <div>
              <h2>{layout.warehouseName}</h2>
              <p>{savedAt ? `Synced ${savedAt}` : "Shared database"}</p>
            </div>
            <div className="map-tools">
              <div className="mode-toggle" aria-label="Grid mode">
                <button
                  type="button"
                  className={gridMode === "pan" ? "active" : ""}
                  onClick={() => setGridMode("pan")}
                >
                  <Move size={16} aria-hidden="true" />
                  Pan
                </button>
                <button
                  type="button"
                  className={gridMode === "select" ? "active" : ""}
                  onClick={() => setGridMode("select")}
                >
                  <Grid3X3 size={16} aria-hidden="true" />
                  Select
                </button>
              </div>
              <button type="button" className="secondary-button" onClick={undoLastLayoutChange} disabled={!canUndoLayout}>
                <Undo2 size={17} aria-hidden="true" />
                Undo
              </button>
              <button type="button" className="secondary-button" onClick={clearSelection}>
                <Eraser size={17} aria-hidden="true" />
                Clear selection
              </button>
            </div>
          </div>

          <div className="grid-scroll">
            <div className="warehouse-sheet">
              <div className="sheet-corner" aria-hidden="true" />
              <div className="column-headers" style={{ gridTemplateColumns: `repeat(${layout.cols}, var(--cell-size))` }}>
                {Array.from({ length: layout.cols }, (_, index) => {
                  const col = index + 1;
                  return (
                    <button
                      key={col}
                      type="button"
                      className={`sheet-header ${selectedCols.has(col) ? "active" : ""}`}
                      onClick={(event) => selectColumn(col, event.ctrlKey || event.metaKey ? "add" : "replace")}
                      title={`Select column ${columnName(col)}`}
                    >
                      {columnName(col)}
                    </button>
                  );
                })}
              </div>
              <div className="row-headers" style={{ gridTemplateRows: `repeat(${layout.rows}, var(--cell-size))` }}>
                {Array.from({ length: layout.rows }, (_, index) => {
                  const row = index + 1;
                  return (
                    <button
                      key={row}
                      type="button"
                      className={`sheet-header ${selectedRows.has(row) ? "active" : ""}`}
                      onClick={(event) => selectRow(row, event.ctrlKey || event.metaKey ? "add" : "replace")}
                      title={`Select row ${row}`}
                    >
                      {row}
                    </button>
                  );
                })}
              </div>
              <div
                className={`warehouse-grid ${gridMode === "select" ? "selecting" : "panning"}`}
                style={{ gridTemplateColumns: `repeat(${layout.cols}, var(--cell-size))` }}
              >
                {cells.map((cell) => {
                  const selected = selectedSet.has(cell.key);
                  const dragTarget = dragMoveTarget === cell.key;
                  const searchActive = searchTerm.trim().length > 0;
                  const matchesSearch = cellSearchMatches.has(cell.key);
                  const dimmed = searchActive && !matchesSearch;
                  const textColor = cell.stock ? readableTextColor(cell.stock.color) : baseCellTextColor(cell.baseType);
                  const baseName = cell.baseLabel || baseCellOptions.find((option) => option.type === cell.baseType)?.label || "Storage";
                  const title = `${cellLabel(cell.row, cell.col)} | ${baseName}${
                    cell.aisle ? ` | ${cell.aisleLabel || "Aisle"} ${cell.aisleDirection}` : ""
                  }${cell.locked ? " | Locked" : ""}${
                    cell.stock ? ` | ${cell.stock.name} ${cell.stock.sku}` : ""
                  }`.trim();
                  const cellStyle = {
                    backgroundColor: cell.aisle ? undefined : cell.stock?.color,
                    color: cell.aisle ? undefined : textColor,
                    "--aisle-color": cell.aisleColor,
                  } as CSSProperties;

                  return (
                  <button
                    key={cell.key}
                    type="button"
                    data-cell-key={cell.key}
                    className={`cell base-${cell.baseType} ${!cell.baseAssignable ? "structural" : ""} ${selected ? "selected" : ""} ${
                      dragTarget ? "drag-target" : ""
                    } ${
                      cell.aisle ? `aisle aisle-${cell.aisleRole} aisle-${cell.aisleDirection}` : ""
                    } ${
                      cell.locked ? "locked" : ""
                    } ${
                      cell.stock ? "filled" : ""
                    } ${
                      matchesSearch ? "search-match" : ""
                    } ${dimmed ? "dimmed" : ""}`}
                    style={cellStyle}
                    onPointerDown={(event) => handleCellPointerDown(event, cell.key)}
                    onPointerMove={handleCellPointerMove}
                    onPointerEnter={() => handleCellPointerEnter(cell.key)}
                    title={title}
                    aria-label={title}
                  >
                    {!cell.aisle && <span>{cell.baseLabel || cellLabel(cell.row, cell.col)}</span>}
                    {cell.locked && !cell.aisle && <Lock className="cell-lock" size={10} aria-hidden="true" />}
                    {cell.stock && !cell.aisle && <strong>{cell.stock.sku || cell.stock.name.slice(0, 8)}</strong>}
                    {!cell.stock && !cell.aisle && cell.baseType !== "storage" && (
                      <strong>{baseName.slice(0, 10)}</strong>
                    )}
                    {cell.aisle && cell.aisleLabel && (cell.aisleRole === "start" || cell.aisleRole === "single") && (
                      <span className="aisle-label">{cell.aisleLabel}</span>
                    )}
                  </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <aside className="right-panel">
          <section className="panel-block quick-panel">
            <div className="panel-heading">
              <ScanLine size={18} aria-hidden="true" />
              <h2>Quick Stock</h2>
              {movingStock && <span className="count-pill">Move</span>}
            </div>

            <form className="scan-row" onSubmit={handleScanSubmit}>
              <label className="field">
                <span>Scan or search</span>
                <input
                  value={scanTerm}
                  onChange={(event) => setScanTerm(event.target.value)}
                  placeholder="SKU, barcode, stock, or cell"
                  enterKeyHint="search"
                  inputMode="search"
                  autoCapitalize="characters"
                />
              </label>
              <button type="submit" className="primary-button">
                <Search size={17} aria-hidden="true" />
                Find
              </button>
              <button type="button" className="secondary-button" onClick={() => scanImageInputRef.current?.click()}>
                <ScanLine size={17} aria-hidden="true" />
                Camera
              </button>
              <input
                ref={scanImageInputRef}
                className="hidden-input"
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleScanImage}
              />
            </form>

            {quickMessage && <p className="notice">{quickMessage}</p>}

            {movingStock && (
              <div className="move-panel">
                <div>
                  <strong>{movingStock.name}</strong>
                  <span>{selectedUnlockedCells.length} destination cell{selectedUnlockedCells.length === 1 ? "" : "s"}</span>
                </div>
                <div className="button-row compact-actions">
                  <button type="button" className="primary-button" onClick={moveStockToSelection}>
                    <ArrowRightLeft size={17} aria-hidden="true" />
                    Move here
                  </button>
                  <button type="button" className="secondary-button" onClick={() => setMovingStockId(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {activeStock && (
              <div className="quick-update">
                <div>
                  <strong>{activeStock.name}</strong>
                  <span>{stockLocations.get(activeStock.id)?.join(", ") || "Unmapped"}</span>
                </div>
                <div className="field-row quick-update-row">
                  <label className="field">
                    <span>Qty</span>
                    <input value={draft.quantity} onChange={(event) => setDraft({ ...draft, quantity: event.target.value })} />
                  </label>
                  <button type="button" className="secondary-button" onClick={saveStockDetails}>
                    <Check size={17} aria-hidden="true" />
                    Update
                  </button>
                </div>
              </div>
            )}

            <div className="quick-results">
              {quickResults.map((stock) => {
                const count = stockCounts.get(stock.id) ?? 0;

                return (
                  <article className="quick-result" key={stock.id}>
                    <span className="legend-swatch" style={{ backgroundColor: stock.color }} />
                    <button type="button" className="quick-result-main" onClick={() => chooseStock(stock.id)}>
                      <strong>{stock.name}</strong>
                      <small>
                        {stock.sku || "No SKU"} | {count} cells
                      </small>
                    </button>
                    <div className="quick-result-actions">
                      <button type="button" className="icon-button" onClick={() => chooseStock(stock.id)} title="Select stock" aria-label={`Select ${stock.name}`}>
                        <LocateFixed size={16} aria-hidden="true" />
                      </button>
                      <button type="button" className="icon-button" onClick={() => startMoveStock(stock.id)} title="Move stock" aria-label={`Move ${stock.name}`}>
                        <ArrowRightLeft size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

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
                    <article key={stock.id} className={`legend-item ${!isAdmin ? "read-only" : ""} ${highlighted ? "highlighted" : ""}`}>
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
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          className="icon-button danger"
                          onClick={() => deleteStock(stock.id)}
                          title="Delete stock"
                          aria-label={`Delete ${stock.name}`}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      )}
                    </article>
                  );
                })
              )}
            </div>
          </section>

          {isAdmin && (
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
          )}
        </aside>
      </section>
      )}
    </main>
  );
}

export default App;
