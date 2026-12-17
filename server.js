// LocalBoost : serveur Express (API + pages statiques).
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { one, all, run } from "./lib/db.js";
import {
  hashPassword, checkPassword, createSession, destroySession,
  loadUser, requireUser, publicUser, isPlanActive,
} from "./lib/auth.js";
import { runAudit } from "./lib/audit.js";
import * as ai from "./lib/ai.js";
import { PLANS, TRIAL_DAYS, YEARLY_DISCOUNT, planLimits, priceFor, stripe, createCheckout } from "./lib/billing.js";
import { renderReport } from "./lib/report.js";
import { startScheduler } from "./lib/scheduler.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 4300);
const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`;

app.disable("x-powered-by");
app.set("trust proxy", 1);

// Webhook Stripe : corps brut, avant express.json().
app.post("/api/billing/webhook", express.raw({ type: "application/json" }), (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(400).end();
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).send("Signature invalide");
  }
  const obj = event.data.object;
  if (event.type === "checkout.session.completed" && obj.metadata?.user_id) {
    run("UPDATE users SET plan = ?, stripe_customer_id = ? WHERE id = ?", obj.metadata.plan, obj.customer, Number(obj.metadata.user_id));
  }
  if (event.type === "customer.subscription.deleted" && obj.metadata?.user_id) {
    run("UPDATE users SET plan = 'expire' WHERE id = ?", Number(obj.metadata.user_id));
  }
  res.json({ received: true });
});

app.use(express.json({ limit: "200kb" }));
app.use(loadUser);
app.use((_req, res, next) => {
  res.set({
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "SAMEORIGIN",
  });
  next();
});

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    const status = e instanceof ai.AiError ? 503 : e.status || 400;
    if (!(e instanceof ai.AiError) && status >= 500) console.error(e);
    res.status(status).json({ error: e.message || "Erreur inattendue." });
  });

const fail = (status, message) => Object.assign(new Error(message), { status });

// Limiteur simple en mémoire (par IP et par clé).
const hits = new Map();
function limit(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) throw fail(429, "Trop de demandes, réessayez un peu plus tard.");
  arr.push(now);
  hits.set(key, arr);
}

app.get("/health", (_req, res) => res.json({ ok: true }));

// ---------- Public ----------
app.get("/api/plans", (_req, res) => {
  res.json({
    trialDays: TRIAL_DAYS,
    yearlyDiscount: YEARLY_DISCOUNT,
    plans: Object.entries(PLANS).map(([id, p]) => ({
      id, ...p, yearly: priceFor(id, "annuel"), yearlyPerMonth: Math.round(priceFor(id, "annuel") / 12),
    })),
    stripe: !!stripe,
  });
});

app.post("/api/audit/public", wrap(async (req, res) => {
  limit("audit:" + req.ip, 8, 3600e3);
  const { url, city, activity, email } = req.body || {};
  if (!city || !activity) throw fail(400, "Indiquez votre ville et votre activité.");
  const result = await runAudit(url, { city, activity });
  run("INSERT INTO leads (url, email, score) VALUES (?, ?, ?)", result.url, email || null, result.score);
  res.json(result);
}));

// ---------- Auth ----------
app.post("/api/auth/signup", wrap(async (req, res) => {
  limit("signup:" + req.ip, 10, 3600e3);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, "Email invalide.");
  if (password.length < 8) throw fail(400, "Mot de passe : 8 caractères minimum.");
  if (one("SELECT id FROM users WHERE email = ?", email)) throw fail(409, "Un compte existe déjà avec cet email.");
  const trial = new Date(Date.now() + TRIAL_DAYS * 864e5).toISOString();
  const r = run(
    "INSERT INTO users (email, name, password_hash, plan, trial_ends_at) VALUES (?, ?, ?, 'essai', ?)",
    email, String(req.body?.name || "").slice(0, 80), hashPassword(password), trial,
  );
  createSession(res, Number(r.lastInsertRowid));
  res.json({ user: publicUser(one("SELECT * FROM users WHERE id = ?", Number(r.lastInsertRowid))) });
}));

app.post("/api/auth/login", wrap(async (req, res) => {
  limit("login:" + req.ip, 20, 900e3);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const u = one("SELECT * FROM users WHERE email = ?", email);
  if (!u || !checkPassword(String(req.body?.password || ""), u.password_hash)) throw fail(401, "Email ou mot de passe incorrect.");
  createSession(res, u.id);
  res.json({ user: publicUser(u) });
}));

app.post("/api/auth/logout", (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

app.get("/api/me", (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json({ user: publicUser(req.user), limits: planLimits(req.user.plan) });
});

app.put("/api/me/agency", requireUser, wrap(async (req, res) => {
  const color = /^#[0-9a-f]{6}$/i.test(req.body?.agency_color || "") ? req.body.agency_color : null;
  run("UPDATE users SET agency_name = ?, agency_color = ? WHERE id = ?",
    String(req.body?.agency_name || "").slice(0, 80) || null, color, req.user.id);
  res.json({ ok: true });
}));

// ---------- Abonnement ----------
app.post("/api/billing/checkout", requireUser, wrap(async (req, res) => {
  const { plan, period = "mensuel" } = req.body || {};
  if (!PLANS[plan] || !["mensuel", "annuel"].includes(period)) throw fail(400, "Offre invalide.");
  if (!stripe) {
    // Mode démo : pas de clé Stripe configurée, l'offre est activée directement.
    run("UPDATE users SET plan = ? WHERE id = ?", plan, req.user.id);
    return res.json({ demo: true });
  }
  const session = await createCheckout({ user: req.user, plan, period, baseUrl: baseUrl(req) });
  res.json({ url: session.url });
}));

app.get("/api/billing/success", requireUser, wrap(async (req, res) => {
  if (stripe && req.query.session_id) {
    const s = await stripe.checkout.sessions.retrieve(String(req.query.session_id));
    if (s.metadata?.user_id === String(req.user.id) && (s.payment_status === "paid" || s.status === "complete")) {
      run("UPDATE users SET plan = ?, stripe_customer_id = ? WHERE id = ?", s.metadata.plan, s.customer, req.user.id);
    }
  }
  res.redirect("/app#abonnement");
}));

// ---------- Établissements ----------
function ownBusiness(req, _res, next) {
  const b = one("SELECT * FROM businesses WHERE id = ? AND user_id = ?", Number(req.params.id), req.user.id);
  if (!b) return next(fail(404, "Établissement introuvable."));
  req.business = b;
  next();
}
function requirePlan(pro = false) {
  return (req, _res, next) => {
    if (!isPlanActive(req.user)) return next(fail(402, "Votre essai est terminé : choisissez une offre pour continuer."));
    if (pro && !planLimits(req.user.plan).pro) return next(fail(402, "Fonction disponible avec l'offre Pro ou Agence."));
    next();
  };
}
const B_FIELDS = ["name", "website", "city", "activity", "phone", "address", "neighborhoods", "google_review_url"];
function cleanBusiness(body) {
  const b = {};
  for (const f of B_FIELDS) b[f] = body?.[f] == null ? null : String(body[f]).trim().slice(0, 300) || null;
  if (!b.name || !b.city || !b.activity) throw fail(400, "Nom, ville et activité sont obligatoires.");
  if (b.google_review_url && !/^https:\/\//.test(b.google_review_url)) throw fail(400, "Le lien d'avis doit commencer par https://");
  return b;
}

app.get("/api/businesses", requireUser, (req, res) => {
  res.json(all(
    `SELECT b.*, (SELECT score FROM audits a WHERE a.business_id = b.id ORDER BY a.id DESC LIMIT 1) AS score
     FROM businesses b WHERE user_id = ? ORDER BY id`, req.user.id));
});

app.post("/api/businesses", requireUser, wrap(async (req, res) => {
  const count = one("SELECT COUNT(*) AS n FROM businesses WHERE user_id = ?", req.user.id).n;
  const max = planLimits(req.user.plan).maxBusinesses;
  if (count >= max) throw fail(402, `Votre offre permet ${max} établissement(s). Passez à l'offre supérieure pour en ajouter.`);
  const b = cleanBusiness(req.body);
  const r = run(
    `INSERT INTO businesses (user_id, ${B_FIELDS.join(", ")}) VALUES (?, ${B_FIELDS.map(() => "?").join(", ")})`,
    req.user.id, ...B_FIELDS.map((f) => b[f]),
  );
  res.json(one("SELECT * FROM businesses WHERE id = ?", Number(r.lastInsertRowid)));
}));

app.put("/api/businesses/:id", requireUser, ownBusiness, wrap(async (req, res) => {
  const b = cleanBusiness(req.body);
  run(`UPDATE businesses SET ${B_FIELDS.map((f) => f + " = ?").join(", ")} WHERE id = ?`, ...B_FIELDS.map((f) => b[f]), req.business.id);
  res.json(one("SELECT * FROM businesses WHERE id = ?", req.business.id));
}));

app.delete("/api/businesses/:id", requireUser, ownBusiness, (req, res) => {
  run("DELETE FROM businesses WHERE id = ?", req.business.id);
  res.json({ ok: true });
});

app.get("/api/businesses/:id/overview", requireUser, ownBusiness, (req, res) => {
  const id = req.business.id;
  const last = one("SELECT * FROM audits WHERE business_id = ? ORDER BY id DESC LIMIT 1", id);
  res.json({
    business: req.business,
    audit: last ? { ...JSON.parse(last.result_json), id: last.id, created_at: last.created_at } : null,
    history: all("SELECT score, created_at FROM audits WHERE business_id = ? ORDER BY id DESC LIMIT 12", id).reverse(),
    stats: {
      keywords: one("SELECT COUNT(*) n FROM keywords WHERE business_id = ?", id).n,
      top3: one("SELECT COUNT(*) n FROM keywords WHERE business_id = ? AND position BETWEEN 1 AND 3", id).n,
      contents: one("SELECT COUNT(*) n FROM contents WHERE business_id = ?", id).n,
      reviews: one("SELECT COUNT(*) n, ROUND(AVG(rating), 1) avg, SUM(replied = 0) pending FROM reviews WHERE business_id = ?", id),
      geo: one(
        `SELECT COUNT(*) n, SUM(cited) cited FROM (SELECT * FROM geo_checks WHERE business_id = ? ORDER BY id DESC LIMIT 10)`, id),
    },
  });
});

app.post("/api/businesses/:id/audit", requireUser, ownBusiness, requirePlan(), wrap(async (req, res) => {
  if (!req.business.website) throw fail(400, "Ajoutez l'adresse de votre site dans les réglages de l'établissement.");
  limit("baudit:" + req.user.id, 20, 3600e3);
  const result = await runAudit(req.business.website, req.business);
  run("INSERT INTO audits (business_id, url, score, result_json) VALUES (?, ?, ?, ?)",
    req.business.id, result.url, result.score, JSON.stringify(result));
  res.json(result);
}));

// ---------- Mots-clés ----------
app.get("/api/businesses/:id/keywords", requireUser, ownBusiness, (req, res) => {
  res.json(all("SELECT * FROM keywords WHERE business_id = ? ORDER BY priority, keyword", req.business.id));
});
app.post("/api/businesses/:id/keywords/suggest", requireUser, ownBusiness, requirePlan(), wrap(async (req, res) => {
  limit("ai:" + req.user.id, 40, 3600e3);
  const list = await ai.suggestKeywords(req.business);
  for (const k of list) {
    run("INSERT OR IGNORE INTO keywords (business_id, keyword, intent, priority) VALUES (?, ?, ?, ?)",
      req.business.id, k.keyword.toLowerCase().slice(0, 120), k.intent, k.priority);
  }
  res.json(all("SELECT * FROM keywords WHERE business_id = ? ORDER BY priority, keyword", req.business.id));
}));
app.post("/api/businesses/:id/keywords", requireUser, ownBusiness, wrap(async (req, res) => {
  const kw = String(req.body?.keyword || "").trim().toLowerCase().slice(0, 120);
  if (!kw) throw fail(400, "Mot-clé vide.");
  run("INSERT OR IGNORE INTO keywords (business_id, keyword, intent, priority) VALUES (?, ?, 'transactionnel', 2)", req.business.id, kw);
  res.json({ ok: true });
}));
app.put("/api/businesses/:id/keywords/:kid", requireUser, ownBusiness, wrap(async (req, res) => {
  const pos = req.body?.position === "" || req.body?.position == null ? null : Math.max(1, Math.min(100, Number(req.body.position) || 0));
  run("UPDATE keywords SET position = ?, checked_at = datetime('now') WHERE id = ? AND business_id = ?", pos, Number(req.params.kid), req.business.id);
  res.json({ ok: true });
}));
app.delete("/api/businesses/:id/keywords/:kid", requireUser, ownBusiness, (req, res) => {
  run("DELETE FROM keywords WHERE id = ? AND business_id = ?", Number(req.params.kid), req.business.id);
  res.json({ ok: true });
});
// Suivi automatique des positions Google Maps (nécessite une clé SerpAPI).
app.post("/api/businesses/:id/keywords/check", requireUser, ownBusiness, requirePlan(), wrap(async (req, res) => {
  if (!process.env.SERPAPI_KEY) throw fail(400, "Suivi automatique non configuré (SERPAPI_KEY). Vous pouvez saisir vos positions à la main.");
  limit("serp:" + req.user.id, 5, 3600e3);
  const kws = all("SELECT * FROM keywords WHERE business_id = ? ORDER BY priority LIMIT 20", req.business.id);
  const target = req.business.name.toLowerCase();
  for (const k of kws) {
    const u = `https://serpapi.com/search.json?engine=google_maps&type=search&hl=fr&gl=fr&q=${encodeURIComponent(k.keyword)}&api_key=${process.env.SERPAPI_KEY}`;
    const j = await fetch(u, { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => null);
    const results = j?.local_results || [];
    const i = results.findIndex((r) => String(r.title || "").toLowerCase().includes(target));
    run("UPDATE keywords SET position = ?, checked_at = datetime('now') WHERE id = ?", i >= 0 ? i + 1 : null, k.id);
  }
  res.json(all("SELECT * FROM keywords WHERE business_id = ? ORDER BY priority, keyword", req.business.id));
}));

// ---------- Concurrents ----------
app.get("/api/businesses/:id/competitors", requireUser, ownBusiness, (req, res) => {
  res.json(all("SELECT id, name, url, score, result_json, updated_at FROM competitors WHERE business_id = ? ORDER BY score DESC", req.business.id)
    .map((c) => ({ ...c, result: c.result_json ? JSON.parse(c.result_json) : null, result_json: undefined })));
});
app.post("/api/businesses/:id/competitors", requireUser, ownBusiness, requirePlan(true), wrap(async (req, res) => {
  const n = one("SELECT COUNT(*) n FROM competitors WHERE business_id = ?", req.business.id).n;
  if (req.user.plan !== "agence" && n >= 5) throw fail(402, "5 concurrents maximum avec votre offre.");
  limit("baudit:" + req.user.id, 20, 3600e3);
  const result = await runAudit(req.body?.url, req.business, { withSpeed: false });
  run("INSERT INTO competitors (business_id, name, url, score, result_json, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))",
    req.business.id, String(req.body?.name || new URL(result.url).hostname).slice(0, 100), result.url, result.score, JSON.stringify(result));
  res.json({ ok: true });
}));
app.delete("/api/businesses/:id/competitors/:cid", requireUser, ownBusiness, (req, res) => {
  run("DELETE FROM competitors WHERE id = ? AND business_id = ?", Number(req.params.cid), req.business.id);
  res.json({ ok: true });
});

// ---------- Contenus ----------
app.get("/api/businesses/:id/contents", requireUser, ownBusiness, (req, res) => {
  res.json(all("SELECT * FROM contents WHERE business_id = ? ORDER BY id DESC", req.business.id));
});
app.post("/api/businesses/:id/contents/generate", requireUser, ownBusiness, wrap(async (req, res, next) => {
  const kind = req.body?.kind;
  const needsPro = ["article", "page_zone"].includes(kind);
  await new Promise((ok, ko) => requirePlan(needsPro)(req, res, (e) => (e ? ko(e) : ok())));
  limit("ai:" + req.user.id, 40, 3600e3);
  const out = await ai.generateContent(req.business, kind, String(req.body?.topic || "").slice(0, 200));
  const r = run("INSERT INTO contents (business_id, kind, title, body) VALUES (?, ?, ?, ?)", req.business.id, kind, out.title, out.body);
  res.json(one("SELECT * FROM contents WHERE id = ?", Number(r.lastInsertRowid)));
}));
app.put("/api/businesses/:id/contents/:cid", requireUser, ownBusiness, wrap(async (req, res) => {
  const status = ["brouillon", "valide", "publie"].includes(req.body?.status) ? req.body.status : "brouillon";
  run("UPDATE contents SET title = ?, body = ?, status = ? WHERE id = ? AND business_id = ?",
    String(req.body?.title || ""), String(req.body?.body || ""), status, Number(req.params.cid), req.business.id);
  res.json({ ok: true });
}));
app.delete("/api/businesses/:id/contents/:cid", requireUser, ownBusiness, (req, res) => {
  run("DELETE FROM contents WHERE id = ? AND business_id = ?", Number(req.params.cid), req.business.id);
  res.json({ ok: true });
});

// ---------- Avis ----------
app.get("/api/businesses/:id/reviews", requireUser, ownBusiness, (req, res) => {
  res.json(all("SELECT * FROM reviews WHERE business_id = ? ORDER BY replied, id DESC", req.business.id));
});
app.post("/api/businesses/:id/reviews", requireUser, ownBusiness, wrap(async (req, res) => {
  const rating = Number(req.body?.rating);
  if (!(rating >= 1 && rating <= 5)) throw fail(400, "Note entre 1 et 5.");
  run("INSERT INTO reviews (business_id, author, rating, text) VALUES (?, ?, ?, ?)",
    req.business.id, String(req.body?.author || "").slice(0, 80), Math.round(rating), String(req.body?.text || "").slice(0, 4000));
  res.json({ ok: true });
}));
// Import des avis publics via Google Places (5 derniers), si une clé est fournie.
app.post("/api/businesses/:id/reviews/import", requireUser, ownBusiness, requirePlan(), wrap(async (req, res) => {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) throw fail(400, "Import automatique non configuré (GOOGLE_PLACES_API_KEY). Ajoutez vos avis à la main.");
  const b = req.business;
  const search = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.id,places.displayName" },
    body: JSON.stringify({ textQuery: `${b.name} ${b.city}`, languageCode: "fr" }),
  }).then((r) => r.json());
  const place = search.places?.[0];
  if (!place) throw fail(404, "Fiche Google introuvable pour cet établissement.");
  const details = await fetch(`https://places.googleapis.com/v1/places/${place.id}?languageCode=fr`, {
    headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "reviews,googleMapsUri" },
  }).then((r) => r.json());
  let added = 0;
  for (const rv of details.reviews || []) {
    const text = rv.originalText?.text || rv.text?.text || "";
    const author = rv.authorAttribution?.displayName || "";
    if (one("SELECT id FROM reviews WHERE business_id = ? AND author = ? AND text = ?", b.id, author, text)) continue;
    run("INSERT INTO reviews (business_id, author, rating, text) VALUES (?, ?, ?, ?)", b.id, author, rv.rating, text);
    added++;
  }
  res.json({ added });
}));
app.post("/api/businesses/:id/reviews/:rid/reply", requireUser, ownBusiness, requirePlan(), wrap(async (req, res) => {
  const r = one("SELECT * FROM reviews WHERE id = ? AND business_id = ?", Number(req.params.rid), req.business.id);
  if (!r) throw fail(404, "Avis introuvable.");
  limit("ai:" + req.user.id, 40, 3600e3);
  const reply = await ai.replyToReview(req.business, r);
  run("UPDATE reviews SET reply = ? WHERE id = ?", reply, r.id);
  res.json({ reply });
}));
app.put("/api/businesses/:id/reviews/:rid", requireUser, ownBusiness, wrap(async (req, res) => {
  run("UPDATE reviews SET reply = ?, replied = ? WHERE id = ? AND business_id = ?",
    String(req.body?.reply || ""), req.body?.replied ? 1 : 0, Number(req.params.rid), req.business.id);
  res.json({ ok: true });
}));
app.delete("/api/businesses/:id/reviews/:rid", requireUser, ownBusiness, (req, res) => {
  run("DELETE FROM reviews WHERE id = ? AND business_id = ?", Number(req.params.rid), req.business.id);
  res.json({ ok: true });
});
app.post("/api/businesses/:id/reviews/request-templates", requireUser, ownBusiness, requirePlan(), wrap(async (req, res) => {
  limit("ai:" + req.user.id, 40, 3600e3);
  res.json(await ai.reviewRequestTemplates(req.business));
}));

// ---------- Visibilité IA (GEO) ----------
app.get("/api/businesses/:id/geo", requireUser, ownBusiness, (req, res) => {
  res.json(all("SELECT * FROM geo_checks WHERE business_id = ? ORDER BY id DESC LIMIT 30", req.business.id)
    .map((g) => ({ ...g, mentioned: JSON.parse(g.mentioned_json || "[]"), mentioned_json: undefined })));
});
app.post("/api/businesses/:id/geo/check", requireUser, ownBusiness, requirePlan(true), wrap(async (req, res) => {
  limit("geo:" + req.user.id, 10, 3600e3);
  const b = req.business;
  const query = String(req.body?.query || "").trim().slice(0, 200) || `Quel est le meilleur ${b.activity} à ${b.city} ?`;
  const r = await ai.geoCheck(b, query);
  run("INSERT INTO geo_checks (business_id, engine, query, cited, rank, mentioned_json, answer) VALUES (?, ?, ?, ?, ?, ?, ?)",
    b.id, r.engine, query, r.cited ? 1 : 0, r.rank, JSON.stringify(r.mentioned), r.answer);
  res.json(r);
}));

// ---------- Rapport (marque blanche) ----------
app.get("/rapport/:id", (req, res) => {
  if (!req.user) return res.redirect("/app");
  const b = one("SELECT * FROM businesses WHERE id = ? AND user_id = ?", Number(req.params.id), req.user.id);
  if (!b) return res.status(404).send("Introuvable");
  res.type("html").send(renderReport(req.user, b));
});

// ---------- Pages ----------
app.use(express.static(path.join(here, "public"), { extensions: ["html"] }));
app.get("/app", (_req, res) => res.sendFile(path.join(here, "public", "app.html")));
app.use("/api", (_req, res) => res.status(404).json({ error: "Route inconnue." }));
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if ((err.status || 500) >= 500) console.error(err);
  res.status(err.status || 500).json({ error: err.message || "Erreur inattendue." });
});

app.listen(PORT, () => {
  console.log(`LocalBoost sur http://localhost:${PORT}`);
  if (!stripe) console.log("Stripe non configuré : les offres s'activent en mode démo.");
  console.log("Moteurs IA disponibles : " + (ai.activeEngines().join(", ") || "aucun"));
  startScheduler();
});
