import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const { Pool } = pg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(__dirname, "public");

// Carrega variáveis de .env ou .env.development se existirem (zero dependências)
function loadEnvFiles() {
  const candidates = [".env", ".env.development"];
  for (const file of candidates) {
    const fullPath = path.join(REPO_ROOT, file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, "utf-8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

loadEnvFiles();

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    `postgresql://${process.env.PGUSER || process.env.POSTGRES_USER || "postgres"}:${
      process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD || "postgres"
    }@${process.env.PGHOST || process.env.POSTGRES_HOST || "localhost"}:${
      process.env.PGPORT || process.env.POSTGRES_PORT || 5432
    }/${process.env.PGDATABASE || process.env.POSTGRES_DB || "postgres"}`,
  max: 60,
  idleTimeoutMillis: 30000,
});

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

async function findManifestFiles(dir) {
  const results = [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === "playground"
    ) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await findManifestFiles(fullPath)));
    } else if (entry.isFile() && entry.name === "lab.manifest.js") {
      results.push(fullPath);
    }
  }
  return results;
}

async function loadLabs() {
  const files = await findManifestFiles(REPO_ROOT);
  files.sort();
  const labs = new Map();

  for (const filePath of files) {
    const fileUrl = `${pathToFileURL(filePath).href}?t=${Date.now()}`;
    const mod = await import(fileUrl);
    const manifest = mod.default;
    if (!manifest || !manifest.id || (typeof manifest.run !== "function" && !manifest.browserFiles?.includes("index.js"))) {
      console.warn(`[playground] Manifesto inválido ignorado: ${filePath}`);
      continue;
    }
    labs.set(manifest.id, {
      ...manifest,
      relativePath: path.relative(REPO_ROOT, path.dirname(filePath)),
    });
  }
  return labs;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        reject(new Error("Payload excedeu 1MB"));
      }
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error("JSON inválido no corpo da requisição"));
      }
    });
    req.on("error", reject);
  });
}

function sanitizeParams(inputs = [], rawParams = {}) {
  const clean = {};
  for (const field of inputs) {
    const raw =
      rawParams[field.name] !== undefined
        ? rawParams[field.name]
        : field.default;
    if (field.type === "number") {
      let num = Number(raw);
      if (Number.isNaN(num)) num = Number(field.default ?? 0);
      if (typeof field.min === "number") num = Math.max(field.min, num);
      if (typeof field.max === "number") num = Math.min(field.max, num);
      clean[field.name] = num;
    } else if (field.type === "boolean") {
      clean[field.name] = Boolean(raw);
    } else {
      clean[field.name] = String(raw ?? "");
    }
  }
  return clean;
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(
    req.url || "/",
    `http://${req.headers.host || "localhost"}`,
  );
  const pathname = parsedUrl.pathname;

  try {
    // API: Listar laboratórios disponíveis
    if (req.method === "GET" && pathname === "/api/labs") {
      const labs = await loadLabs();
      const serialized = Array.from(labs.values()).map(
        ({ run, ...meta }) => meta,
      );
      return sendJson(res, 200, { labs: serialized });
    }

    // Cada laboratório publica somente os arquivos declarados no manifesto.
    const asset = pathname.match(/^\/labs\/([\w-]+)\/([\w-]+\.(?:js|css))$/);
    if (req.method === "GET" && asset) {
      const [, id, file] = asset;
      const lab = (await loadLabs()).get(id);
      if (!lab?.browserFiles?.includes(file)) {
        return sendJson(res, 404, { error: "Arquivo não encontrado" });
      }
      const content = await fsp.readFile(path.join(REPO_ROOT, lab.relativePath, file));
      res.writeHead(200, { "Content-Type": MIME_TYPES[path.extname(file)] });
      return res.end(content);
    }

    // API: Healthcheck do PostgreSQL
    if (req.method === "GET" && pathname === "/api/health") {
      const { rows } = await pool.query("SELECT version() AS pg_version");
      return sendJson(res, 200, { ok: true, postgres: rows[0]?.pg_version });
    }

    // API: Executar um laboratório
    const runMatch = pathname.match(/^\/api\/labs\/([^/]+)\/run$/);
    if (req.method === "POST" && runMatch) {
      const labId = decodeURIComponent(runMatch[1]);
      const labs = await loadLabs();
      const lab = labs.get(labId);
      if (!lab) {
        return sendJson(res, 404, {
          error: `Laboratório '${labId}' não encontrado.`,
        });
      }

      if (!lab.run) {
        return sendJson(res, 405, { error: "Este laboratório roda no navegador." });
      }
      const rawParams = await readJsonBody(req);
      const params = sanitizeParams(lab.inputs, rawParams);
      const result = await lab.run(params, { pool });
      return sendJson(res, 200, { labId, params, result });
    }

    // Arquivos estáticos do frontend único
    let safePath = pathname === "/" ? "/index.html" : pathname;
    const resolvedFile = path.normalize(path.join(PUBLIC_DIR, safePath));
    if (!resolvedFile.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end("Forbidden");
    }

    if (fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile()) {
      const ext = path.extname(resolvedFile);
      const mime = MIME_TYPES[ext] || "application/octet-stream";
      const content = await fsp.readFile(resolvedFile);
      res.writeHead(200, { "Content-Type": mime });
      return res.end(content);
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  } catch (err) {
    if (err.statusCode === 400) return sendJson(res, 400, { error: err.message });
    console.error("[playground] Erro:", err);
    sendJson(res, 500, {
      error:
        err instanceof Error
          ? err.message
          : "Erro interno no servidor do playground",
    });
  }
});

const PORT = Number(process.env.PLAYGROUND_PORT || 3000);
server.listen(PORT, () => {
  console.log(
    `\n🚀 imdanielreis.dev: Systems & AI Architecture Playground rodando em http://localhost:${PORT}`,
  );
});
