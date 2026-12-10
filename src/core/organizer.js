// 确定性整理器：不依赖 LLM，把 inbox 文本文件规范化为带 frontmatter 的 markdown
// 为什么先做确定性版本：链路要先能跑通（事件→规则→产出→统计），
// 模型增强（改写/摘要/分类）留到 agent 层接入后替换本模块。
// 安全约束：只读取 inbox 原文件，产出写到 data/organized/，绝不删除或移动原文件。
import fs from "node:fs";
import path from "node:path";
import { garbledScore } from "./watcher.js";

const TEXT_EXT = new Set([".txt", ".md", ".log", ".csv", ".json", ".yaml", ".yml", ".ini", ".conf"]);

function datePart(ts = new Date()) {
  const y = ts.getFullYear();
  const m = String(ts.getMonth() + 1).padStart(2, "0");
  const d = String(ts.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function safeBaseName(name) {
  // 去掉扩展名与非安全字符，避免路径穿越与非法文件名
  const base = path.basename(name, path.extname(name));
  return base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 80) || "untitled";
}

// 可选 LLM 增强：调用 OpenAI 兼容接口生成标题/摘要/标签，失败静默回退确定性整理
// anthropic 走 /messages 协议；openai-compatible 与 ollama 走 /chat/completions
async function enhanceWithModel(text, model) {
  if (!model || !model.baseURL || !model.model) return null;
  const prompt =
    "你是一个文档整理助手。对下面的文本返回 JSON（不要 markdown 代码块），字段：" +
    "title（8 字内标题）、summary（80 字内摘要）、tags（最多 3 个标签）、points（最多 3 条要点，每条 20 字内）。\n\n文本：\n" +
    text.slice(0, 4000);
  const controller = new AbortController();
  // 推理型模型（kimi-k3 等）可能要 20~30 秒，放宽超时
  const timer = setTimeout(() => controller.abort(), 35000);
  try {
    let url;
    let headers = { "Content-Type": "application/json" };
    let body;
    if (model.provider === "anthropic") {
      url = model.baseURL.replace(/\/+$/, "") + "/v1/messages";
      if (model.apiKey) headers["x-api-key"] = model.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      body = JSON.stringify({
        model: model.model,
        max_tokens: 1500,
        messages: [{ role: "user", content: prompt }]
      });
    } else {
      // openai-compatible / ollama
      url = model.baseURL.replace(/\/+$/, "") + "/chat/completions";
      if (model.apiKey) headers["Authorization"] = "Bearer " + model.apiKey;
      body = JSON.stringify({
        model: model.model,
        // 推理模型先思考再输出，token 太少会导致 content 为空
        max_tokens: 1500,
        messages: [{ role: "user", content: prompt }]
      });
    }
    const res = await fetch(url, { method: "POST", headers, body, signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const content =
      data.choices?.[0]?.message?.content ?? // openai/ollama
      data.content?.[0]?.text ?? // anthropic
      "";
    const jsonText = String(content).replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== "object") return null;
    return {
      title: String(parsed.title || "").slice(0, 60),
      summary: String(parsed.summary || "").slice(0, 300),
      tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 3).map((t) => String(t).slice(0, 20)) : [],
      points: Array.isArray(parsed.points) ? parsed.points.slice(0, 3).map((p) => String(p).slice(0, 60)) : []
    };
  } catch {
    return null; // 任何失败都回退确定性整理
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 整理单个 inbox 文件
 * @param {object} opts 可选 { model } — resolveModelProfile 的结果；有则先尝试 LLM 增强
 * @returns {{ ok: boolean, outPath?: string, reason?: string, score?: number, enhanced?: boolean }}
 */
export async function organizeFile(root, relPath, opts = {}) {
  const abs = path.resolve(root, relPath);
  const inboxRoot = path.resolve(root, "inbox");
  // 仅允许处理 inbox 内的文件
  if (!abs.startsWith(inboxRoot + path.sep)) {
    return { ok: false, reason: "文件不在 inbox 内" };
  }
  if (!fs.existsSync(abs)) {
    return { ok: false, reason: "文件已不存在" };
  }

  const stat = fs.statSync(abs);
  if (!stat.isFile()) return { ok: false, reason: "不是普通文件" };

  const ext = path.extname(abs).toLowerCase();
  let buffer;
  try {
    buffer = fs.readFileSync(abs);
  } catch (err) {
    return { ok: false, reason: `读取失败：${err.message}` };
  }

  const score = garbledScore(buffer.subarray(0, 8192));

  // 二进制或严重乱码：不强行转换，标记失败并保留原文件
  if (!TEXT_EXT.has(ext)) {
    return { ok: false, reason: `非文本类型 ${ext || "(无扩展名)"}，已跳过`, score };
  }
  if (score > 0.6) {
    return { ok: false, reason: `乱码评分 ${score} 超过阈值，需人工确认编码`, score };
  }

  const now = new Date();
  const outDir = path.join(root, "data", "organized", datePart(now));
  fs.mkdirSync(outDir, { recursive: true });

  const baseName = safeBaseName(path.basename(abs));
  let outName = `${baseName}.md`;
  let outPath = path.join(outDir, outName);
  // 同名冲突时追加时间戳，避免覆盖
  if (fs.existsSync(outPath)) {
    outName = `${baseName}-${now.getTime()}.md`;
    outPath = path.join(outDir, outName);
  }

  const text = buffer.toString("utf8").replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const firstHeading = lines.find((l) => /^#{1,6}\s+/.test(l));
  let title = firstHeading ? firstHeading.replace(/^#{1,6}\s+/, "").trim() : baseName;

  // LLM 增强（可选）：拿到标题/摘要/标签则写入 frontmatter 与正文；失败回退
  const enhanced = await enhanceWithModel(text, opts.model);

  const fmLines = [
    "---",
    `title: "${(enhanced?.title || title).replace(/"/g, '\\"')}"`,
    `source: "${relPath}"`,
    `original_ext: "${ext}"`,
    `size_bytes: ${stat.size}`,
    `garbled_score: ${score}`,
    `organized_at: "${now.toISOString()}"`,
    `model_profile: "${opts.model?.id || "none"}"`,
    `enhanced_by: "${enhanced ? opts.model?.model || opts.model?.id : "deterministic"}"`,
    "generated_by: repopulse/organizer"
  ];
  if (enhanced?.tags?.length) fmLines.push(`tags: [${enhanced.tags.map((t) => '"' + t.replace(/"/g, '\\"') + '"').join(", ")}]`);
  fmLines.push("---", "");

  const frontmatter = fmLines.join("\n");

  // 若原文已有 yaml frontmatter，剥离掉避免双层嵌套
  let bodyText = text;
  if (/^---\n[\s\S]*?\n---\n/.test(text)) {
    bodyText = text.replace(/^---\n[\s\S]*?\n---\n?/, "");
  }

  // LLM 生成的摘要块（若有）
  let summaryBlock = "";
  if (enhanced?.summary || enhanced?.points?.length) {
    const pointLines = (enhanced.points || []).map((p) => "- " + p).join("\n");
    summaryBlock =
      "> **摘要**（由 " + (opts.model?.model || opts.model?.id) + " 生成）\n>\n" +
      "> " + (enhanced.summary || "") +
      (pointLines ? "\n>\n" + pointLines : "") +
      "\n\n---\n\n";
  }

  fs.writeFileSync(outPath, frontmatter + summaryBlock + bodyText, "utf8");

  if (enhanced?.title) title = enhanced.title;

  return {
    ok: true,
    outPath: path.relative(root, outPath).split(path.sep).join("/"),
    score,
    title,
    enhanced: Boolean(enhanced)
  };
}
