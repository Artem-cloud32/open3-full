
import express from "express";
import dotenv from "dotenv";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

dotenv.config();

const { Pool } = pg;
const root = path.dirname(fileURLToPath(import.meta.url));
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const PORT = Number(process.env.PORT || 3000);

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL не налаштовано!");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

const app = express();
app.use(express.json());
app.use(express.static(root));

const skins = [
  {id:"cyan",name:"CYAN",price:0,color:"#36dcff"},
  {id:"purple",name:"PURPLE",price:500,color:"#a77bff"},
  {id:"red",name:"RED",price:1000,color:"#ff5878"},
  {id:"toxic",name:"TOXIC",price:1500,color:"#9cff57"},
  {id:"gold",name:"GOLD",price:2500,color:"#ffd45e"},
  {id:"holo",name:"HOLO",price:5000,color:"#62ffe1"}
];

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      username TEXT DEFAULT '',
      coins INTEGER NOT NULL DEFAULT 100,
      points INTEGER NOT NULL DEFAULT 0,
      total_rounds INTEGER NOT NULL DEFAULT 0,
      total_hits INTEGER NOT NULL DEFAULT 0,
      extra_tries INTEGER NOT NULL DEFAULT 0,
      next_free_at BIGINT NOT NULL DEFAULT 0,
      equipped_skin TEXT NOT NULL DEFAULT 'cyan',
      owned_skins JSONB NOT NULL DEFAULT '["cyan"]'::jsonb,
      created_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rounds (
      id UUID PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      targets JSONB NOT NULL,
      created_at BIGINT NOT NULL,
      finished BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS payments (
      id BIGSERIAL PRIMARY KEY,
      payload TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending',
      created_at BIGINT NOT NULL
    );
  `);

  console.log("PostgreSQL підключено!");
}

function verifyInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;

  params.delete("hash");

  const check = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const secret = crypto
    .createHmac("sha256", "WebAppData")
    .update(BOT_TOKEN)
    .digest();

  const calculated = crypto
    .createHmac("sha256", secret)
    .update(check)
    .digest("hex");

  const a = Buffer.from(calculated, "hex");
  const b = Buffer.from(hash, "hex");

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  const authDate = Number(params.get("auth_date") || 0);

  if (!authDate || Date.now() / 1000 - authDate > 86400) {
    return null;
  }

  try {
    return JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
}

function getIdentity(req) {
  const initData = req.get("x-telegram-init-data") || "";
  const telegramUser = verifyInitData(initData);

  if (telegramUser?.id) {
    return {
      id: String(telegramUser.id),
      name: telegramUser.first_name || "Гравець",
      username: telegramUser.username || ""
    };
  }

  if (process.env.NODE_ENV === "production") return null;

  return {
    id: "local-demo",
    name: "Гравець",
    username: "demo"
  };
}

async function auth(req, res, next) {
  try {
    const identity = getIdentity(req);

    if (!identity) {
      return res.status(401).json({
        error: "Відкрий гру через Telegram."
      });
    }

    const result = await pool.query(
      `INSERT INTO users (id, name, username, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE
       SET name = EXCLUDED.name,
           username = EXCLUDED.username
       RETURNING *`,
      [identity.id, identity.name, identity.username, Date.now()]
    );

    const row = result.rows[0];

    req.user = {
      id: row.id,
      name: row.name,
      username: row.username,
      coins: row.coins,
      points: row.points,
      totalRounds: row.total_rounds,
      totalHits: row.total_hits,
      extraTries: row.extra_tries,
      nextFreeAt: Number(row.next_free_at),
      equippedSkin: row.equipped_skin,
      ownedSkins: row.owned_skins
    };

    next();
  } catch (error) {
    console.error("Auth error:", error);
    res.status(500).json({ error: "Помилка бази даних." });
  }
}

app.get("/api/profile", auth, async (req, res) => {
  const u = req.user;

  res.json({
    id: u.id,
    name: u.name,
    username: u.username,
    coins: u.coins,
    points: u.points,
    totalRounds: u.totalRounds,
    totalHits: u.totalHits,
    extraTries: u.extraTries,
    nextFreeAt: u.nextFreeAt,
    equippedSkin: u.equippedSkin,
    ownedSkins: u.ownedSkins,
    skins
  });
});

app.post("/api/round/start", auth, async (req, res) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      "SELECT * FROM users WHERE id = $1 FOR UPDATE",
      [req.user.id]
    );

    const u = result.rows[0];
    const now = Date.now();
    const freeAvailable = now >= Number(u.next_free_at);

    if (!freeAvailable && u.extra_tries <= 0) {
      await client.query("ROLLBACK");
      return res.status(429).json({
        error: "Безкоштовна спроба буде доступна пізніше.",
        nextFreeAt: Number(u.next_free_at)
      });
    }

    if (freeAvailable) {
      await client.query(
        "UPDATE users SET next_free_at = $1 WHERE id = $2",
        [now + 60 * 60 * 1000, u.id]
      );
    } else {
      await client.query(
        "UPDATE users SET extra_tries = extra_tries - 1 WHERE id = $1",
        [u.id]
      );
    }

    const targets = [];

    while (targets.length < 3) {
      const n = Math.floor(Math.random() * 9);
      if (!targets.includes(n)) targets.push(n);
    }

    const id = crypto.randomUUID();

    await client.query(
      `INSERT INTO rounds (id, user_id, targets, created_at)
       VALUES ($1, $2, $3, $4)`,
      [id, u.id, JSON.stringify(targets), now]
    );

    await client.query("COMMIT");
    res.json({ roundId: id });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({ error: "Не вдалося почати гру." });
  } finally {
    client.release();
  }
});

app.post("/api/round/finish", auth, async (req, res) => {
  const { roundId, choices } = req.body || {};

  if (
    !Array.isArray(choices) ||
    choices.length !== 3 ||
    new Set(choices).size !== 3 ||
    choices.some(n => !Number.isInteger(n) || n < 0 || n > 8)
  ) {
    return res.status(400).json({
      error: "Обери рівно три різні клітинки."
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `UPDATE rounds
       SET finished = TRUE
       WHERE id = $1 AND user_id = $2 AND finished = FALSE
       RETURNING targets`,
      [roundId, req.user.id]
    );

    if (!result.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: "Раунд не знайдено або вже завершено."
      });
    }

    const targets = result.rows[0].targets;
    const hits = choices.filter(n => targets.includes(n)).length;
    const reward = [0, 10, 20, 30][hits];

    const updated = await client.query(
      `UPDATE users
       SET coins = coins + $1,
           points = points + $2,
           total_rounds = total_rounds + 1,
           total_hits = total_hits + $2
       WHERE id = $3
       RETURNING coins, points`,
      [reward, hits, req.user.id]
    );

    await client.query("COMMIT");

    res.json({
      hits,
      reward,
      targets,
      coins: updated.rows[0].coins,
      points: updated.rows[0].points
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({ error: "Не вдалося завершити раунд." });
  } finally {
    client.release();
  }
});

app.post("/api/skin/equip", auth, async (req, res) => {
  const { skinId } = req.body || {};

  const result = await pool.query(
    `UPDATE users
     SET equipped_skin = $1
     WHERE id = $2 AND owned_skins ? $1
     RETURNING id`,
    [skinId, req.user.id]
  );

  if (!result.rowCount) {
    return res.status(400).json({
      error: "Цей скін ще не придбано."
    });
  }

  res.json({ ok: true });
});

app.post("/api/skin/buy", auth, async (req, res) => {
  const skin = skins.find(s => s.id === (req.body || {}).skinId);

  if (!skin) {
    return res.status(404).json({ error: "Скін не знайдено." });
  }

  const result = await pool.query(
    `UPDATE users
     SET coins = coins - $1,
         owned_skins = owned_skins || jsonb_build_array($2::text),
         equipped_skin = $2
     WHERE id = $3
       AND coins >= $1
       AND NOT (owned_skins ? $2)
     RETURNING coins, owned_skins, equipped_skin`,
    [skin.price, skin.id, req.user.id]
  );

  if (!result.rowCount) {
    return res.status(400).json({
      error: "Недостатньо монет або скін уже придбано."
    });
  }

  res.json({
    ok: true,
    coins: result.rows[0].coins,
    ownedSkins: result.rows[0].owned_skins,
    equippedSkin: result.rows[0].equipped_skin
  });
});

app.get("/api/leaderboard", auth, async (_req, res) => {
  const result = await pool.query(
    `SELECT name, points, coins
     FROM users
     ORDER BY points DESC, coins DESC
     LIMIT 20`
  );

  res.json(
    result.rows.map((u, i) => ({
      rank: i + 1,
      name: u.name,
      points: u.points,
      coins: u.coins
    }))
  );
});

app.post("/api/stars/invoice", auth, async (req, res) => {
  if (!BOT_TOKEN) {
    return res.status(503).json({
      error: "Спочатку налаштуй BOT_TOKEN."
    });
  }

  const payload = `open3_extra_${req.user.id}_${crypto.randomUUID()}`;

  const body = {
    title: "5 додаткових спроб",
    description: "П'ять додаткових раундів OPEN 3",
    payload,
    currency: "XTR",
    prices: [{ label: "5 спроб", amount: 25 }]
  };

  try {
    const r = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/createInvoiceLink`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      }
    );

    const j = await r.json();

    if (!j.ok) throw new Error(j.description || "Telegram API error");

    await pool.query(
      `INSERT INTO payments (payload, user_id, status, created_at)
       VALUES ($1, $2, 'pending', $3)`,
      [payload, req.user.id, Date.now()]
    );

    res.json({ url: j.result });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: "Не вдалося створити платіж." });
  }
});

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({
      ok: true,
      app: "OPEN 3",
      database: "connected"
    });
  } catch (error) {
    console.error(error);
    res.status(503).json({
      ok: false,
      database: "disconnected"
    });
  }
});

async function startServer() {
  try {
    await initDatabase();

    app.listen(PORT, () => {
      console.log(`OPEN 3 запущено на порті ${PORT}`);
    });
  } catch (error) {
    console.error("Помилка запуску:", error);
    process.exit(1);
  }
}

startServer();
