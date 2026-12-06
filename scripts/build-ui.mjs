// Bundles the simulator (src/ui) for the Worker's static assets, and optionally
// emits a single-file offline demo (dist/simulator-demo.html) with an in-browser backend.
import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const demo = process.argv.includes("--demo");

await build({
  entryPoints: ["src/ui/app.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: false,
  outfile: "public/app/app.js",
  legalComments: "none",
});
console.log("built public/app/app.js");

// Public demo at /demo/: same bundle, in-browser DemoApi (selected by path), no server data.
await mkdir("public/demo", { recursive: true });
await Promise.all([
  copyFile("public/app/app.js", "public/demo/app.js"),
  copyFile("public/app/app.css", "public/demo/app.css"),
  readFile("public/app/index.html", "utf8").then((html) => writeFile("public/demo/index.html", html.replace("threadsgate · simulator", "threadsgate · simulator (demo)"))),
]);
console.log("built public/demo/");

if (demo) {
  const [js, css] = await Promise.all([readFile("public/app/app.js", "utf8"), readFile("public/app/app.css", "utf8")]);
  const safeJs = js.replace(/<\/script/gi, "<\\/script");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>threadsgate · simulator (demo)</title><style>${css}</style></head>
<body><div id="app"><p class="boot">Loading simulator…</p></div>
<script>window.THREADSGATE_DEMO = true;</script>
<script type="module">${safeJs}</script></body></html>
`;
  await mkdir("dist", { recursive: true });
  await writeFile("dist/simulator-demo.html", html);
  console.log("built dist/simulator-demo.html");
}
