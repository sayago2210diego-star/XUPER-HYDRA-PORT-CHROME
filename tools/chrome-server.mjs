// Standalone local HTTP server & webOS service bridge for running XuperTV in Google Chrome.
// Reuses the existing service modules (magis, proxy, dnsx, tvplus, netdiag, upstream, ffmpeg-relay)
// without modifying the webOS packaging or requiring `webos-service`.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const realProcessExit = process.exit.bind(process);
const require = createRequire(import.meta.url);
const Module = require("node:module");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const fidelityDir = path.join(rootDir, "webos", "fidelity");
const svcDir = path.join(
  rootDir,
  "webos",
  "services",
  "com.webosflux.xuptertv.fidelity.service"
);
const localTmpDir = path.join(os.tmpdir(), "xuper-local");
fs.mkdirSync(localTmpDir, { recursive: true });

const args = process.argv.slice(2);
const shouldOpenBrowser = args.includes("--open") && !args.includes("--no-open");
const explicitPort = args.find((a) => /^\d+$/.test(a));
const PORT = Number(explicitPort || process.env.PORT || 8920);
const HOST = process.env.HOST || "127.0.0.1";
let actualServerPort = PORT;

function findWinGetFfmpeg(baseDir, depth = 0) {
  if (!baseDir || depth > 3) return "";
  try {
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(baseDir, ent.name);
      if (ent.isFile() && ent.name.toLowerCase() === "ffmpeg.exe") return full;
      if (ent.isDirectory()) {
        const found = findWinGetFfmpeg(full, depth + 1);
        if (found) return found;
      }
    }
  } catch {}
  return "";
}

// Detect desktop FFmpeg so Modo Fluido (fMP4 relay) works on Windows/macOS/Linux when available.
function detectDesktopFfmpeg() {
  const candidates = [];
  if (process.env.XUPER_FFMPEG) candidates.push(process.env.XUPER_FFMPEG);
  if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
  if (process.platform === "win32") {
    candidates.push(path.join(rootDir, "tools", "vendor", "ffmpeg.exe"));
    if (process.env.LOCALAPPDATA) {
      candidates.push(
        path.join(process.env.LOCALAPPDATA, "XuperTV", "runtime", "ffmpeg.exe")
      );
    }
    candidates.push("C:\\ffmpeg\\bin\\ffmpeg.exe");
    if (process.env.LOCALAPPDATA) {
      candidates.push(
        path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "ffmpeg.exe")
      );
      const wingetPkg = findWinGetFfmpeg(
        path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Packages")
      );
      if (wingetPkg) candidates.push(wingetPkg);
    }
    const whereRes = spawnSync("where.exe", ["ffmpeg"], { encoding: "utf8" });
    if (whereRes.status === 0 && whereRes.stdout) {
      for (const line of whereRes.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) candidates.push(trimmed);
      }
    }
  } else {
    const whichRes = spawnSync("which", ["ffmpeg"], { encoding: "utf8" });
    if (whichRes.status === 0 && whichRes.stdout) {
      const trimmed = whichRes.stdout.trim();
      if (trimmed) candidates.push(trimmed);
    }
  }
  for (const bin of candidates) {
    try {
      if (!bin) continue;
      const probe = spawnSync(bin, ["-version"], {
        stdio: "ignore",
        timeout: 3000,
      });
      if (probe.status === 0) return bin;
    } catch {}
  }
  return "";
}

const desktopFfmpeg = detectDesktopFfmpeg();
if (desktopFfmpeg) {
  process.env.XUPER_FFMPEG = desktopFfmpeg;
}

// Redirect `/tmp/...` paths used by the webOS service modules to `os.tmpdir()/xuper-local/...`
// so Windows works seamlessly without modifying the core service modules.
function mapTmpPath(target) {
  if (typeof target === "string" && target.startsWith("/tmp/")) {
    return path.join(localTmpDir, target.slice(5));
  }
  return target;
}

const fsPatches = [
  "readFileSync",
  "writeFileSync",
  "appendFileSync",
  "existsSync",
  "statSync",
  "accessSync",
  "unlinkSync",
  "chmodSync",
  "createReadStream",
  "createWriteStream",
];
for (const fnName of fsPatches) {
  const orig = fs[fnName];
  if (typeof orig === "function") {
    fs[fnName] = function (p, ...rest) {
      return orig.call(fs, mapTmpPath(p), ...rest);
    };
  }
}

// Capture every Luna method registered by index.js via a lightweight `webos-service` shim.
const lunaHandlers = {};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "webos-service") {
    return class WebOSServiceShim {
      constructor(name) {
        this.name = name;
        this.activityManager = {
          idleTimeout: 86400,
          create(_label, cb) {
            if (typeof cb === "function") cb({ returnValue: true });
          },
        };
      }
      register(methodName, handler) {
        lunaHandlers[String(methodName)] = handler;
      }
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".srt": "text/plain; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
};

function parseQueryValue(raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (raw === "undefined") return undefined;
  if (
    (raw.startsWith("{") && raw.endsWith("}")) ||
    (raw.startsWith("[") && raw.endsWith("]"))
  ) {
    try {
      return JSON.parse(raw);
    } catch {}
  }
  return raw;
}

function parsePayload(req, urlObj, bodyText) {
  let payload = {};
  if (urlObj.searchParams.has("q")) {
    try {
      const parsed = JSON.parse(urlObj.searchParams.get("q") || "{}");
      if (parsed && typeof parsed === "object") payload = parsed;
    } catch {}
  }
  for (const [k, v] of urlObj.searchParams.entries()) {
    if (k === "q") continue;
    payload[k] = parseQueryValue(v);
  }
  if (bodyText && req.method === "POST") {
    try {
      const parsedBody = JSON.parse(bodyText);
      if (parsedBody && typeof parsedBody === "object") {
        payload = { ...payload, ...parsedBody };
      }
    } catch {}
  }
  return payload;
}

function sendJson(res, status, data) {
  let json;
  try {
    json = JSON.stringify(data);
  } catch {
    json = '{"returnValue":false,"errorText":"respuesta no serializable"}';
  }
  if (res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(json),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Cache-Control": "no-store",
  });
  res.end(json);
}

function rewriteLocalUrl(urlStr) {
  if (typeof urlStr !== "string" || !urlStr) return urlStr;
  if (/^http:\/\/127\.0\.0\.1:8787\//i.test(urlStr)) {
    return urlStr.replace(/^http:\/\/127\.0\.0\.1:8787\//i, "/_relay/127.0.0.1:8787/");
  }
  return urlStr.replace(/^http:\/\/127\.0\.0\.1:\d+\/(media|hls|sub)\//i, "/$1/");
}

// Chrome cannot decode raw MPEG-TS VOD directly in `<video>`, whereas `proxy.js`
// already exposes a virtual HLS playlist (`/media/<token>/stream.m3u8`) via `ts-indexer.js`
// that `hls.js` plays natively in Chrome.
function adaptResponseForBrowser(methodName, data) {
  if (!data || typeof data !== "object") return data;
  if (methodName === "ping") {
    const localVer = getLocalAppVersion();
    if (localVer && localVer !== "0.0.0") {
      data.version = localVer;
    }
  }
  if (
    methodName === "resolve" &&
    !data.isRelay &&
    !data.isHls &&
    typeof data.proxyPath === "string" &&
    /\/stream\.ts(?:[?#]|$)/i.test(data.proxyPath)
  ) {
    data.proxyPath = data.proxyPath.replace(/\/stream\.ts([?#]|$)/i, "/stream.m3u8$1");
    data.mime = "application/vnd.apple.mpegurl";
    data.isHls = true;
  }
  if (typeof data.proxyPath === "string") {
    data.proxyPath = rewriteLocalUrl(data.proxyPath);
  }
  if (Array.isArray(data.subtitles)) {
    data.subtitles = data.subtitles.map((sub) =>
      sub && typeof sub === "object" && typeof sub.url === "string"
        ? { ...sub, url: rewriteLocalUrl(sub.url) }
        : sub
    );
  }
  return data;
}

let cachedProxyMod = null;
function getProxyPort() {
  try {
    if (!cachedProxyMod) {
      cachedProxyMod = require(path.join(svcDir, "proxy.js"));
    }
    return cachedProxyMod && typeof cachedProxyMod.port === "function"
      ? Number(cachedProxyMod.port()) || 0
      : 0;
  } catch {
    return 0;
  }
}

function isTransientProxyStatus(status) {
  return status === 502 || status === 503 || status === 504 || status === 530;
}

function forwardLocalHttp(req, res, targetPort, targetPath, rewritePlaylistPort, attempt = 0) {
  const isM3u8Path = Boolean(rewritePlaylistPort && /\.m3u8(?:$|\?)/i.test(targetPath));
  const isIdempotent = req.method === "GET" || req.method === "HEAD";
  const maxRetries = isIdempotent ? 2 : 0;
  const fwdHeaders = { ...req.headers };
  delete fwdHeaders.host;
  delete fwdHeaders.connection;
  delete fwdHeaders["keep-alive"];
  delete fwdHeaders["proxy-connection"];
  delete fwdHeaders["accept-encoding"];
  if (isIdempotent) {
    delete fwdHeaders["transfer-encoding"];
  }
  if (isM3u8Path) {
    delete fwdHeaders["if-none-match"];
    delete fwdHeaders["if-modified-since"];
    delete fwdHeaders.range;
  }
  fwdHeaders.connection = "close";

  let clientClosed = false;
  let responded = false;
  let retryScheduled = false;

  const scheduleRetry = (delayMs) => {
    if (retryScheduled || clientClosed || res.writableEnded || res.headersSent) return false;
    retryScheduled = true;
    setTimeout(() => {
      if (!clientClosed && !res.writableEnded && !res.headersSent) {
        forwardLocalHttp(req, res, targetPort, targetPath, rewritePlaylistPort, attempt + 1);
      }
    }, delayMs);
    return true;
  };

  const upReq = http.request(
    {
      hostname: "127.0.0.1",
      port: targetPort,
      path: targetPath,
      method: req.method,
      headers: fwdHeaders,
      // Loopback TCP is sub-millisecond; disabling keep-alive pooling prevents
      // reusing reset sockets from proxy.js ("socket hang up" / HTTP 502).
      agent: false,
    },
    (upRes) => {
      responded = true;
      upReq.setTimeout(0);
      const status = upRes.statusCode || 200;

      if (isIdempotent && isTransientProxyStatus(status) && attempt < maxRetries && !clientClosed) {
        upRes.resume();
        if (scheduleRetry(150 + attempt * 250)) return;
      }

      const ct = String(upRes.headers["content-type"] || "");
      const isPlaylist =
        rewritePlaylistPort &&
        status < 400 &&
        (/\.m3u8(?:$|\?)/i.test(targetPath) || /mpegurl/i.test(ct));

      if (status >= 400) {
        console.warn(`[chrome-proxy] ${targetPath.slice(0, 64)} -> HTTP ${status}`);
      }

      if (isPlaylist) {
        const chunks = [];
        upRes.on("data", (chunk) => chunks.push(chunk));
        upRes.on("error", (err) => {
          if (!clientClosed && !res.headersSent && !res.writableEnded && attempt < maxRetries) {
            if (scheduleRetry(150 + attempt * 250)) return;
          }
          console.warn(`[chrome-proxy] error leyendo playlist: ${(err && (err.code || err.message)) || err}`);
          if (!res.headersSent && !res.writableEnded) {
            res.writeHead(502, {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              "Access-Control-Allow-Origin": "*",
            });
            res.end("Playlist stream error");
          } else if (!res.writableEnded) {
            try {
              res.destroy();
            } catch {}
          }
        });
        upRes.on("end", () => {
          if (res.writableEnded || clientClosed || retryScheduled) return;
          const prefixRe = new RegExp(`http://127\\.0\\.0\\.1:${rewritePlaylistPort}/`, "g");
          const body = Buffer.concat(chunks)
            .toString("utf8")
            .replace(prefixRe, "/");
          const outHeaders = { ...upRes.headers };
          delete outHeaders["transfer-encoding"];
          delete outHeaders["content-encoding"];
          delete outHeaders["content-range"];
          delete outHeaders.connection;
          delete outHeaders["keep-alive"];
          outHeaders["content-length"] = Buffer.byteLength(body);
          outHeaders["cache-control"] = "no-cache, no-store";
          outHeaders["access-control-allow-origin"] = "*";
          res.writeHead(status, outHeaders);
          res.end(body);
        });
        return;
      }

      const outHeaders = { ...upRes.headers };
      delete outHeaders.connection;
      delete outHeaders["keep-alive"];
      outHeaders["access-control-allow-origin"] = "*";
      res.writeHead(status, outHeaders);
      upRes.on("error", (err) => {
        if (!clientClosed) {
          console.warn(`[chrome-proxy] stream cortado: ${(err && (err.code || err.message)) || err}`);
        }
        if (!res.writableEnded) {
          try {
            res.destroy();
          } catch {}
        }
      });
      upRes.pipe(res);
    }
  );

  upReq.setTimeout(25000, () => {
    try {
      upReq.destroy(Object.assign(new Error("Upstream local timeout"), { code: "ETIMEDOUT" }));
    } catch {}
  });

  upReq.on("error", (err) => {
    if (retryScheduled) return;
    const code = err && err.code;
    const msg = String((err && err.message) || "");
    if (
      !clientClosed &&
      !responded &&
      isIdempotent &&
      attempt < maxRetries &&
      (code === "ECONNRESET" ||
        code === "EPIPE" ||
        code === "ECONNREFUSED" ||
        code === "ETIMEDOUT" ||
        /socket hang up/i.test(msg))
    ) {
      if (scheduleRetry(100 + attempt * 200)) return;
    }
    if (!clientClosed) {
      console.warn(`[chrome-proxy] error local (${code || msg || "err"}) en ${targetPath.slice(0, 64)}`);
    }
    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(502, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(msg || "Upstream proxy error");
    } else if (!res.writableEnded) {
      try {
        res.destroy();
      } catch {}
    }
  });

  const onClientAbort = () => {
    if (retryScheduled) return;
    clientClosed = true;
    if (!res.writableFinished) {
      try {
        upReq.destroy();
      } catch {}
    }
  };
  req.on("aborted", onClientAbort);
  res.on("close", onClientAbort);

  if (!isIdempotent) {
    req.pipe(upReq);
  } else {
    upReq.end();
  }
}

function serveStatic(req, res, pathname, urlObj) {
  let relPath = pathname === "/" ? "/index.html" : pathname;
  if (relPath === "/favicon.ico") relPath = "/assets/aistudio/logo_af2c7f07.png";
  if (
    relPath === "/images/logo-mark.png" &&
    !fs.existsSync(path.join(fidelityDir, "images", "logo-mark.png"))
  ) {
    relPath = "/assets/aistudio/logo_af2c7f07.png";
  }
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400).end("Bad request");
    return true;
  }

  let baseDir = fidelityDir;
  let targetRel = "." + relPath;
  if (relPath.startsWith("/assets/aistudio/")) {
    baseDir = path.join(rootDir, "public");
  }
  const filePath = path.resolve(baseDir, targetRel);
  if (
    filePath !== baseDir &&
    !filePath.startsWith(baseDir + path.sep)
  ) {
    res.writeHead(403).end("Forbidden");
    return true;
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (stat.isDirectory()) {
    const idx = path.join(filePath, "index.html");
    let idxStat;
    try {
      idxStat = fs.statSync(idx);
    } catch {
      return false;
    }
    return serveFile(req, res, idx, idxStat, urlObj);
  }
  return serveFile(req, res, filePath, stat, urlObj);
}

function serveFile(req, res, filePath, stat, urlObj) {
  const ext = path.extname(filePath).toLowerCase();
  const isHtml = ext === ".html";
  const isStaticMedia = /\.(?:png|jpe?g|webp|gif|svg|ico|woff2?|otf|ttf)$/i.test(ext);
  const cacheControl = isHtml
    ? "no-store"
    : isStaticMedia
      ? "public, max-age=86400"
      : "no-cache";
  const etag = `"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;

  if (!isHtml && req.headers["if-none-match"] === etag) {
    res.writeHead(304, {
      ETag: etag,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    });
    res.end();
    return true;
  }

  const headers = {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  };
  if (!isHtml) headers.ETag = etag;

  if (req.method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return true;
  }

  if (stat.size <= 4 * 1024 * 1024) {
    fs.readFile(filePath, (err, data) => {
      if (err) {
        if (!res.headersSent && !res.writableEnded) {
          res.writeHead(err.code === "ENOENT" ? 404 : 500).end("Error");
        }
        return;
      }
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(200, {
          ...headers,
          "Content-Length": data.length,
        });
        res.end(data);
      }
    });
    return true;
  }

  const stream = fs.createReadStream(filePath);
  stream.on("open", () => {
    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(200, headers);
      stream.pipe(res);
    } else {
      try {
        stream.destroy();
      } catch {}
    }
  });
  stream.on("error", (err) => {
    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(err.code === "ENOENT" ? 404 : 500).end("Error");
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
  res.on("close", () => {
    if (!res.writableFinished) {
      try {
        stream.destroy();
      } catch {}
    }
  });
  return true;
}

const GITHUB_REPO = "sayago2210diego-star/XUPER-HYDRA-PORT-CHROME";
const DESKTOP_MANIFEST_URLS = [
  ...(process.env.XUPER_DESKTOP_UPDATE_URL ? [process.env.XUPER_DESKTOP_UPDATE_URL] : []),
  `https://raw.githubusercontent.com/${GITHUB_REPO}/main/version.json`,
  `https://cdn.jsdelivr.net/gh/${GITHUB_REPO}@main/version.json`,
  `https://github.com/${GITHUB_REPO}/releases/latest/download/version.json`,
];

const desktopUpdateState = {
  active: false,
  state: "idle",
  percent: 0,
  message: "",
  subtext: "",
  error: "",
  targetVersion: "",
};

function parseSemVer(ver) {
  return String(ver || "")
    .replace(/^[^\d]*/, "")
    .split(".")
    .map((part) => {
      const n = parseInt(part, 10);
      return Number.isNaN(n) ? 0 : n;
    });
}

function compareSemVer(a, b) {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function getLocalAppVersion() {
  for (const rel of ["version.json", "package.json"]) {
    try {
      const raw = fs.readFileSync(path.join(rootDir, rel), "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version) return String(parsed.version);
    } catch {}
  }
  return "0.0.0";
}

function httpGetBuffer(urlStr, timeoutMs = 10000, redirects = 6) {
  return new Promise((resolve, reject) => {
    if (redirects < 0) return reject(new Error("Demasiadas redirecciones HTTP"));
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      return reject(err);
    }
    const client = parsed.protocol === "http:" ? http : https;
    const req = client.get(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "http:" ? 80 : 443),
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          "User-Agent": "HydraTV-for-Chrome-Updater/1.0",
          Accept: "application/json, text/plain, */*",
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          return httpGetBuffer(nextUrl, timeoutMs, redirects - 1).then(resolve, reject);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      try {
        req.destroy(new Error("Tiempo de espera agotado"));
      } catch {}
    });
  });
}

async function fetchDesktopManifest() {
  let lastError = null;
  for (const baseUrl of DESKTOP_MANIFEST_URLS) {
    const sep = baseUrl.includes("?") ? "&" : "?";
    const target = `${baseUrl}${sep}t=${Date.now()}`;
    try {
      const buf = await httpGetBuffer(target, 7000);
      const parsed = JSON.parse(buf.toString("utf8"));
      if (parsed && parsed.version) return parsed;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("No se pudo consultar el servidor de actualizaciones");
}

function buildDesktopDownloadUrls(manifest, latestVersion) {
  const candidates = [
    manifest && manifest.desktopZipUrl,
    latestVersion
      ? `https://github.com/${GITHUB_REPO}/releases/download/v${latestVersion}/HydraTV-Chrome-Setup.zip`
      : "",
    manifest && manifest.desktopFallbackZipUrl,
    latestVersion
      ? `https://github.com/${GITHUB_REPO}/archive/refs/tags/v${latestVersion}.zip`
      : "",
    `https://github.com/${GITHUB_REPO}/archive/refs/heads/main.zip`,
  ];
  const seen = new Set();
  const out = [];
  for (const item of candidates) {
    const clean = typeof item === "string" ? item.trim() : "";
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function downloadSingleZip(urlStr, destPath, onProgress, redirects = 8) {
  return new Promise((resolve, reject) => {
    if (redirects < 0) return reject(new Error("Demasiadas redirecciones descargando el ZIP"));
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      return reject(err);
    }
    const client = parsed.protocol === "http:" ? http : https;
    const req = client.get(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "http:" ? 80 : 443),
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          "User-Agent": "HydraTV-for-Chrome-Updater/1.0",
          Accept: "*/*",
        },
        timeout: 60000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          return downloadSingleZip(nextUrl, destPath, onProgress, redirects - 1).then(resolve, reject);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} al descargar paquete`));
        }
        const total = parseInt(res.headers["content-length"] || "0", 10) || 0;
        let received = 0;
        let lastPct = -1;
        const hash = crypto.createHash("sha256");
        try {
          if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        } catch {}
        const out = fs.createWriteStream(destPath);
        let settled = false;
        const done = (err, val) => {
          if (settled) return;
          settled = true;
          if (err) {
            try {
              out.destroy();
            } catch {}
            try {
              if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            } catch {}
            reject(err);
          } else {
            resolve(val);
          }
        };
        res.on("data", (chunk) => {
          received += chunk.length;
          hash.update(chunk);
          if (total > 0) {
            const pct = Math.min(99, Math.floor((received / total) * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              onProgress(pct, received, total);
            }
          } else {
            onProgress(-1, received, 0);
          }
        });
        res.on("error", (err) => done(err));
        out.on("error", (err) => done(err));
        out.on("finish", () => {
          out.close(() => {
            if (received < 4096) {
              return done(new Error("El paquete descargado está incompleto"));
            }
            try {
              const fd = fs.openSync(destPath, "r");
              const magic = Buffer.alloc(4);
              fs.readSync(fd, magic, 0, 4, 0);
              fs.closeSync(fd);
              if (magic[0] !== 0x50 || magic[1] !== 0x4b) {
                return done(new Error("El archivo descargado no es un ZIP válido"));
              }
            } catch (err) {
              return done(err);
            }
            done(null, { path: destPath, size: received, sha256: hash.digest("hex") });
          });
        });
        res.pipe(out);
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      try {
        req.destroy(new Error("Tiempo de espera agotado descargando el ZIP"));
      } catch {}
    });
  });
}

async function handleDesktopCheckUpdate(payload) {
  const currentVersion = String((payload && payload.currentVersion) || getLocalAppVersion() || "0.0.0");
  const manifest = await fetchDesktopManifest();
  const latestVersion = String(manifest.version || "0.0.0");
  const updateAvailable = compareSemVer(latestVersion, currentVersion) > 0;
  const urls = buildDesktopDownloadUrls(manifest, latestVersion);
  return {
    returnValue: true,
    platform: "desktop",
    canAutoUpdate: process.platform === "win32",
    updateAvailable,
    currentVersion,
    latestVersion,
    downloadUrl: urls[0] || "",
    fallbackUrls: urls.slice(1),
    sha256: String(manifest.desktopSha256 || ""),
    changelog: String(manifest.changelog || ""),
    releaseDate: String(manifest.releaseDate || ""),
  };
}

function handleDesktopApplyUpdate(payload) {
  if (process.platform !== "win32") {
    return {
      returnValue: false,
      errorText: "La actualización automática en un clic está disponible en Windows.",
    };
  }
  if (desktopUpdateState.active) {
    return { returnValue: true, started: true, ...desktopUpdateState };
  }

  const targetVersion = String((payload && payload.targetVersion) || "");
  const candidateUrls = [];
  if (payload && typeof payload.downloadUrl === "string" && payload.downloadUrl.trim()) {
    candidateUrls.push(payload.downloadUrl.trim());
  }
  if (payload && Array.isArray(payload.fallbackUrls)) {
    for (const u of payload.fallbackUrls) {
      if (typeof u === "string" && u.trim() && !candidateUrls.includes(u.trim())) {
        candidateUrls.push(u.trim());
      }
    }
  }
  if (!candidateUrls.length) {
    for (const u of buildDesktopDownloadUrls({}, targetVersion)) {
      candidateUrls.push(u);
    }
  }
  const expectedSha256 = String((payload && payload.sha256) || "").trim().toLowerCase();

  desktopUpdateState.active = true;
  desktopUpdateState.state = "downloading";
  desktopUpdateState.percent = 3;
  desktopUpdateState.message = "Conectando con GitHub...";
  desktopUpdateState.subtext = "No cierres el navegador; la pestaña se recargará sola al finalizar.";
  desktopUpdateState.error = "";
  desktopUpdateState.targetVersion = targetVersion;

  (async () => {
    const workDir = path.join(os.tmpdir(), `HydraTV-Update-${Date.now()}`);
    const zipPath = path.join(workDir, "update.zip");
    try {
      fs.mkdirSync(workDir, { recursive: true });
      let downloaded = null;
      let lastErr = null;
      for (const url of candidateUrls) {
        try {
          downloaded = await downloadSingleZip(url, zipPath, (pct, bytes) => {
            if (pct >= 0) {
              desktopUpdateState.percent = pct;
              desktopUpdateState.message = `Descargando actualización: ${pct}%`;
            } else {
              desktopUpdateState.percent = Math.min(90, desktopUpdateState.percent + 2);
              desktopUpdateState.message = `Descargando actualización (${(bytes / 1048576).toFixed(1)} MB)...`;
            }
          });
          if (downloaded) break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!downloaded) {
        throw lastErr || new Error("No se pudo descargar el paquete de actualización desde GitHub.");
      }

      if (expectedSha256 && downloaded.sha256.toLowerCase() !== expectedSha256) {
        throw new Error("La verificación SHA-256 del paquete descargado no coincide.");
      }

      const updaterSrc = path.join(rootDir, "tools", "apply-desktop-update.ps1");
      if (!fs.existsSync(updaterSrc)) {
        throw new Error("Falta el script apply-desktop-update.ps1 en la instalación actual.");
      }
      const updaterTmp = path.join(workDir, "apply-desktop-update.ps1");
      fs.copyFileSync(updaterSrc, updaterTmp);

      desktopUpdateState.state = "installing";
      desktopUpdateState.percent = 100;
      desktopUpdateState.message = "Instalando actualización y reiniciando servidor...";
      desktopUpdateState.subtext = "Esta ventana se recargará automáticamente en unos segundos.";

      // En Windows, spawn("powershell.exe", ..., { detached: true, windowsHide: true })
      // falla silenciosamente al cerrarse el proceso padre Node/CMD. Lanzar un .cmd
      // mediante `cmd.exe /c start "" /min` garantiza un proceso independiente real.
      const qCmd = (val) => `"${String(val || "").replace(/"/g, '""')}"`;
      const psCmdLine = [
        "powershell.exe",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        qCmd(updaterTmp),
        "-ZipPath",
        qCmd(zipPath),
        "-InstallDir",
        qCmd(rootDir),
        "-WorkDir",
        qCmd(workDir),
        "-ServerPid",
        String(process.pid),
        "-ServerPort",
        String(actualServerPort || PORT),
      ].join(" ");
      const runCmdPath = path.join(workDir, "run-update.cmd");
      fs.writeFileSync(
        runCmdPath,
        `@echo off\r\nstart "" /min ${psCmdLine}\r\nexit /b 0\r\n`,
        "utf8"
      );

      const child = spawn("cmd.exe", ["/c", "start", "", "/min", runCmdPath], {
        stdio: "ignore",
        windowsHide: true,
      });
      child.on("error", (spawnErr) => {
        try {
          fs.writeFileSync(
            path.join(localTmpDir, "last-update-spawn.log"),
            `[${new Date().toISOString()}] Error lanzando actualizador: ${spawnErr && spawnErr.message ? spawnErr.message : spawnErr}\n`,
            "utf8"
          );
        } catch {}
      });
      child.unref();

      setTimeout(() => {
        try {
          if (typeof server.closeAllConnections === "function") {
            server.closeAllConnections();
          }
          server.close(() => realProcessExit(0));
        } catch {}
        setTimeout(() => realProcessExit(0), 400);
      }, 1400);
    } catch (err) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {}
      desktopUpdateState.active = false;
      desktopUpdateState.state = "error";
      desktopUpdateState.percent = 0;
      desktopUpdateState.message = "No se pudo completar la actualización";
      desktopUpdateState.error = (err && err.message) || String(err);
    }
  })();

  return { returnValue: true, started: true, ...desktopUpdateState };
}

function readRequestBody(req, cb) {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    cb(chunks.length ? Buffer.concat(chunks).toString("utf8") : "");
  });
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    });
    res.end();
    return;
  }

  let urlObj;
  try {
    urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
  } catch {
    return sendJson(res, 400, { returnValue: false, errorText: "url invalida" });
  }

  const pathname = urlObj.pathname || "/";
  const methodName = pathname.replace(/^\/+/, "").replace(/\/+$/, "");

  if (methodName === "updateStatus") {
    return sendJson(res, 200, { returnValue: true, ...desktopUpdateState });
  }

  if (methodName === "checkUpdate") {
    readRequestBody(req, (bodyText) => {
      const payload = parsePayload(req, urlObj, bodyText);
      handleDesktopCheckUpdate(payload)
        .then((resp) => sendJson(res, 200, resp))
        .catch((err) =>
          sendJson(res, 200, {
            returnValue: false,
            errorText: (err && err.message) || String(err),
          })
        );
    });
    return;
  }

  if (methodName === "applyUpdate") {
    readRequestBody(req, (bodyText) => {
      const payload = parsePayload(req, urlObj, bodyText);
      sendJson(res, 200, handleDesktopApplyUpdate(payload));
    });
    return;
  }

  if (methodName && Object.prototype.hasOwnProperty.call(lunaHandlers, methodName)) {
    readRequestBody(req, (bodyText) => {
      const payload = parsePayload(req, urlObj, bodyText);
      const handler = lunaHandlers[methodName];
      let finished = false;
      const timer = setTimeout(() => {
        if (!finished) {
          finished = true;
          sendJson(res, 504, {
            returnValue: false,
            errorText: `el servicio no respondió a ${methodName} a tiempo`,
          });
        }
      }, 30000);

      const msg = {
        payload,
        isSubscription: false,
        subscribe() {},
        respond(resp) {
          if (finished) return;
          if (
            methodName === "resolve" &&
            desktopFfmpeg &&
            resp &&
            resp.returnValue !== false &&
            !resp.isRelay &&
            !payload._autoSmooth &&
            typeof lunaHandlers.resolveSmooth === "function" &&
            (/\.ts(?:[?#]|$)/i.test(resp.url || "") ||
              /video\/mp2t/i.test(resp.mime || "") ||
              /hevc|h\.?265/i.test(resp.codec || ""))
          ) {
            const smoothPayload = {
              ...payload,
              _autoSmooth: true,
              forceRelay: true,
              playbackMode: "smooth",
              container: "mp4",
            };
            const smoothMsg = {
              payload: smoothPayload,
              isSubscription: false,
              subscribe() {},
              respond(sResp) {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                if (sResp && sResp.returnValue !== false) {
                  sendJson(res, 200, adaptResponseForBrowser("resolveSmooth", sResp));
                } else {
                  sendJson(res, 200, adaptResponseForBrowser(methodName, resp));
                }
              },
            };
            try {
              lunaHandlers.resolveSmooth(smoothMsg);
              return;
            } catch {}
          }
          finished = true;
          clearTimeout(timer);
          const body =
            resp && typeof resp === "object"
              ? adaptResponseForBrowser(methodName, resp)
              : { returnValue: true, value: resp };
          sendJson(res, 200, body);
        },
      };

      try {
        handler(msg);
      } catch (err) {
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          sendJson(res, 500, {
            returnValue: false,
            errorText: (err && err.message) || String(err),
          });
        }
      }
    });
    return;
  }

  if (pathname.startsWith("/_relay/127.0.0.1:8787/")) {
    const relayPath = req.url.replace(/^\/_relay\/127\.0\.0\.1:8787/, "") || "/";
    forwardLocalHttp(req, res, 8787, relayPath, 0);
    return;
  }

  if (
    pathname.startsWith("/media/") ||
    pathname.startsWith("/hls/") ||
    pathname.startsWith("/sub/")
  ) {
    const proxyPort = getProxyPort();
    if (!proxyPort) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Media proxy not started");
      return;
    }
    forwardLocalHttp(req, res, proxyPort, req.url, proxyPort);
    return;
  }

  if (req.method === "GET" || req.method === "HEAD") {
    if (serveStatic(req, res, pathname, urlObj)) return;
  }

  sendJson(res, 404, {
    returnValue: false,
    errorText: `Not found: ${pathname}`,
  });
});

function findWindowsBrowserExe(preferEdge = false) {
  const chromeCandidates = [
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
    path.join(process.env.LocalAppData || "", "Google\\Chrome\\Application\\chrome.exe"),
  ];
  const edgeCandidates = [
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
    path.join(process.env.LocalAppData || "", "Microsoft\\Edge\\Application\\msedge.exe"),
  ];
  const ordered = preferEdge
    ? [...edgeCandidates, ...chromeCandidates]
    : [...chromeCandidates, ...edgeCandidates];
  const found = ordered.find((p) => p && fs.existsSync(p));
  if (found) return found;
  for (const binName of preferEdge ? ["msedge.exe", "chrome.exe"] : ["chrome.exe", "msedge.exe"]) {
    const res = spawnSync("where.exe", [binName], { encoding: "utf8" });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return first;
    }
  }
  return "";
}

function openInChrome(url) {
  if (process.platform === "win32") {
    const preferEdge = args.includes("--edge");
    const appMode = args.includes("--app");
    const browserExe = findWindowsBrowserExe(preferEdge);
    if (browserExe) {
      const label = /msedge\.exe$/i.test(browserExe) ? "Microsoft Edge" : "Google Chrome";
      console.log(` Abriendo en ${label}${appMode ? " (modo ventana)" : ""}...`);
      const launchArgs = appMode ? [`--app=${url}`] : [url];
      spawn(browserExe, launchArgs, { detached: true, stdio: "ignore" }).unref();
      return;
    }
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  spawn(cmd, [url], { detached: true, stdio: "ignore" }).unref();
}

// Bind the unified port BEFORE requiring index.js so `startHttpApi()` inside index.js
// does not steal or conflict with our Chrome server.
server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE" && !explicitPort) {
    const existingUrl = `http://${HOST}:${PORT}`;
    let settled = false;
    const fallbackListen = () => {
      if (settled) return;
      settled = true;
      console.warn(`[chrome-server] Puerto ${PORT} ocupado, buscando puerto libre...`);
      server.listen(0, HOST);
    };
    const probeReq = http.get(`${existingUrl}/ping`, { timeout: 1200 }, (probeRes) => {
      const chunks = [];
      probeRes.on("data", (c) => chunks.push(c));
      probeRes.on("end", () => {
        if (settled) return;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (parsed && parsed.returnValue) {
            settled = true;
            console.log(`[chrome-server] Hydra TV for Chrome ya esta ejecutandose en ${existingUrl}`);
            if (shouldOpenBrowser) openInChrome(existingUrl);
            setTimeout(() => realProcessExit(0), 400);
            return;
          }
        } catch {}
        fallbackListen();
      });
    });
    probeReq.on("error", fallbackListen);
    probeReq.on("timeout", () => {
      try { probeReq.destroy(); } catch {}
      fallbackListen();
    });
    return;
  }
  console.error("[chrome-server] Error al iniciar servidor:", err && err.message ? err.message : err);
  realProcessExit(1);
});

server.listen(PORT, HOST, () => {
  const actualPort = server.address().port;
  actualServerPort = actualPort;
  const appUrl = `http://${HOST}:${actualPort}`;
  require(path.join(svcDir, "index.js"));
  console.log("");
  console.log("==============================================================");
  console.log(` Hydra TV for Chrome Local Server listo en: ${appUrl}`);
  console.log(` Metodos del servicio cargados: ${Object.keys(lunaHandlers).length}`);
  console.log(
    ` FFmpeg escritorio (Modo Fluido): ${
      desktopFfmpeg ? desktopFfmpeg : "no detectado (Modo Normal + hls.js activo)"
    }`
  );
  console.log("==============================================================");
  console.log("");
  if (shouldOpenBrowser) {
    openInChrome(appUrl);
  }
});
