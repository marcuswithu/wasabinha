// API do painel da Wasabi.
// GET    /api/wasabi         -> perfil + registro de remedios
// POST   /api/wasabi         -> adiciona uma dose ao registro
// DELETE /api/wasabi?id=...  -> remove uma dose
// Todas as rotas exigem o PIN no cabecalho x-pin (variavel de ambiente APP_PIN).

const crypto = require("crypto");
const { get, put, BlobPreconditionFailedError } = require("@vercel/blob");
const profile = require("../data/wasabi.json");

const LOG_PATH = "wasabi/log.json";
const MAX_ENTRIES = 3000;
const PEOPLE = ["Marcus", "Alyne", "Outro"];

function sha(value) {
  return crypto.createHash("sha256").update(String(value)).digest();
}

function pinOk(req) {
  const expected = process.env.APP_PIN;
  if (!expected) return null; // nao configurado
  const given = req.headers["x-pin"] || "";
  return crypto.timingSafeEqual(sha(given), sha(expected));
}

async function readLog() {
  const result = await get(LOG_PATH, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200) return { entries: [], etag: null };
  const text = await new Response(result.stream).text();
  let entries = [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) entries = parsed;
  } catch (_) {
    entries = [];
  }
  return { entries, etag: result.blob.etag };
}

async function writeLog(entries, etag) {
  const options = {
    access: "private",
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
  };
  if (etag) options.ifMatch = etag;
  await put(LOG_PATH, JSON.stringify(entries), options);
}

// Le, altera e grava, repetindo se outra pessoa gravou ao mesmo tempo.
async function mutate(change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { entries, etag } = await readLog();
    const next = change(entries.slice());
    try {
      await writeLog(next, etag);
      return next;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError && attempt < 3) continue;
      throw error;
    }
  }
  throw new Error("Nao foi possivel gravar");
}

function clean(text, max) {
  return String(text == null ? "" : text).trim().slice(0, max);
}

function validateEntry(body) {
  const remedy = clean(body && body.remedy, 60);
  if (!remedy) return { error: "Informe o remédio." };

  const when = new Date(body && body.ts);
  if (Number.isNaN(when.getTime())) return { error: "Data inválida." };
  const now = Date.now();
  if (when.getTime() > now + 24 * 3600 * 1000) return { error: "A data está no futuro." };
  if (when.getUTCFullYear() < 2020) return { error: "Data muito antiga." };

  const by = clean(body && body.by, 30);
  return {
    entry: {
      id: crypto.randomUUID(),
      ts: when.toISOString(),
      remedy,
      dose: clean(body && body.dose, 40),
      by: PEOPLE.includes(by) ? by : by || "Outro",
      note: clean(body && body.note, 200),
      createdAt: new Date(now).toISOString(),
    },
  };
}

function byDateDesc(a, b) {
  return new Date(b.ts).getTime() - new Date(a.ts).getTime();
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const ok = pinOk(req);
  if (ok === null) return res.status(500).json({ error: "PIN não configurado no servidor." });
  if (!ok) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return res.status(401).json({ error: "PIN incorreto." });
  }

  try {
    if (req.method === "GET") {
      const { entries } = await readLog();
      return res.status(200).json({ profile, log: entries.sort(byDateDesc) });
    }

    if (req.method === "POST") {
      const { entry, error } = validateEntry(req.body);
      if (error) return res.status(400).json({ error });
      const next = await mutate((list) => {
        list.push(entry);
        return list.sort(byDateDesc).slice(0, MAX_ENTRIES);
      });
      return res.status(201).json({ entry, log: next });
    }

    if (req.method === "DELETE") {
      const id = clean(req.query && req.query.id, 80);
      if (!id) return res.status(400).json({ error: "Informe o id." });
      const next = await mutate((list) => list.filter((item) => item.id !== id));
      return res.status(200).json({ log: next });
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Método não permitido." });
  } catch (error) {
    console.error("wasabi api error", error && error.message);
    return res.status(500).json({ error: "Erro ao acessar o registro. Tente de novo." });
  }
};
