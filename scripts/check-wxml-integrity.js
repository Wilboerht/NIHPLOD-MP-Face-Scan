/*
 * 小程序静态完整性检查：
 * - JS 语法（node --check）
 * - JSON 可解析
 * - WXML 标签配对、U+FFFD、事件处理函数是否存在
 * - WXSS 变量引用是否已定义
 * - app.json 页面四件套是否齐全
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const IGNORES = new Set([".git", "node_modules", "dist"]);
const errors = [];
const counts = { js: 0, json: 0, wxml: 0, wxss: 0 };

function walk(dir, cb) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, cb);
    else cb(full);
  }
}

function rel(file) {
  return path.relative(ROOT, file);
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function checkJs(file) {
  counts.js += 1;
  checkTextEncoding(file);
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  } catch (err) {
    const stderr = err.stderr ? err.stderr.toString() : err.message;
    errors.push(`${rel(file)}: JS syntax error\n${stderr.trim()}`);
  }
}

function checkJson(file) {
  counts.json += 1;
  checkTextEncoding(file);
  try {
    JSON.parse(read(file));
  } catch (err) {
    errors.push(`${rel(file)}: invalid JSON (${err.message})`);
  }
}

function checkTextEncoding(file) {
  const content = read(file);
  if (content.charCodeAt(0) === 0xfeff) errors.push(`${rel(file)}: contains UTF-8 BOM`);
  const count = (content.match(/\uFFFD/g) || []).length;
  if (count > 0) errors.push(`${rel(file)}: contains ${count} U+FFFD replacement character(s)`);
  return content;
}

function checkWxml(file) {
  counts.wxml += 1;
  const raw = checkTextEncoding(file);
  // 先遮蔽 mustache 表达式内的 < / >，避免 {{a > b}} 被误当成标签边界
  const content = raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\{[\s\S]*?\}\}/g, (expr) => expr.replace(/[<>]/g, "_"));
  const stack = [];
  const tagRe = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g;
  let match;
  while ((match = tagRe.exec(content))) {
    const closing = match[1] === "/";
    const tag = match[2];
    const selfClosing = match[4] === "/";
    if (selfClosing) continue;
    if (!closing) {
      stack.push(tag);
    } else if (stack.length === 0) {
      errors.push(`${rel(file)}: unmatched closing </${tag}>`);
    } else {
      const open = stack.pop();
      if (open !== tag) errors.push(`${rel(file)}: expected </${open}> but found </${tag}>`);
    }
  }
  if (stack.length) errors.push(`${rel(file)}: unclosed tag(s): ${stack.join(", ")}`);

  const pageDir = path.dirname(file);
  const pageName = path.basename(file, ".wxml");
  const jsPath = path.join(pageDir, pageName + ".js");
  if (!fs.existsSync(jsPath)) return;
  const js = read(jsPath);
  const handlerRe = /\b(?:bind|catch|capture-bind|capture-catch)[:-]?[a-zA-Z]+\s*=\s*"([^"]+)"/g;
  let handler;
  while ((handler = handlerRe.exec(content))) {
    const name = handler[1].trim();
    if (!name || name.indexOf("{{") !== -1) continue;
    const methodRe = new RegExp(
      "(^|[\\s,{])" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*:\\s*function\\b"
    );
    if (!methodRe.test(js)) {
      errors.push(`${rel(file)}: event handler "${name}" not found in ${path.basename(jsPath)}`);
    }
  }
}

const cssVars = new Set();
const wxssClasses = new Set();
const wxmlClassUsage = new Map();

function collectWxssVars(file) {
  counts.wxss += 1;
  const content = checkTextEncoding(file);
  for (const match of content.matchAll(/--([a-zA-Z0-9-]+)\s*:/g)) cssVars.add(match[1]);
  for (const match of content.matchAll(/\.([a-zA-Z_][\w-]*)/g)) wxssClasses.add(match[1]);
}

function checkWxssRefs(file) {
  const content = read(file);
  for (const match of content.matchAll(/var\(--([a-zA-Z0-9-]+)\)/g)) {
    if (!cssVars.has(match[1])) {
      errors.push(`${rel(file)}: undefined CSS variable --${match[1]}`);
    }
  }
}

// WXML 里静态使用的 class 必须在任意 WXSS 中有定义，避免 btn-secondary 这类“样式名写错”静默退化
function collectWxmlClasses(file) {
  const content = read(file).replace(/<!--[\s\S]*?-->/g, "");
  const attrRe = /(?:^|\s)(?:class|hover-class|placeholder-class)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = attrRe.exec(content))) {
    const staticPart = match[1].replace(/\{\{[\s\S]*?\}\}/g, " ");
    for (const token of staticPart.split(/\s+/)) {
      if (!token || !/^[a-zA-Z][\w-]*$/.test(token)) continue;
      if (!wxmlClassUsage.has(token)) wxmlClassUsage.set(token, new Set());
      wxmlClassUsage.get(token).add(rel(file));
    }
  }
}

// 仅作布局/语义钩子、不定义样式的 class；新增时必须确认不是样式名写错
const SEMANTIC_ONLY_CLASSES = new Set([
  "score",
  "issue",
  "cond-area",
  "product",
  "addr-phone",
]);

function checkWxmlClassRefs() {
  for (const [name, files] of wxmlClassUsage) {
    if (!wxssClasses.has(name) && !SEMANTIC_ONLY_CLASSES.has(name)) {
      errors.push(`${[...files].join(", ")}: class "${name}" is used but not defined in any WXSS`);
    }
  }
}

// 页面跳转字符串必须在 app.json 中声明，避免改路由后运行时才失败
function checkRoutes() {
  const appJson = JSON.parse(read(path.join(ROOT, "app.json")));
  const pages = new Set(appJson.pages || []);
  const tabPages = new Set(
    (appJson.tabBar && Array.isArray(appJson.tabBar.list) ? appJson.tabBar.list : [])
      .map((item) => item.pagePath)
  );
  const reported = new Set();
  walk(ROOT, (file) => {
    if (!file.endsWith(".js")) return;
    const content = read(file);
    const routeRe = /['"](\/pages\/[A-Za-z0-9_/-]+)(?:\?[^'"]*)?['"]/g;
    let match;
    while ((match = routeRe.exec(content))) {
      const route = match[1].slice(1);
      if (pages.has(route)) continue;
      const key = rel(file) + ":" + route;
      if (reported.has(key)) continue;
      reported.add(key);
      errors.push(`${rel(file)}: route "${route}" not declared in app.json`);
    }

    // navigateTo / redirectTo 不能打开 tabBar 页面，否则运行时直接失败
    const tabNavRe = /wx\.(navigateTo|redirectTo)\(\{[^}]{0,200}?url:\s*['"](\/pages\/[A-Za-z0-9_/-]+)/g;
    while ((match = tabNavRe.exec(content))) {
      const route = match[2].slice(1);
      if (!tabPages.has(route)) continue;
      const key = rel(file) + ":" + match[1] + ":" + route;
      if (reported.has(key)) continue;
      reported.add(key);
      errors.push(`${rel(file)}: wx.${match[1]} cannot target tabBar page "${route}"`);
    }
  });
}

function checkPages() {
  const appJson = JSON.parse(read(path.join(ROOT, "app.json")));
  for (const page of appJson.pages || []) {
    for (const ext of [".js", ".json", ".wxml", ".wxss"]) {
      const file = path.join(ROOT, page + ext);
      if (!fs.existsSync(file)) errors.push(`app.json page missing file: ${page}${ext}`);
    }
  }
}

const jsFiles = [];
const jsonFiles = [];
const wxmlFiles = [];
const wxssFiles = [];
walk(ROOT, (file) => {
  if (file.endsWith(".js")) jsFiles.push(file);
  else if (file.endsWith(".json")) jsonFiles.push(file);
  else if (file.endsWith(".wxml")) wxmlFiles.push(file);
  else if (file.endsWith(".wxss")) wxssFiles.push(file);
  else if (/\.(md|wxs)$/.test(file)) checkTextEncoding(file);
});

jsFiles.forEach(checkJs);
jsonFiles.forEach(checkJson);
wxmlFiles.forEach(checkWxml);
wxssFiles.forEach(collectWxssVars);
wxssFiles.forEach(checkWxssRefs);
wxmlFiles.forEach(collectWxmlClasses);
checkWxmlClassRefs();
checkTextEncoding(path.join(ROOT, "app.json"));
checkPages();
checkRoutes();

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\nProject integrity failed: ${errors.length} issue(s)`);
  process.exit(1);
}

console.log(
  `Project integrity OK (js=${counts.js}, json=${counts.json}, wxml=${counts.wxml}, wxss=${counts.wxss})`
);
