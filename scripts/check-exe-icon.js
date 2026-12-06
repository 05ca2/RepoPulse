// 解析 PE 资源表，确认 exe 里真的存在 ICON / GROUP_ICON 资源（而不只是字节巧合）
// 用法：node scripts/check-exe-icon.js [exe路径]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const target = process.argv[2] || path.join(ROOT, "desktop", "RepoPulse.exe");

const buf = fs.readFileSync(target);

// DOS header → e_lfanew
if (buf.readUInt16LE(0) !== 0x5a4d) throw new Error("不是 MZ 文件");
const peOff = buf.readUInt32LE(0x3c);
if (buf.readUInt32LE(peOff) !== 0x00004550) throw new Error("不是 PE 文件");

const numSections = buf.readUInt16LE(peOff + 6);
const optSize = buf.readUInt16LE(peOff + 20);
const optOff = peOff + 24;
const magic = buf.readUInt16LE(optOff);
const dataDirOff = optOff + (magic === 0x20b ? 112 : 96);
const resRva = buf.readUInt32LE(dataDirOff + 2 * 8);
const resSize = buf.readUInt32LE(dataDirOff + 2 * 8 + 4);

console.log(`文件: ${path.basename(target)} (${buf.length} bytes)`);
console.log(`PE 格式: ${magic === 0x20b ? "PE32+" : "PE32"} | 节数: ${numSections}`);
console.log(`资源表 RVA: 0x${resRva.toString(16)} 大小: ${resSize}`);
if (!resRva) {
  console.log("❌ 没有资源表 —— 图标未写入");
  process.exit(2);
}

// 找包含资源表的节，把 RVA 转成文件偏移
const secOff = optOff + optSize;
let rsrcFileOff = -1;
let rsrcVA = 0;
for (let i = 0; i < numSections; i += 1) {
  const off = secOff + i * 40;
  const name = buf.toString("ascii", off, off + 8).replace(/\0+$/, "");
  const va = buf.readUInt32LE(off + 12);
  const rawSize = buf.readUInt32LE(off + 16);
  const rawPtr = buf.readUInt32LE(off + 20);
  if (va <= resRva && resRva < va + Math.max(rawSize, 1)) {
    rsrcFileOff = rawPtr + (resRva - va);
    rsrcVA = va;
    console.log(`资源节: ${name} VA=0x${va.toString(16)} → 文件偏移 0x${rsrcFileOff.toString(16)}`);
  }
}
if (rsrcFileOff < 0) throw new Error("找不到资源节");

// 遍历第一层资源类型目录
const RT_NAMES = { 1: "CURSOR", 2: "BITMAP", 3: "ICON", 4: "MENU", 5: "DIALOG", 6: "STRING", 14: "GROUP_ICON", 16: "VERSION", 24: "MANIFEST" };
function readDir(fileOff, vaBase) {
  const entries = [];
  const named = buf.readUInt16LE(fileOff + 12);
  const ids = buf.readUInt16LE(fileOff + 14);
  for (let i = 0; i < named + ids; i += 1) {
    const e = fileOff + 16 + i * 8;
    const nameField = buf.readUInt32LE(e);
    const dataField = buf.readUInt32LE(e + 4);
    const isDir = (dataField & 0x80000000) !== 0;
    const entryVA = isDir ? (dataField & 0x7fffffff) : dataField;
    entries.push({
      id: (nameField & 0x80000000) ? null : nameField,
      isDir,
      fileOff: isDir ? rsrcFileOff + entryVA : 0,
      dataEntryVA: entryVA
    });
  }
  return entries;
}

const types = readDir(rsrcFileOff, rsrcVA);
console.log("\n第一层资源类型:");
let iconCount = 0;
let groupCount = 0;
for (const t of types) {
  const name = RT_NAMES[t.id] || (t.id === null ? "(命名项)" : `type#${t.id}`);
  let detail = "";
  if (t.isDir && (t.id === 3 || t.id === 14)) {
    const second = readDir(t.fileOff, rsrcVA);
    detail = ` (${second.length} 个条目)`;
    if (t.id === 3) iconCount = second.length;
    if (t.id === 14) groupCount = second.length;
  }
  console.log(`  - ${name}${detail}`);
}

console.log("");
if (iconCount > 0 && groupCount > 0) {
  console.log(`✅ 图标资源存在：ICON × ${iconCount}，GROUP_ICON × ${groupCount}`);
  process.exit(0);
} else {
  console.log("❌ 缺少图标资源 —— 需要重新编译并带 /win32icon");
  process.exit(1);
}
