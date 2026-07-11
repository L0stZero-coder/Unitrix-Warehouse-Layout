export type UserRole = "admin" | "assistant";

export type AuthUser = {
  id: string;
  name: string;
  username: string;
  role: UserRole;
};

export type WarehouseUser = AuthUser & {
  created_at: string;
};

export type StockItem = {
  id: string;
  name: string;
  sku: string;
  quantity: string;
  zone: string;
  notes: string;
  color: string;
  updatedAt: string;
};

export type AisleCellRole = "start" | "middle" | "end" | "single";
export type AisleDirection = "vertical" | "horizontal";

export type AisleCell = {
  role: AisleCellRole;
  direction: AisleDirection;
  color: string;
  label: string;
  groupId: string;
};

export type WarehouseLayout = {
  version: 1;
  warehouseName: string;
  rows: number;
  cols: number;
  cells: Record<string, string>;
  lockedCells: Record<string, true>;
  aisleCells: Record<string, AisleCell>;
  stocks: StockItem[];
};

export type StockDraft = Omit<StockItem, "id" | "updatedAt">;

export type AuditEntry = {
  id: string;
  action: string;
  entity: string;
  summary: string;
  createdAt: string;
  userName: string | null;
  username: string | null;
};

export type SaveAudit = {
  action: string;
  summary: string;
};
