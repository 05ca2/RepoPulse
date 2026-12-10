// 规则就绪分析器：规则创建/启用/改模型后，用该规则选的模型分析配置，
// 产出一段「它会做什么」的就绪说明，并生成事件流里的 rule.ready 事件。
// 模型不可用（没 key / 网络失败 / 超时）时降级为本地确定性分析，仍标记为就绪。
import { resolveProfile } from "./modelStore.js";

function triggerText(rule) {
  const t = rule.trigger || {};
  if (t.type === "file.created") {
    const glob = t.pathGlob || "inbox/**/*";
    return `监视 ${glob} 中的新文件`;
  }
  if (t.type === "schedule") return `按定时计划（${t.cron || t.every || "未指定"}）触发`;
  return `由 ${t.source || "事件"} 的 ${t.type || "事件"} 触发`;
}

function matchText(rule) {
  const m = rule.match || {};
  const parts = [];
  if (m.exts?.length) parts.push(`文件类型 ${m.exts.join(" / ")}`);
  if (typeof m.maxGarbledScore === "number") parts.push(`乱码分 ≤ ${m.maxGarbledScore}`);
  return parts.length ? parts.join("，") : "不限制文件类型";
}

function actionText(rule) {
  const a = rule.actionType || rule.action?.type || "organize";
  if (a === "organize") return "整理为 Markdown 并写入产出目录";
  if (a === "notify") return "标记通知，等待通知通道发送";
  return `执行动作：${a}`;
}

// 本地确定性分析：不依赖模型，永远能给出可读的就绪说明
function localAnalysis(rule) {
  return {
    summary: `${rule.name || rule.id} 已就绪：${triggerText(rule)}，命中条件为${matchText(rule)}，随后${actionText(rule)}。`,
    capabilities: [
      triggerText(rule),
      matchText(rule),
      actionText(rule)
    ],
    enhanced: false
  };
}

// 让模型把规则配置解读成一段人话就绪说明；失败返回 null
async function modelAnalysis(rule, model) {
  if (!model || !model.baseURL || !model.model) return null;
  if (model.provider !== "ollama" && !model.apiKey) return null;

  // 推理型模型对长 prompt 很慢，只传关键字段，控制长度
  const configText = [
    `名称：${rule.name || rule.id}`,
    rule.description ? `描述：${String(rule.description).slice(0, 120)}` : "",
    `触发：${triggerText(rule)}`,
    `条件：${matchText(rule)}`,
    `动作：${actionText(rule)}`
  ].filter(Boolean).join("\n");
  const prompt =
    "你是自动化规则审查助手。用中文返回严格 JSON（无代码块、无解释）：" +
    '{"summary":"60字内说明规则就绪状态","capabilities":["触发","条件","动作"]}。\n\n' + configText;

  const controller = new AbortController();
  // 推理型模型（如 kimi-k3）可能要 20~40 秒；后台异步执行，45 秒内完成即可
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    let url;
    const headers = { "Content-Type": "application/json" };
    let body;
    if (model.provider === "anthropic") {
      url = model.baseURL.replace(/\/+$/, "") + "/v1/messages";
      if (model.apiKey) headers["x-api-key"] = model.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      body = JSON.stringify({
        model: model.model,
        max_tokens: 600,
        messages: [{ role: "user", content: prompt }]
      });
    } else {
      url = model.baseURL.replace(/\/+$/, "") + "/chat/completions";
      if (model.apiKey) headers["Authorization"] = "Bearer " + model.apiKey;
      body = JSON.stringify({
        model: model.model,
        // 推理模型会先消耗 token 思考，max_tokens 太小会导致 content 为空
        max_tokens: 600,
        messages: [{ role: "user", content: prompt }]
      });
    }
    const res = await fetch(url, { method: "POST", headers, body, signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const content =
      data.choices?.[0]?.message?.content ??
      data.content?.[0]?.text ??
      "";
    // 推理模型可能在 JSON 前后夹带说明文字，截取第一个 { 到最后一个 }
    let jsonText = String(content).replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    const firstBrace = jsonText.indexOf("{");
    const lastBrace = jsonText.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      jsonText = jsonText.slice(firstBrace, lastBrace + 1);
    }
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== "object" || !parsed.summary) return null;
    return {
      summary: String(parsed.summary).slice(0, 300),
      capabilities: Array.isArray(parsed.capabilities)
        ? parsed.capabilities.slice(0, 3).map((c) => String(c).slice(0, 40))
        : [],
      enhanced: true
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 立刻构造一条本地就绪事件（不等待模型，保证保存后马上可见）。
 * 模型分析放到后台异步进行，成功后由 enrichReadyEvent 更新同一条事件。
 */
export function buildReadyEvent(root, rule, reason = "created") {
  const model = rule.modelProfile
    ? resolveProfile(root, rule.modelProfile)
    : null;
  const analysis = localAnalysis(rule);

  return {
    id: `ready_${Date.now()}_${rule.id}`,
    source: "system",
    type: "rule.ready",
    status: "done",
    path: rule.name || rule.id,
    payload: {
      ruleId: rule.id,
      ruleName: rule.name || rule.id,
      reason,
      modelProfile: rule.modelProfile || "",
      model: model?.model || "本地分析",
      enhanced: analysis.enhanced,
      summary: analysis.summary,
      capabilities: analysis.capabilities,
      description: rule.description || "",
      ready: true,
      analyzing: Boolean(model) // 有模型时标记「模型分析中」，前端显示进行中
    }
  };
}

/**
 * 后台用模型重新分析，返回更新后的事件 payload（成功时）或 null。
 * 由调用方决定何时把结果写回事件流。
 */
export async function enrichReadyEvent(root, rule, event) {
  const model = rule.modelProfile
    ? resolveProfile(root, rule.modelProfile)
    : null;
  const analysis = await modelAnalysis(rule, model);
  if (!analysis) return null;
  return {
    ...event.payload,
    enhanced: true,
    summary: analysis.summary,
    capabilities: analysis.capabilities,
    analyzing: false
  };
}
