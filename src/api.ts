import { AuditEntry, AuthUser, SaveAudit, WarehouseLayout, WarehouseUser } from "./types";

type RequestOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
};

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await fetch(path, {
    ...options,
    credentials: "include",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    let message = "Request failed.";

    try {
      const body = (await response.json()) as { error?: string };
      message = body.error || message;
    } catch {
      message = response.statusText || message;
    }

    throw new Error(message);
  }

  return (await response.json()) as T;
}

export function login(username: string, password: string) {
  return request<{ user: AuthUser }>("/api/auth/login", {
    method: "POST",
    body: { username, password },
  });
}

export function logout() {
  return request<{ ok: true }>("/api/auth/logout", { method: "POST" });
}

export function getCurrentUser() {
  return request<{ user: AuthUser }>("/api/me");
}

export function getLayout() {
  return request<{ layout: WarehouseLayout }>("/api/layout");
}

export function saveLayout(layout: WarehouseLayout, audit: SaveAudit) {
  return request<{ layout: WarehouseLayout; history: AuditEntry[] }>("/api/layout", {
    method: "PUT",
    body: { layout, ...audit },
  });
}

export function getHistory() {
  return request<{ history: AuditEntry[] }>("/api/history");
}

export function getUsers() {
  return request<{ users: WarehouseUser[] }>("/api/users");
}

export function createUser(user: {
  name: string;
  username: string;
  password: string;
  role: "admin" | "assistant";
}) {
  return request<{ user: WarehouseUser; users: WarehouseUser[] }>("/api/users", {
    method: "POST",
    body: user,
  });
}

export function updateUser(
  id: string,
  user: {
    username: string;
    password: string;
    role: "admin" | "assistant";
  },
) {
  return request<{ user: WarehouseUser; users: WarehouseUser[] }>(`/api/users/${id}`, {
    method: "PATCH",
    body: user,
  });
}
