// 工作区：把多条自动化规则归类到一个工作区（可绑定仓库），支持 CRUD 与规则增删
// 存 data/workspaces.json（gitignore），规则本身仍存于各自来源（内置 yaml / 自定义 json），
// 工作区只保存 ruleId 引用；规则被删除时由 server.js 同步清理引用。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function createWorkspaces(root) {
  const filePath = path.join(root, "data", "workspaces.json");

  function readList() {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function writeListSafe(list) {
    const text = JSON.stringify(list, null, 2);
    try {
      const tmp = filePath + ".tmp";
      fs.writeFileSync(tmp, text, "utf8");
      try {
        fs.renameSync(tmp, filePath);
      } catch {
        // rename 覆盖可能被系统拒绝（EPERM），回退直接覆盖
        fs.writeFileSync(filePath, text, "utf8");
        try {
          fs.unlinkSync(tmp);
        } catch {
          // 忽略
        }
      }
    } catch (err) {
      console.error("[workspaces] 持久化失败:", err.message);
    }
  }

  function publicView(ws) {
    return {
      id: ws.id,
      name: ws.name,
      description: ws.description || "",
      repoUrl: ws.repoUrl || "",
      ruleIds: ws.ruleIds || [],
      createdAt: ws.createdAt
    };
  }

  function list() {
    return readList().map(publicView);
  }

  function find(id) {
    const ws = readList().find((w) => w.id === id);
    return ws ? publicView(ws) : null;
  }

  function create({ name, description, repoUrl }) {
    const cleanName = String(name || "").trim();
    if (!cleanName) return { ok: false, error: "工作区名称不能为空" };
    if (cleanName.length > 40) return { ok: false, error: "名称过长（最多 40 字）" };
    const list = readList();
    if (list.some((w) => w.name === cleanName)) {
      return { ok: false, error: "已存在同名工作区" };
    }
    const ws = {
      id: "ws_" + crypto.randomBytes(4).toString("hex"),
      name: cleanName,
      description: String(description || "").trim().slice(0, 120),
      repoUrl: String(repoUrl || "").trim().slice(0, 300),
      ruleIds: [],
      createdAt: new Date().toISOString()
    };
    if (ws.repoUrl && !/^https?:\/\//.test(ws.repoUrl)) {
      return { ok: false, error: "仓库地址需以 http(s):// 开头" };
    }
    list.push(ws);
    writeListSafe(list);
    return { ok: true, workspace: publicView(ws) };
  }

  function update(id, { name, description, repoUrl }) {
    const list = readList();
    const ws = list.find((w) => w.id === id);
    if (!ws) return { ok: false, error: "工作区不存在" };
    if (name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) return { ok: false, error: "名称不能为空" };
      if (list.some((w) => w.name === cleanName && w.id !== id)) {
        return { ok: false, error: "已存在同名工作区" };
      }
      ws.name = cleanName.slice(0, 40);
    }
    if (description !== undefined) ws.description = String(description).trim().slice(0, 120);
    if (repoUrl !== undefined) {
      const url = String(repoUrl).trim().slice(0, 300);
      if (url && !/^https?:\/\//.test(url)) return { ok: false, error: "仓库地址需以 http(s):// 开头" };
      ws.repoUrl = url;
    }
    writeListSafe(list);
    return { ok: true, workspace: publicView(ws) };
  }

  function remove(id) {
    const list = readList();
    const idx = list.findIndex((w) => w.id === id);
    if (idx === -1) return { ok: false, error: "工作区不存在" };
    const [removed] = list.splice(idx, 1);
    writeListSafe(list);
    return { ok: true, removed: removed.id };
  }

  // 规则加入 / 移出工作区；ruleId 是否真实存在由调用方校验
  function addRule(id, ruleId) {
    const list = readList();
    const ws = list.find((w) => w.id === id);
    if (!ws) return { ok: false, error: "工作区不存在" };
    if (!ws.ruleIds) ws.ruleIds = [];
    if (!ws.ruleIds.includes(ruleId)) ws.ruleIds.push(ruleId);
    writeListSafe(list);
    return { ok: true, workspace: publicView(ws) };
  }

  function removeRule(id, ruleId) {
    const list = readList();
    const ws = list.find((w) => w.id === id);
    if (!ws) return { ok: false, error: "工作区不存在" };
    ws.ruleIds = (ws.ruleIds || []).filter((r) => r !== ruleId);
    writeListSafe(list);
    return { ok: true, workspace: publicView(ws) };
  }

  // 规则被删除时，从所有工作区清理引用
  function detachRule(ruleId) {
    const list = readList();
    let changed = false;
    for (const ws of list) {
      if ((ws.ruleIds || []).includes(ruleId)) {
        ws.ruleIds = ws.ruleIds.filter((r) => r !== ruleId);
        changed = true;
      }
    }
    if (changed) writeListSafe(list);
    return { ok: true };
  }

  return { list, find, create, update, remove, addRule, removeRule, detachRule, filePath };
}
