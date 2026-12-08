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
console.log("Cloudflare static assets prepared in .cloudflare-dist");
