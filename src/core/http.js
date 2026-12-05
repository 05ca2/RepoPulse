// 极简 HTTP 路由层：基于 node:http，支持参数路由、JSON body、原始 body 与静态托管，零外部依赖
import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

export function createRouter() {
  const routes = [];

  function add(method, pattern, handler) {
    const keys = [];
    const regex = new RegExp(
      "^" + pattern.replace(/:[A-Za-z0-9_]+/g, (m) => {
        keys.push(m.slice(1));
        return "([^/]+)";
      }) + "$"
    );
    routes.push({ method, regex, keys, handler });
  }

  function json(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload)
    });
    res.end(payload);
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    const pathname = decodeURIComponent(url.pathname);

    const query = {};
    for (const [k, v] of url.searchParams) query[k] = v;

    // 读取原始 body 供 Webhook 验签使用（HMAC 必须基于原始字节）
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    let body = undefined;
    if (rawBody.length) {
      const text = rawBody.toString("utf8");
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }

    // 解析 Cookie 为对象，供会话鉴权使用
    const cookies = {};
    const cookieHeader = req.headers.cookie || "";
    for (const pair of cookieHeader.split(";")) {
      const idx = pair.indexOf("=");
      if (idx > 0) cookies[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
    }

    const ctx = { req, res, url, pathname, query, cookies, params: {}, rawBody, body, json };

    for (const route of routes) {
      if (route.method !== req.method) continue;
      const match = pathname.match(route.regex);
      if (!match) continue;
      route.keys.forEach((key, i) => {
        ctx.params[key] = match[i + 1];
      });
      try {
        await route.handler(ctx);
      } catch (err) {
        json(res, 500, { error: err.message });
      }
      return;
    }

    json(res, 404, { error: "not found" });
  }

  function serveStatic(dir) {
    const root = path.resolve(dir);
    routes.push({
      method: "GET",
      regex: /^.*$/,
      keys: [],
      handler: (ctx) => {
        let rel = ctx.pathname === "/" ? "index.html" : ctx.pathname.replace(/^\/+/, "");
        const filePath = path.resolve(root, rel);
        // 防目录穿越：解析后的路径必须仍在 root 内
        if (!filePath.startsWith(root + path.sep) && filePath !== root) {
          ctx.json(ctx.res, 404, { error: "forbidden" });
          return;
        }
        fs.readFile(filePath, (err, data) => {
          if (err) {
            ctx.res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            ctx.res.end("not found");
            return;
          }
          ctx.res.writeHead(200, {
            "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
            "Content-Length": data.length
          });
          ctx.res.end(data);
        });
      }
    });
  }

  function listen(port, host, cb) {
    const server = createServer(handle);
    server.listen(port, host, cb);
    return server;
  }

  return {
    get: (p, h) => add("GET", p, h),
    post: (p, h) => add("POST", p, h),
    put: (p, h) => add("PUT", p, h),
    delete: (p, h) => add("DELETE", p, h),
    serveStatic,
    listen,
    json
  };
}

function res404(res) {
  return res;
}
