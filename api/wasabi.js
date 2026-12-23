// API do painel da Wasabi.
// GET    /api/wasabi                      -> tudo (perfil, doses, banhos, despesas, estoque)
// POST   /api/wasabi?tipo=dose|banho|despesa|compra
// DELETE /api/wasabi?tipo=...&id=...
// Todas as rotas exigem o PIN no cabecalho x-pin (variavel de ambiente APP_PIN).

const crypto = require("crypto");
const { get, head, put, BlobPreconditionFailedError, BlobNotFoundError } = require("@vercel/blob");
const profile = require("../data/wasabi.json");

const LOG_PATH = "wasabi/log.json";
const EXTRA_PATH = "wasabi/extra.json";
const PEOPLE = ["Marcus", "Alyne", "Outro"];
const CATEGORIAS = ["Remédio", "Banho extra", "Plano", "Ração", "Consulta", "Exame", "Outro"];

// Dados iniciais (usados so quando o arquivo ainda nao existe no Blob).
function seedExtra() {
  return {
    banhos: [
      { id: "seed-b1", date: "2026-09-04", local: "Petlove", valor: 0, nota: "" },
      { id: "seed-b2", date: "2026-10-09", local: "Petlove", valor: 0, nota: "" },
      { id: "seed-b3", date: "2026-11-07", local: "Petlove", valor: 0, nota: "" },
      { id: "seed-b4", date: "2026-11-08", local: "Cobasi", valor: 62, nota: "Emergência, depois de vômito" },
      { id: "seed-b5", date: "2026-12-06", local: "Cobasi", valor: 80, nota: "Com escovação de dentes (primeira vez, ainda não sabemos se vamos repetir)" },
    ],
    despesas: [
      { id: "seed-d1", date: "2026-08-29", categoria: "Plano", desc: "Assinatura anual Petlove", valor: 383.76 },
    ],
    compras: [
      { id: "seed-c1", date: "2026-07-19", comprimidos: 40, valor: 33.92, nota: "4 caixas com 10 comprimidos de prednisolona 20 mg", createdAt: "2026-07-19T12:00:00.000Z" },
    ],
    estoque: { baseSaldo: 18.5, baseTs: "2026-12-06T22:50:00.000Z" },
  };
}

function sha(value) {
  return crypto.createHash("sha256").update(String(value)).digest();
}

function pinOk(req) {
  const expected = process.env.APP_PIN;
  if (!expected) return null;
  const given = req.headers["x-pin"] || "";
  return crypto.timingSafeEqual(sha(given), sha(expected));
}

async function readStore(path, fallback) {
  // O etag vem de head() (mesma fonte que o put confere); o conteudo vem de get().
  let etag = null;
  try {
    const meta = await head(path);
    etag = meta && meta.etag ? meta.etag : null;
  } catch (error) {
    if (!(error instanceof BlobNotFoundError)) throw error;
    return { data: fallback(), etag: null };
  }
  const result = await get(path, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200) return { data: fallback(), etag: null };
  const text = await new Response(result.stream).text();
  try {
    return { data: JSON.parse(text), etag };
  } catch (_) {
    return { data: fallback(), etag };
  }
}

async function mutate(path, fallback, change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, etag } = await readStore(path, fallback);
    const next = change(data);
    const options = { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: true };
    // Na ultima tentativa grava sem conferir versao (uso familiar, colisao improvavel).
    if (etag && attempt < 3) options.ifMatch = etag;
    try {
      await put(path, JSON.stringify(next), options);
      return next;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError && attempt < 3) continue;
      console.error("blob write failed", error && error.name, error && error.message);
      throw error;
    }
  }
  throw new Error("Nao foi possivel gravar");
}

const emptyLog = () => [];

function clean(text, max) {
  return String(text == null ? "" : text).trim().slice(0, max);
}

function validDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text))) return null;
  const d = new Date(text + "T12:00:00Z");
  if (Number.isNaN(d.getTime())) return null;
  if (d.getUTCFullYear() < 2020) return null;
  if (d.getTime() > Date.now() + 2 * 24 * 3600 * 1000) return null;
  return String(text);
}

function money(value, allowZero) {
  const n = Number(String(value == null ? "" : value).replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 100000) return null;
  if (!allowZero && n === 0) return null;
  return Math.round(n * 100) / 100;
}

function validateDose(body) {
  const remedy = clean(body && body.remedy, 60);
  if (!remedy) return { error: "Informe o remédio." };
  const when = new Date(body && body.ts);
  if (Number.isNaN(when.getTime())) return { error: "Data inválida." };
  const now = Date.now();
  if (when.getTime() > now + 24 * 3600 * 1000) return { error: "A data está no futuro." };
  if (when.getUTCFullYear() < 2020) return { error: "Data muito antiga." };
  const comp = Number(String(body && body.comp != null ? body.comp : 0).replace(",", "."));
  if (!Number.isFinite(comp) || comp < 0 || comp > 10) return { error: "Comprimidos inválidos." };
  const by = clean(body && body.by, 30);
  return {
    entry: {
      id: crypto.randomUUID(),
      ts: when.toISOString(),
      remedy,
      dose: clean(body && body.dose, 40),
      comp,
      by: by || "Outro",
      note: clean(body && body.note, 200),
      createdAt: new Date(now).toISOString(),
    },
  };
}

function validateBanho(body) {
  const date = validDate(body && body.date);
  if (!date) return { error: "Data inválida." };
  const local = clean(body && body.local, 30);
  if (!local) return { error: "Informe onde foi o banho." };
  const valor = money(body && body.valor == null || body.valor === "" ? 0 : body.valor, true);
  if (valor == null) return { error: "Valor inválido." };
  return { entry: { id: crypto.randomUUID(), date, local, valor, nota: clean(body.nota, 200) } };
}

function validateDespesa(body) {
  const date = validDate(body && body.date);
  if (!date) return { error: "Data inválida." };
  const categoria = CATEGORIAS.includes(body.categoria) ? body.categoria : "Outro";
  const desc = clean(body.desc, 80);
  if (!desc) return { error: "Informe a descrição." };
  const valor = money(body.valor, false);
  if (valor == null) return { error: "Valor inválido." };
  return { entry: { id: crypto.randomUUID(), date, categoria, desc, valor } };
}

function validateCompra(body) {
  const date = validDate(body && body.date);
  if (!date) return { error: "Data inválida." };
  const comprimidos = Number(String(body.comprimidos).replace(",", "."));
  if (!Number.isFinite(comprimidos) || comprimidos <= 0 || comprimidos > 1000) return { error: "Quantidade inválida." };
  const valor = money(body.valor == null || body.valor === "" ? 0 : body.valor, true);
  if (valor == null) return { error: "Valor inválido." };
  return {
    entry: { id: crypto.randomUUID(), date, comprimidos, valor, nota: clean(body.nota, 200), createdAt: new Date().toISOString() },
  };
}

function saldo(extra, doses) {
  const base = new Date(extra.estoque.baseTs).getTime();
  const added = extra.compras
    .filter((c) => new Date(c.createdAt).getTime() > base)
    .reduce((sum, c) => sum + c.comprimidos, 0);
  const used = doses
    .filter((d) => new Date(d.ts).getTime() > base)
    .reduce((sum, d) => sum + (d.comp || 0), 0);
  return Math.round((extra.estoque.baseSaldo + added - used) * 100) / 100;
}

const byTsDesc = (a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime();
const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);

async function snapshot() {
  const [{ data: log }, { data: extra }] = await Promise.all([
    readStore(LOG_PATH, emptyLog),
    readStore(EXTRA_PATH, seedExtra),
  ]);
  const doses = log.slice().sort(byTsDesc);
  return {
    profile,
    log: doses,
    banhos: extra.banhos.slice().sort(byDateDesc),
    despesas: extra.despesas.slice().sort(byDateDesc),
    compras: extra.compras.slice().sort(byDateDesc),
    saldoComprimidos: saldo(extra, doses),
  };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const ok = pinOk(req);
  if (ok === null) return res.status(500).json({ error: "PIN não configurado no servidor." });
  if (!ok) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return res.status(401).json({ error: "PIN incorreto." });
  }

  const tipo = clean(req.query && req.query.tipo, 20) || "dose";

  try {
    if (req.method === "GET") {
      return res.status(200).json(await snapshot());
    }

    if (req.method === "POST") {
      const body = req.body || {};
      if (tipo === "dose") {
        const { entry, error } = validateDose(body);
        if (error) return res.status(400).json({ error });
        await mutate(LOG_PATH, emptyLog, (list) => { list.push(entry); return list.slice(-3000); });
      } else if (tipo === "ajuste") {
        const n = Number(String(body.saldo).replace(",", "."));
        if (!Number.isFinite(n) || n < 0 || n > 1000) return res.status(400).json({ error: "Saldo inválido." });
        await mutate(EXTRA_PATH, seedExtra, (extra) => {
          extra.estoque = { baseSaldo: Math.round(n * 100) / 100, baseTs: new Date().toISOString() };
          return extra;
        });
      } else {
        const map = {
          banho: ["banhos", validateBanho],
          despesa: ["despesas", validateDespesa],
          compra: ["compras", validateCompra],
        };
        if (!map[tipo]) return res.status(400).json({ error: "Tipo inválido." });
        const { entry, error } = map[tipo][1](body);
        if (error) return res.status(400).json({ error });
        await mutate(EXTRA_PATH, seedExtra, (extra) => { extra[map[tipo][0]].push(entry); return extra; });
      }
      return res.status(201).json(await snapshot());
    }

    if (req.method === "DELETE") {
      const id = clean(req.query && req.query.id, 80);
      if (!id) return res.status(400).json({ error: "Informe o id." });
      if (tipo === "dose") {
        await mutate(LOG_PATH, emptyLog, (list) => list.filter((item) => item.id !== id));
      } else {
        const keys = { banho: "banhos", despesa: "despesas", compra: "compras" };
        if (!keys[tipo]) return res.status(400).json({ error: "Tipo inválido." });
        await mutate(EXTRA_PATH, seedExtra, (extra) => {
          extra[keys[tipo]] = extra[keys[tipo]].filter((item) => item.id !== id);
          return extra;
        });
      }
      return res.status(200).json(await snapshot());
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Método não permitido." });
  } catch (error) {
    console.error("wasabi api error", error && error.message);
    return res.status(500).json({ error: "Erro ao acessar o registro. Tente de novo." });
  }
};
