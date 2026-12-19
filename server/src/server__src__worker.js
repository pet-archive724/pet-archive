// 宠物病例联网同步服务端：Cloudflare Workers + D1
// 每个账号一份同步数据（JSON），版本号防覆盖冲突。密码只存哈希，令牌只存哈希。
const MAX_DATA_BYTES = 4 * 1024 * 1024; // 单账号同步数据上限 4MB，附件随数据同步
const TOKEN_DAYS = 30;
const PBKDF2_ITERATIONS = 50000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,PUT,POST,OPTIONS",
      "access-control-allow-headers": "content-type,authorization,x-admin-token",
    },
  });
}
function err(message, status = 400, extra = {}) {
  return json({ ok: false, error: message, ...extra }, status);
}
const enc = new TextEncoder();
function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS },
    key, 256);
  return toHex(bits);
}
function randomHex(bytes) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function readJson(request) {
  const text = await request.text();
  if (enc.encode(text).length > MAX_DATA_BYTES + 65536) return null;
  try { return JSON.parse(text || "{}"); } catch { return null; }
}
function validUsername(u) { return typeof u === "string" && /^[A-Za-z0-9_-]{3,32}$/.test(u); }
function validPassword(p) { return typeof p === "string" && p.length >= 8 && p.length <= 128; }

async function createSession(env, userId) {
  const token = randomHex(32);
  const expiresAt = new Date(Date.now() + TOKEN_DAYS * 86400000).toISOString();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256Hex(token), userId, expiresAt).run();
  return { token, expiresAt };
}
async function authUser(request, env) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT s.user_id AS user_id, s.expires_at AS expires_at, u.username AS username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
    .bind(await sha256Hex(token)).first();
  if (!row || new Date(row.expires_at).getTime() < Date.now()) return null;
  return row;
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "OPTIONS") return json({ ok: true });
  if (!env.DB) return err("服务端未绑定数据库", 500);

  if (path === "/" && request.method === "GET") {
    return json({ ok: true, service: "宠物病例同步服务", version: "1.1.0" });
  }

  if (path === "/api/register" && request.method === "POST") {
    const body = await readJson(request);
    if (!body) return err("请求内容不正确", 400);
    if (!validUsername(body.username)) return err("账号需为3到32位字母、数字、下划线或横线", 400);
    if (!validPassword(body.password)) return err("密码至少8位", 400);
    const exists = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(body.username).first();
    if (exists) return err("账号已存在，请直接登录", 409);
    const salt = randomHex(16);
    const hash = await hashPassword(body.password, salt);
    const result = await env.DB.prepare(
      "INSERT INTO users (username, password_hash, salt, created_at) VALUES (?, ?, ?, ?)")
      .bind(body.username, hash, salt, new Date().toISOString()).run();
    const userId = result.meta.last_row_id;
    const session = await createSession(env, userId);
    return json({ ok: true, username: body.username, ...session });
  }

  if (path === "/api/login" && request.method === "POST") {
    const body = await readJson(request);
    if (!body || !validUsername(body.username) || typeof body.password !== "string") {
      return err("账号或密码不正确", 401);
    }
    const user = await env.DB.prepare("SELECT id, username, password_hash, salt FROM users WHERE username = ?")
      .bind(body.username).first();
    if (!user) return err("账号或密码不正确", 401);
    const hash = await hashPassword(body.password, user.salt);
    if (!safeEqual(hash, user.password_hash)) return err("账号或密码不正确", 401);
    const session = await createSession(env, user.id);
    return json({ ok: true, username: user.username, ...session });
  }

  if (path === "/api/logout" && request.method === "POST") {
    const header = request.headers.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (token) {
      await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
        .bind(await sha256Hex(token)).run();
    }
    return json({ ok: true });
  }

  if (path === "/api/sync" && request.method === "GET") {
    const user = await authUser(request, env);
    if (!user) return err("登录已过期，请重新登录", 401);
    const row = await env.DB.prepare("SELECT version, data, updated_at FROM sync_data WHERE user_id = ?")
      .bind(user.user_id).first();
    if (!row) return json({ ok: true, version: 0, data: null, updatedAt: null });
    return json({ ok: true, version: row.version, data: JSON.parse(row.data), updatedAt: row.updated_at });
  }

  if (path === "/api/sync" && request.method === "PUT") {
    const user = await authUser(request, env);
    if (!user) return err("登录已过期，请重新登录", 401);
    const body = await readJson(request);
    if (!body || !Number.isInteger(body.baseVersion) || body.baseVersion < 0 || !body.data || !Array.isArray(body.data.cases)) {
      return err("同步数据格式不正确", 400);
    }
    const dataText = JSON.stringify(body.data);
    if (enc.encode(dataText).length > MAX_DATA_BYTES) {
      return err("同步数据超过4MB，多半是附件太大，请删减附件后再同步", 413);
    }
    const row = await env.DB.prepare("SELECT version, updated_at FROM sync_data WHERE user_id = ?")
      .bind(user.user_id).first();
    const serverVersion = row ? row.version : 0;
    if (body.baseVersion !== serverVersion) {
      return err("云端数据已被其他设备更新，为防覆盖已停止同步，请选择保留哪一份", 409,
        { serverVersion, serverUpdatedAt: row ? row.updated_at : null });
    }
    const newVersion = serverVersion + 1;
    const updatedAt = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO sync_data (user_id, version, data, updated_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, data = excluded.data, updated_at = excluded.updated_at")
      .bind(user.user_id, newVersion, dataText, updatedAt).run();
    return json({ ok: true, version: newVersion, updatedAt });
  }

  if (path === "/api/admin/delete-user" && request.method === "POST") {
    if (!env.ADMIN_TOKEN) return err("管理员口令未配置", 503);
    if (!safeEqual(request.headers.get("x-admin-token") || "", env.ADMIN_TOKEN)) {
      return err("管理员口令不正确", 403);
    }
    const body = await readJson(request);
    if (!body || !validUsername(body.username)) return err("账号不正确", 400);
    const user = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(body.username).first();
    if (!user) return err("账号不存在", 404);
    await env.DB.prepare("DELETE FROM sync_data WHERE user_id = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
    return json({ ok: true, deleted: body.username });
  }

  return err("接口不存在", 404);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env).catch(() => err("服务端出错，请稍后再试", 500));
  },
};
