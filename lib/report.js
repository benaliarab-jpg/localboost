// Rapport mensuel imprimable (PDF via le navigateur), en marque blanche si l'agence est renseignée.
import { one, all } from "./db.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function renderReport(user, b) {
  const brand = user.plan === "agence" && user.agency_name ? user.agency_name : "LocalBoost";
  const color = user.plan === "agence" && user.agency_color ? user.agency_color : "#0f766e";
  const last = one("SELECT * FROM audits WHERE business_id = ? ORDER BY id DESC LIMIT 1", b.id);
  const audit = last ? JSON.parse(last.result_json) : null;
  const history = all("SELECT score, created_at FROM audits WHERE business_id = ? ORDER BY id DESC LIMIT 6", b.id).reverse();
  const kws = all("SELECT * FROM keywords WHERE business_id = ? ORDER BY CASE WHEN position IS NULL THEN 999 ELSE position END, priority LIMIT 15", b.id);
  const rv = one("SELECT COUNT(*) n, ROUND(AVG(rating),1) avg, SUM(replied) replied FROM reviews WHERE business_id = ?", b.id);
  const geo = all("SELECT * FROM geo_checks WHERE business_id = ? ORDER BY id DESC LIMIT 6", b.id);
  const contents = one("SELECT COUNT(*) n, SUM(status = 'publie') pub FROM contents WHERE business_id = ? AND created_at > datetime('now','-31 days')", b.id);
  const month = new Date().toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Rapport SEO local · ${esc(b.name)} · ${month}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root{--c:${color}}
  *{box-sizing:border-box} body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1c1917;margin:0;background:#f5f5f4}
  .page{max-width:820px;margin:24px auto;background:#fff;padding:48px;border-radius:12px}
  header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid var(--c);padding-bottom:16px;margin-bottom:28px}
  .brand{font-weight:800;font-size:20px;color:var(--c)} h1{margin:4px 0 0;font-size:26px} .muted{color:#78716c}
  h2{font-size:17px;margin:32px 0 10px;color:var(--c)}
  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
  .kpi{border:1px solid #e7e5e4;border-radius:10px;padding:14px} .kpi b{display:block;font-size:26px}
  table{width:100%;border-collapse:collapse} td,th{text-align:left;padding:8px 6px;border-bottom:1px solid #f0efee;font-size:14px}
  .ok{color:#15803d} .ko{color:#b91c1c} .bar{display:flex;align-items:flex-end;gap:10px;height:90px}
  .bar div{flex:1;background:var(--c);border-radius:4px 4px 0 0;opacity:.85;position:relative}
  .bar span{position:absolute;top:-18px;left:0;right:0;text-align:center;font-size:12px}
  .print{position:fixed;right:20px;bottom:20px;background:var(--c);color:#fff;border:0;border-radius:999px;padding:12px 20px;font-weight:600;cursor:pointer}
  @media print{body{background:#fff}.page{margin:0;padding:24px}.print{display:none}}
</style></head><body><div class="page">
<header><div><div class="brand">${esc(brand)}</div><h1>Rapport SEO local</h1><div class="muted">${esc(b.name)} · ${esc(b.activity)} · ${esc(b.city)}</div></div>
<div class="muted" style="text-align:right">${month}<br>${esc(b.website || "")}</div></header>

<div class="kpis">
  <div class="kpi"><span class="muted">Score SEO local</span><b>${audit ? audit.score + "/100" : "—"}</b></div>
  <div class="kpi"><span class="muted">Mots-clés dans le top 3</span><b>${kws.filter((k) => k.position && k.position <= 3).length}/${kws.length}</b></div>
  <div class="kpi"><span class="muted">Note moyenne des avis</span><b>${rv.avg ?? "—"}</b><span class="muted">${rv.n} avis · ${rv.replied || 0} réponses</span></div>
  <div class="kpi"><span class="muted">Cité par les IA</span><b>${geo.length ? geo.filter((g) => g.cited).length + "/" + geo.length : "—"}</b><span class="muted">dernières requêtes</span></div>
</div>

${history.length > 1 ? `<h2>Évolution du score</h2><div class="bar">${history.map((h) => `<div style="height:${h.score}%"><span>${h.score}</span></div>`).join("")}</div>` : ""}

${audit ? `<h2>Où en est votre site</h2><table>${Object.entries(audit.categories).map(([k, v]) => `<tr><td>${esc(k)}</td><td><b>${v.score}/100</b></td></tr>`).join("")}</table>
<h2>Priorités du mois prochain</h2><table>${audit.priorities.map((p) => `<tr><td class="ko">✕</td><td><b>${esc(p.label)}</b><br><span class="muted">${esc(p.fix)}</span></td></tr>`).join("") || "<tr><td>Aucune action prioritaire, bravo.</td></tr>"}</table>` : "<p class='muted'>Aucun audit réalisé ce mois-ci.</p>"}

${kws.length ? `<h2>Positions sur Google Maps</h2><table><tr><th>Mot-clé</th><th>Position</th></tr>${kws.map((k) => `<tr><td>${esc(k.keyword)}</td><td>${k.position ? (k.position <= 3 ? `<b class="ok">${k.position}e</b>` : k.position + "e") : "<span class='muted'>non classé</span>"}</td></tr>`).join("")}</table>` : ""}

${geo.length ? `<h2>Visibilité dans les assistants IA</h2><table>${geo.map((g) => `<tr><td>${esc(g.query)}</td><td>${g.cited ? `<b class="ok">Cité${g.rank ? " (" + g.rank + "e)" : ""}</b>` : "<span class='ko'>Non cité</span>"}</td></tr>`).join("")}</table>` : ""}

<h2>Travail réalisé sur 30 jours</h2>
<p>${contents.n} contenus rédigés (${contents.pub || 0} publiés) · ${rv.replied || 0} avis traités.</p>
<p class="muted" style="margin-top:40px;font-size:12px">Rapport généré par ${esc(brand)} le ${new Date().toLocaleDateString("fr-FR")}.</p>
</div><button class="print" onclick="print()">Télécharger en PDF</button></body></html>`;
}
