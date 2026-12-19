# 宠物病例同步服务端（免费无卡方案）

给宠物病例安卓应用做联网同步。服务端跑在 Cloudflare Workers，数据存 D1。
免费版每天十万次请求、D1 总存储 5GB，无需信用卡。账号数据隔离，
密码只存哈希，登录令牌三十天过期，同步带版本号防覆盖冲突。

## 部署步骤（需要你自己的账号）

1. 注册 Cloudflare 账号（免费，不绑卡）。
2. 电脑装 Node.js 后，在本目录执行 `npm install`。
3. 登录：`npx wrangler login`，浏览器里授权。
4. 建数据库：`npx wrangler d1 create pet-case-db`，记下返回的编号。
5. 把 `wrangler.toml.example` 复制为 `wrangler.toml`，填入编号。
6. 建表：`npx wrangler d1 execute pet-case-db --remote --file=schema.sql`
7. 设置管理员口令（自己想一个长的，不要写进文件）：
   `npx wrangler secret put ADMIN_TOKEN`
8. 部署：`npx wrangler deploy`
9. 部署完会给出一个网址，形如 `https://pet-case-sync.你的子域.workers.dev`，
   把它填进安卓应用的联网设置，注册账号即可同步。

也可以把部署令牌交给助手代部署，令牌只用于部署，不要发到公开地方。

## 接口

- `POST /api/register` 注册，返回令牌
- `POST /api/login` 登录，返回令牌
- `POST /api/logout` 退出
- `GET /api/sync` 拉取本账号数据和版本号
- `PUT /api/sync` 推送，带 `baseVersion`；版本对不上返回 409 冲突，不覆盖
- `POST /api/admin/delete-user` 管理员删账号，需请求头 `x-admin-token`

## 限制说明

- 单账号同步数据上限 4MB。附件照片随数据一起同步，照片已在应用里缩小，
  附件太多会超限，删减后再同步。大附件以后应改存对象存储。
- 这是单账号整包同步，适合一个人多台设备或小诊所共用一个账号。
  多人同时改同一份数据会触发冲突提示，需要手动选择保留哪一份。
- 免费额度够小诊所用；超量后 Cloudflare 会限流，不会自动扣费（没绑卡）。

## 本地测试

`node test/smoke.mjs` 用模拟数据库跑注册、登录、同步、冲突、隔离测试。
