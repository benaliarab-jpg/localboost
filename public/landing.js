// Site public : audit gratuit en direct, tarifs, animations.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

$("#y").textContent = new Date().getFullYear();
addEventListener("scroll", () => $("#nav").classList.toggle("scrolled", scrollY > 8), { passive: true });

const io = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
}, { threshold: 0.12 });
document.querySelectorAll(".reveal").forEach((el) => io.observe(el));

// ---------- Audit gratuit ----------
const ringColor = (s) => (s >= 75 ? "var(--ok)" : s >= 50 ? "var(--warn)" : "var(--ko)");

$("#auditForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const form = ev.currentTarget;
  const btn = form.querySelector("button");
  const out = $("#auditResult");
  const data = Object.fromEntries(new FormData(form));
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Analyse…';
  out.hidden = false;
  out.innerHTML = `<div class="card"><div class="row"><span class="spinner" style="color:var(--brand)"></span>
    <b>Analyse de ${esc(data.url)} en cours…</b></div>
    <p class="muted" style="margin:8px 0 0">On lit votre page, vos données structurées, votre sitemap et on mesure la vitesse mobile avec Google PageSpeed. Comptez 15 à 40 secondes.</p></div>`;
  out.scrollIntoView({ behavior: "smooth", block: "nearest" });
  try {
    const r = await fetch("/api/audit/public", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "Audit impossible.");
    sessionStorage.setItem("lb_prefill", JSON.stringify({ website: j.url, activity: data.activity, city: data.city }));
    out.innerHTML = renderResult(j, data);
  } catch (e) {
    out.innerHTML = `<div class="card"><b>Audit impossible</b><p class="error">${esc(e.message)}</p></div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Audit gratuit";
  }
});

function renderResult(j, ctx) {
  const cats = Object.entries(j.categories)
    .map(([k, v]) => `<div class="cat-bar"><span>${esc(k)}</span><div class="track"><div class="fill" style="width:${v.score}%;background:${ringColor(v.score)}"></div></div><span>${v.score}</span></div>`)
    .join("");
  const prios = j.priorities
    .map((c) => `<div class="check"><span class="ic ko">✕</span><div><b>${esc(c.label)}</b><small>${esc(c.fix)}</small></div></div>`)
    .join("");
  const okCount = j.checks.filter((c) => c.ok).length;
  return `<div class="card" style="padding:30px">
    <div class="result-head">
      <div class="ring" style="--v:${j.score};--c:${ringColor(j.score)}"><div><div><b>${j.score}</b><small>sur 100</small></div></div></div>
      <div style="flex:1;min-width:220px">
        <h3 style="margin-bottom:4px">Score SEO local de ${esc(new URL(j.url).hostname)}</h3>
        <p class="muted" style="margin:0 0 14px">${okCount} points validés sur ${j.checks.length} pour « ${esc(ctx.activity)} à ${esc(ctx.city)} »${j.speed ? ` · vitesse mobile ${j.speed.score}/100` : ""}</p>
        <div class="cat-bars">${cats}</div>
      </div>
    </div>
    <div class="grid-2" style="margin-top:26px;align-items:start">
      <div><h3>Vos ${j.priorities.length} priorités</h3>${prios || '<p class="muted">Aucun problème majeur détecté, bravo.</p>'}</div>
      <div class="card" style="background:var(--brand-soft);border-color:#bfe3da;box-shadow:none">
        <h3>LocalBoost corrige tout ça pour vous</h3>
        <p class="muted">Plan d'action complet, mots-clés de votre quartier, contenus prêts à publier, réponses aux avis et suivi dans les IA.</p>
        <a class="btn btn-primary" href="/app#inscription">Démarrer l'essai gratuit 14 jours</a>
        <p class="muted" style="font-size:13px;margin:10px 0 0">Sans carte bancaire · votre audit est repris automatiquement.</p>
      </div>
    </div>
  </div>`;
}

// ---------- Tarifs ----------
let PLANS = null;
let period = "mensuel";

async function loadPlans() {
  PLANS = await fetch("/api/plans").then((r) => r.json());
  renderPlans();
}
function renderPlans() {
  $("#plans").innerHTML = PLANS.plans.map((p) => {
    const price = period === "annuel" ? p.yearlyPerMonth : p.monthly;
    return `<div class="plan ${p.recommended ? "rec" : ""}">
      ${p.recommended ? '<span class="badge">Le plus choisi</span>' : ""}
      <h3>${esc(p.name)}</h3>
      <p class="muted" style="margin:0">${esc(p.tagline)}</p>
      <div class="price">${price} €<small> / mois</small></div>
      <div class="muted" style="font-size:13.5px">${period === "annuel" ? `soit ${p.yearly} € par an` : "sans engagement"}</div>
      <ul>${p.features.map((f) => (f.endsWith(":") ? `<li data-head>${esc(f)}</li>` : `<li>${esc(f)}</li>`)).join("")}</ul>
      <a class="btn ${p.recommended ? "btn-primary" : "btn-ghost"}" href="/app#inscription?plan=${p.id}&periode=${period}">Essayer 14 jours gratuits</a>
    </div>`;
  }).join("");
}
document.querySelectorAll(".toggle button").forEach((b) =>
  b.addEventListener("click", () => {
    period = b.dataset.period;
    document.querySelectorAll(".toggle button").forEach((x) => x.classList.toggle("on", x === b));
    renderPlans();
  }),
);
loadPlans();
