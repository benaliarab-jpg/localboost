// Pilote automatique : chaque semaine, pour chaque établissement d'un compte actif,
// relance l'audit, prépare un post Google (brouillon) et teste la visibilité IA (offres Pro/Agence/essai).
import { all, one, run } from "./db.js";
import { isPlanActive } from "./auth.js";
import { planLimits } from "./billing.js";
import { runAudit } from "./audit.js";
import * as ai from "./ai.js";

const WEEK = "-7 days";
let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    const rows = all(`SELECT b.*, u.plan, u.trial_ends_at FROM businesses b JOIN users u ON u.id = b.user_id`);
    for (const b of rows) {
      if (!isPlanActive(b)) continue;
      const due = (table) =>
        !one(`SELECT 1 FROM ${table} WHERE business_id = ? AND created_at > datetime('now', ?) LIMIT 1`, b.id, WEEK);

      if (b.website && due("audits")) {
        try {
          const r = await runAudit(b.website, b);
          run("INSERT INTO audits (business_id, url, score, result_json) VALUES (?, ?, ?, ?)", b.id, r.url, r.score, JSON.stringify(r));
        } catch (e) { console.warn(`[auto] audit ${b.name} : ${e.message}`); }
      }
      if (due("contents")) {
        try {
          const c = await ai.generateContent(b, "post");
          run("INSERT INTO contents (business_id, kind, title, body) VALUES (?, 'post', ?, ?)", b.id, c.title, c.body);
        } catch (e) { console.warn(`[auto] post ${b.name} : ${e.message}`); }
      }
      if (planLimits(b.plan).pro && due("geo_checks")) {
        try {
          const query = `Quel est le meilleur ${b.activity} à ${b.city} ?`;
          const g = await ai.geoCheck(b, query);
          run("INSERT INTO geo_checks (business_id, engine, query, cited, rank, mentioned_json, answer) VALUES (?, ?, ?, ?, ?, ?, ?)",
            b.id, g.engine, query, g.cited ? 1 : 0, g.rank, JSON.stringify(g.mentioned), g.answer);
        } catch (e) { console.warn(`[auto] IA ${b.name} : ${e.message}`); }
      }
    }
  } finally {
    running = false;
  }
}

export function startScheduler() {
  if (process.env.AUTOPILOT === "off") return;
  const every = Number(process.env.AUTOPILOT_INTERVAL_MIN || 360) * 60e3;
  setTimeout(tick, 60e3);
  setInterval(tick, every);
}
