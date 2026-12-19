// 本地模拟 D1，实测服务端逻辑，不连网、不部署。
import { handleRequest } from "../src/worker.js";

class MockDB {
  constructor() { this.users = []; this.sessions = []; this.sync = new Map(); this.nextId = 1; }
  prepare(sql) {
    const db = this; let args = [];
    const stmt = {
      bind(...a) { args = a; return stmt; },
      async first() {
        if (sql.includes("FROM sessions s JOIN users")) {
          const s = db.sessions.find((x) => x.token_hash === args[0]);
          if (!s) return null;
          const u = db.users.find((x) => x.id === s.user_id);
          return u ? { user_id: s.user_id, expires_at: s.expires_at, username: u.username } : null;
        }
        if (sql.startsWith("SELECT id FROM users") || sql.startsWith("SELECT id, username")) {
          return db.users.find((x) => x.username === args[0]) || null;
        }
        if (sql.includes("FROM sync_data")) return db.sync.get(args[0]) || null;
        throw new Error("mock first 未覆盖: " + sql);
      },
      async run() {
        if (sql.startsWith("INSERT INTO users")) {
          const u = { id: db.nextId++, username: args[0], password_hash: args[1], salt: args[2], created_at: args[3] };
          db.users.push(u); return { meta: { last_row_id: u.id } };
        }
        if (sql.startsWith("INSERT INTO sessions")) {
          db.sessions.push({ token_hash: args[0], user_id: args[1], expires_at: args[2] }); return { meta: {} };
        }
        if (sql.startsWith("INSERT INTO sync_data")) {
          db.sync.set(args[0], { version: args[1], data: args[2], updated_at: args[3] }); return { meta: {} };
        }
        if (sql.startsWith("DELETE FROM sessions WHERE token_hash")) {
          db.sessions = db.sessions.filter((x) => x.token_hash !== args[0]); return { meta: {} };
        }
        if (sql.startsWith("DELETE FROM sync_data")) { db.sync.delete(args[0]); return { meta: {} }; }
        if (sql.startsWith("DELETE FROM sessions WHERE user_id")) {
          db.sessions = db.sessions.filter((x) => x.user_id !== args[0]); return { meta: {} };
        }
        if (sql.startsWith("DELETE FROM users")) {
          db.users = db.users.filter((x) => x.id !== args[0]); return { meta: {} };
        }
        throw new Error("mock run 未覆盖: " + sql);
      },
    };
    return stmt;
  }
}
const env = { DB: new MockDB(), ADMIN_TOKEN: "test-admin-token" };
async function call(method, path, body, token, extraHeaders = {}) {
  const headers = { "content-type": "application/json", ...extraHeaders };
  if (token) headers.authorization = "Bearer " + token;
  const res = await handleRequest(new Request("http://local" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  return { status: res.status, body: await res.json() };
}
function assert(cond, msg) { if (!cond) throw new Error("断言失败: " + msg); console.log("通过:", msg); }

let r = await call("GET", "/");
assert(r.status === 200 && r.body.ok, "健康检查");
r = await call("POST", "/api/register", { username: "clinic1", password: "password123" });
assert(r.status === 200 && r.body.token, "注册成功并拿到令牌");
const token = r.body.token;
assert(!JSON.stringify(env.DB.users).includes("password123"), "密码不明文存");
r = await call("POST", "/api/register", { username: "clinic1", password: "password123" });
assert(r.status === 409, "重复注册被拒");
r = await call("POST", "/api/login", { username: "clinic1", password: "wrong-password" });
assert(r.status === 401, "错密码登录被拒");
r = await call("POST", "/api/login", { username: "clinic1", password: "password123" });
assert(r.status === 200 && r.body.token, "正确密码登录");
r = await call("GET", "/api/sync", undefined, "bad-token");
assert(r.status === 401, "坏令牌被拒");
r = await call("GET", "/api/sync", undefined, token);
assert(r.status === 200 && r.body.version === 0 && r.body.data === null, "首次拉取为空版本0");
const data = { cases: [{ id: 1, pet_name: "测试猫", attachments: [] }] };
r = await call("PUT", "/api/sync", { baseVersion: 0, data }, token);
assert(r.status === 200 && r.body.version === 1, "首次推送版本变1");
r = await call("GET", "/api/sync", undefined, token);
assert(r.body.version === 1 && r.body.data.cases[0].pet_name === "测试猫", "拉取到推送的数据");
r = await call("PUT", "/api/sync", { baseVersion: 0, data: { cases: [] } }, token);
assert(r.status === 409 && r.body.serverVersion === 1, "旧版本推送冲突返回409不覆盖");
r = await call("GET", "/api/sync", undefined, token);
assert(r.body.data.cases.length === 1, "冲突后云端数据未被覆盖");
r = await call("PUT", "/api/sync", { baseVersion: 1, data: { cases: [{ id: 2, pet_name: "测试狗" }] } }, token);
assert(r.status === 200 && r.body.version === 2, "正确版本推送成功");
// 账号隔离
r = await call("POST", "/api/register", { username: "clinic2", password: "password456" });
const token2 = r.body.token;
r = await call("GET", "/api/sync", undefined, token2);
assert(r.body.version === 0 && r.body.data === null, "第二个账号看不到第一个账号数据");
// 管理员
r = await call("POST", "/api/admin/delete-user", { username: "clinic2" }, null, { "x-admin-token": "wrong" });
assert(r.status === 403, "管理员口令错误被拒");
r = await call("POST", "/api/admin/delete-user", { username: "clinic2" }, null, { "x-admin-token": "test-admin-token" });
assert(r.status === 200, "管理员删除账号");
r = await call("GET", "/api/sync", undefined, token2);
assert(r.status === 401, "被删账号令牌失效");
console.log("全部测试通过");
