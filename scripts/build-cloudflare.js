const fs = require("node:fs");
const path = require("node:path");

const root = process.cwd();
const out = path.join(root, ".cloudflare-dist");
const files = [
  "index.html",
  "api-bridge.js",
  "voice-room.js",
  "migolive-back-navigation.js",
  "wheel-animals.html"
];
const directories = ["games", "assets"];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const file of files) {
  const source = path.join(root, file);
  if (fs.existsSync(source) && fs.statSync(source).isFile()) {
    fs.copyFileSync(source, path.join(out, file));
  }
}
for (const directory of directories) {
  const source = path.join(root, directory);
  if (fs.existsSync(source) && fs.statSync(source).isDirectory()) {
    fs.cpSync(source, path.join(out, directory), { recursive: true });
  }
}
if (!fs.existsSync(path.join(out, "index.html"))) {
  throw new Error("Cloudflare build failed: root index.html is missing");
}

function addMotionLink(file, href) {
  if (!fs.existsSync(file)) return;
  let html = fs.readFileSync(file, "utf8");
  if (html.includes('href="' + href + '"')) return;
  if (!html.includes("</head>")) {
    throw new Error("Cloudflare build failed: missing closing head tag in " + file);
  }
  html = html.replace("</head>", '<link rel="stylesheet" href="' + href + '" data-migo-motion="v1">\\n</head>');
  fs.writeFileSync(file, html, "utf8");
}

addMotionLink(path.join(out, "index.html"), "assets/migo-motion.css");
addMotionLink(path.join(out, "wheel-animals.html"), "assets/migo-motion.css");
const gameDir = path.join(out, "games");
if (fs.existsSync(gameDir)) {
  for (const name of fs.readdirSync(gameDir)) {
    if (name.endsWith(".html")) addMotionLink(path.join(gameDir, name), "../assets/migo-motion.css");
  }
}
if (!fs.existsSync(path.join(out, "assets", "migo-motion.css"))) {
  throw new Error("Cloudflare build failed: lightweight motion stylesheet is missing");
}
console.log("Cloudflare static assets prepared with lightweight Migo motion");
