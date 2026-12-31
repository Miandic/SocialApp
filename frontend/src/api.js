// ─── API Client for Diffract backend ───

const BASE = "/api";
let refreshing = null;
let session = new AbortController();
// A refreshed bearer token belongs to the same login. An explicit sign-in in
// another tab must never give an old draft a different publisher.
const loginKey = "diffract:login";
let loginId;

function staleLogin() {
  return loginId !== undefined && loginId !== localStorage.getItem(loginKey);
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if ((!event.key || event.key === loginKey) && staleLogin()) session.abort();
  });
}

function assertLogin() {
  if (staleLogin()) {
    session.abort();
    throw new Error("Account changed. Reload this tab.");
  }
}

function resetSession() {
  session.abort();
  session = new AbortController();
}

function getToken() {
  return localStorage.getItem("access_token");
}

function writeTokens(access, refresh) {
  localStorage.setItem("access_token", access);
  localStorage.setItem("refresh_token", refresh);
}

function clearTokens() {
  resetSession();
  const current = loginId;
  loginId = undefined;
  if (current !== undefined && current !== localStorage.getItem(loginKey)) return;
  localStorage.removeItem(loginKey);
  localStorage.removeItem("access_token");
  localStorage.removeItem("refresh_token");
}

async function request(method, path, body = null, signal, expectedBytes) {
  const started = session;
  const raw = body instanceof FormData || body instanceof Blob;
  const payload = raw || body === null ? body : JSON.stringify(body);

  function send(token) {
    assertLogin();
    const headers = raw ? {} : { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return fetch(BASE + path, { method, headers, body: payload, signal });
  }

  function checkSession() {
    if (started !== session) throw new DOMException("Session changed", "AbortError");
    assertLogin();
  }

  const token = getToken();
  let response = await send(token);
  checkSession();
  if (response.status === 401 && token) {
    // A concurrent request may have already rotated this access token.
    const renewed = token !== getToken() || (await tryRefresh());
    checkSession();
    if (!renewed) {
      clearTokens();
      window.dispatchEvent(new Event("auth:logout"));
      throw new Error("Session expired");
    }
    response = await send(getToken());
  }

  if (response.ok && expectedBytes !== undefined) {
    const length = response.headers.get("content-length");
    if (length === null || Number(length) !== expectedBytes) {
      await response.body?.cancel();
      throw new Error("Invalid media resource");
    }
    const blob = await response.blob();
    checkSession();
    return blob;
  }
  // Device approval, revocation and history sync can return empty 201/204 responses.
  const text = await response.text();
  checkSession();
  const data =
    text && response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : null;
  if (!response.ok) {
    const error = new Error(data?.message || response.statusText || "Request failed");
    error.status = response.status;
    error.apiCode = data?.error;
    throw error;
  }
  return data;
}

function tryRefresh() {
  const refreshToken = localStorage.getItem("refresh_token");
  if (!refreshToken) return Promise.resolve(false);
  if (refreshing?.token === refreshToken) return refreshing.promise;

  const promise = refreshTokens(refreshToken).finally(() => {
    if (refreshing?.promise === promise) refreshing = null;
  });
  refreshing = { token: refreshToken, promise };
  return promise;
}

async function refreshTokens(refreshToken) {
  try {
    const res = await fetch(`${BASE}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (localStorage.getItem("refresh_token") !== refreshToken) return false;
    writeTokens(data.access_token, data.refresh_token);
    return true;
  } catch {
    return false;
  }
}

// ─── Auth ───
export const auth = {
  register: (data) => request("POST", "/auth/register", data),
  login: (data) => request("POST", "/auth/login", data),
  logout: async () => {
    await refreshing?.promise;
    return request("POST", "/auth/logout/session", {
      refresh_token: localStorage.getItem("refresh_token") || "",
    });
  },
  me: () => {
    loginId = localStorage.getItem(loginKey);
    return request("GET", "/auth/me");
  },
  /** Verify the current user's password server-side.
   *  Resolves on success; throws on wrong password or network error. */
  verifyPassword: (password) => request("POST", "/auth/verify-password", { password }),
  setTokens(access, refresh) {
    resetSession();
    loginId = crypto.randomUUID();
    localStorage.setItem(loginKey, loginId);
    writeTokens(access, refresh);
  },
  clearTokens,
  sessionSignal: () => {
    assertLogin();
    return session.signal;
  },
  getToken,
  isLoggedIn: () => !!getToken(),
};

export function search(q, offset, signal) {
  const params = new URLSearchParams({ q, offset });
  return request("GET", "/search?" + params, null, signal);
}

// ─── Users ───
export const users = {
  profile: (username) => request("GET", `/users/${username}`),
  updateProfile: (data) => request("PATCH", "/users/profile", data),
  follow: (username) => request("POST", `/users/${username}/follow`),
  unfollow: (username) => request("DELETE", `/users/${username}/follow`),
  followers: (username, params = "") => request("GET", `/users/${username}/followers?${params}`),
  following: (username, params = "") => request("GET", `/users/${username}/following?${params}`),
};

export const trust = {
  get: () => request("GET", "/trust"),
  update: (settings) => request("PATCH", "/trust", settings),
  setAuthor: (id, trusted) => request(trusted ? "PUT" : "DELETE", `/trust/authors/${encodeURIComponent(id)}`),
};

// ─── Posts ───
export function pluginState(kind, id, operation, signal) {
  return request("POST", `/plugin-state/${kind}/${id}`, operation, signal);
}

export const posts = {
  create: (data) => request("POST", "/posts", data),
  get: (id) => request("GET", `/posts/${id}`),
  delete: (id) => request("DELETE", `/posts/${id}`),
  like: (id) => request("POST", `/posts/${id}/like`),
  unlike: (id) => request("DELETE", `/posts/${id}/like`),
  feed: (params = "") => request("GET", `/posts/feed?${params}`),
  byAuthor: (username, before) => {
    const params = new URLSearchParams({ limit: posts.pageSize });
    if (before) params.set("before", before);
    return request("GET", `/users/${encodeURIComponent(username)}/posts?${params}`);
  },
  pageSize: 20,
};

export const plugins = {
  list: () => request("GET", "/plugins"),
  byAuthor: (username) => request("GET", `/users/${encodeURIComponent(username)}/plugins`),
  overview: (id) => request("GET", `/plugins/${id}/overview`),
  setLiked: (id, liked) => request(liked ? "POST" : "DELETE", `/plugins/${id}/like`),
  defaultSource: () => request("GET", "/plugins/default"),
  setDefault: (version_id) => version_id
    ? request("PUT", "/plugins/default", { version_id })
    : request("DELETE", "/plugins/default"),
  get: (id) => request("GET", `/plugins/${id}`),
  source: (id, version) => request("GET", `/plugins/${id}/versions/${version}`),
  save: (id, data) => id ? request("PUT", `/plugins/${id}`, data) : request("POST", "/plugins", data),
  delete: (id) => request("DELETE", `/plugins/${id}`),
  stable: (id, version, stable) => request("PUT", `/plugins/${id}/versions/${version}/stable`, { stable }),
  select: (id, version_id) => request("PUT", `/plugins/${id}/library`, { version_id }),
  favorite: (id, favorite) => request("PATCH", `/plugins/${id}/library`, { favorite }),
  used: (id, used) => request("PATCH", `/plugins/${id}/library`, { used }),
  remove: (id) => request("DELETE", `/plugins/${id}/library`),
};

// ─── Devices ───
export const devices = {
  register: (data) => request("POST", "/devices", data),
  list: () => request("GET", "/devices"),
  approve: (deviceId) => request("POST", `/devices/${deviceId}/approve`),
  revoke: (deviceId) => request("DELETE", `/devices/${deviceId}`),
  uploadPreKeys: (deviceId, data) => request("POST", `/devices/${deviceId}/pre-keys`, data),
  getUserBundles: (userId) => request("GET", `/devices/user-bundles/${userId}`),
  sendHistoryPackage: (data) => request("POST", "/devices/history-sync", data),
  getHistoryPackage: (deviceId) => request("GET", `/devices/${deviceId}/history-sync`),
  deleteHistoryPackage: (deviceId) => request("DELETE", `/devices/${deviceId}/history-sync`),
};

// ─── Messenger ───
export const messenger = {
  getPlainWebChat: () => request("GET", "/messenger/mode"),
  createChat: (data) => request("POST", "/messenger/chats", data),
  listChats: (deviceId) => {
    const qs = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : "";
    return request("GET", `/messenger/chats${qs}`);
  },
  getMessages: (chatId, deviceId, params = "") => {
    const qs = new URLSearchParams(params);
    if (deviceId) qs.set("device_id", deviceId);
    return request("GET", `/messenger/chats/${chatId}/messages?${qs}`);
  },

  connectWs: (deviceId) => {
    const token = getToken();
    assertLogin();
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const query = new URLSearchParams({ token });
    if (deviceId) query.set("device_id", deviceId);
    const ws = new WebSocket(`${protocol}//${location.host}/api/messenger/ws?${query}`);
    return ws;
  },
};

// ─── Media ───
const scope = chatId => chatId ? "?chat_id=" + encodeURIComponent(chatId) : "";

export const media = {
  store: (bytes, chatId, signal) => request("POST", "/media/resources" + scope(chatId), bytes, signal),
  read: (id, chatId, signal, preview, expectedBytes) =>
    request("GET", "/media/resources/" + encodeURIComponent(id) + (preview ? "?preview=true" : scope(chatId)), null, signal, expectedBytes),
  reuse: (id, chatId, signal) =>
    request("POST", "/media/resources/" + encodeURIComponent(id) + "/reuse" + scope(chatId), null, signal),
  upload(files, { download = false } = {}) {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    return request("POST", "/media/upload" + (download ? "?download=true" : ""), form);
  },
};

// ─── Notifications ───
export const notifications = {
  list: (params = "") => request("GET", `/notifications?${params}`),
  markRead: (id) => request("PATCH", `/notifications/${id}/read`),
  markAllRead: () => request("PATCH", "/notifications/read-all"),
  unreadCount: () => request("GET", "/notifications/unread-count"),
};
