const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const css = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");

// 读取一个 CSS 规则块，例如 ":root { ... }" 或 "html.dark { ... }"
function readBlock(selector) {
  const start = css.indexOf(selector + " {");
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}

function variable(block, name) {
  const match = block.match(new RegExp(`--${name}\\s*:\\s*(#[0-9a-fA-F]{6})\\s*;`));
  return match ? match[1].toLowerCase() : "";
}

function luminance(hex) {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map(i => parseInt(value.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map(c =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  if (!a || !b) return 0;
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const light = readBlock(":root");
const dark = readBlock("html.dark");
const lightText3 = variable(light, "text-3");
const lightBg = variable(light, "bg");
const lightSurface = variable(light, "surface");
const darkText3 = variable(dark, "text-3");
const darkBg = variable(dark, "bg");
const darkSurface = variable(dark, "surface");

check("解析到浅色模式颜色变量",
  Boolean(lightText3 && lightBg && lightSurface),
  `${lightText3} / ${lightBg} / ${lightSurface}`);
check("解析到深色模式颜色变量",
  Boolean(darkText3 && darkBg && darkSurface),
  `${darkText3} / ${darkBg} / ${darkSurface}`);

const lightOnBg = contrast(lightText3, lightBg);
const lightOnCard = contrast(lightText3, lightSurface);
const darkOnBg = contrast(darkText3, darkBg);
const darkOnCard = contrast(darkText3, darkSurface);

check("浅色 --text-3 在页面底色上 ≥ 4.5:1",
  lightOnBg >= 4.5, lightOnBg.toFixed(2));
check("浅色 --text-3 在卡片白底上 ≥ 4.5:1",
  lightOnCard >= 4.5, lightOnCard.toFixed(2));
check("深色 --text-3 在页面底色上 ≥ 4.5:1",
  darkOnBg >= 4.5, darkOnBg.toFixed(2));
check("深色 --text-3 在深色卡片上 ≥ 4.5:1",
  darkOnCard >= 4.5, darkOnCard.toFixed(2));

// 替换导入的警示是 12px 小字，浅色模式不能直接用亮红
const lightWarning = variable(light, "red-text");
const darkWarning = variable(dark, "red-text");
const warningUsesVariable = /\.setting-desc-warning\s*\{[^}]*color:\s*var\(--red-text\)/.test(css);
check("解析到浅色/深色警示文字颜色变量",
  Boolean(lightWarning && darkWarning), `${lightWarning} / ${darkWarning}`);
check("警示样式引用 --red-text，而不是写死颜色", warningUsesVariable, String(warningUsesVariable));
check("浅色警示文字在卡片白底上 ≥ 4.5:1",
  contrast(lightWarning, lightSurface) >= 4.5, contrast(lightWarning, lightSurface).toFixed(2));
check("深色警示文字在深色卡片上 ≥ 4.5:1",
  contrast(darkWarning, darkSurface) >= 4.5, contrast(darkWarning, darkSurface).toFixed(2));

// 辅助文字仍然要比次要文字浅一点，避免层级完全消失
const lightText2 = variable(light, "text-2");
check("浅色 --text-3 比 --text-2 略浅但不过分接近",
  luminance(lightText3) > luminance(lightText2) &&
  luminance(lightText3) - luminance(lightText2) < 0.01,
  `${lightText3} / ${lightText2}`);

const failed = results.filter(r => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
}
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
