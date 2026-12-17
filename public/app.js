// Application LocalBoost (une seule page, navigation par ancre).
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const root = $("#root");

const S = { user: null, limits: null, businesses: [], bid: Number(localStorage.getItem("lb_bid")) || null, plans: null };

async function api(path, opts = {}) {
  const r = await fetch(path, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    headers: opts.body ? { "content-type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || "Erreur"), { status: r.status });
  return j;
}
const B = (p = "") => `/api/businesses/${S.bid}${p}`;

function toast(msg, err = false) {
  const t = document.createElement("div");
  t.className = "toast" + (err ? " err" : "");
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), err ? 6000 : 3200);
}

// Exécute une action sur un bouton avec état de chargement et gestion d'erreur.
async function busy(btn, fn, label = "Patientez…") {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${label}`;
  try { return await fn(); }
  catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; btn.innerHTML = old; }
}

const hashParts = () => {
  const [view, q = ""] = location.hash.slice(1).split("?");
  return { view: view || "tableau", params: new URLSearchParams(q) };
};
const ringColor = (s) => (s >= 75 ? "var(--ok)" : s >= 50 ? "var(--warn)" : "var(--ko)");
const stars = (n) => "★".repeat(n) + "☆".repeat(5 - n);
const copy = async (text) => { await navigator.clipboard.writeText(text); toast("Copié dans le presse-papiers."); };

// ---------- Démarrage ----------
async function boot() {
  const me = await api("/api/me");
  S.user = me.user;
  S.limits = me.limits;
  if (!S.user) return renderAuth();
  S.businesses = await api("/api/businesses");
  if (!S.businesses.length) return renderOnboarding();
  if (!S.businesses.some((b) => b.id === S.bid)) S.bid = S.businesses[0].id;
  localStorage.setItem("lb_bid", S.bid);
  route();
}
addEventListener("hashchange", () => (S.user && S.businesses.length ? route() : null));

// ---------- Connexion / inscription ----------
function renderAuth() {
  const { view, params } = hashParts();
  let mode = view === "connexion" ? "login" : "signup";
  if (view === "tableau" && !location.hash) mode = "login";
  const draw = () => {
    root.innerHTML = `<div class="auth"><div class="card">
      <a class="logo" href="/" style="margin-bottom:18px"><span class="logo-mark"><svg viewBox="0 0 24 24"><path d="M12 2C7.6 2 4 5.4 4 9.8 4 15.6 12 22 12 22s8-6.4 8-12.2C20 5.4 16.4 2 12 2zm0 10.5a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6z" fill="#fff"/></svg></span>LocalBoost</a>
      <div class="tabs"><button data-m="signup" class="${mode === "signup" ? "on" : ""}">Essai gratuit</button><button data-m="login" class="${mode === "login" ? "on" : ""}">Connexion</button></div>
      <form id="authForm">
        ${mode === "signup" ? `<div class="field"><label>Prénom<input name="name" autocomplete="given-name"></label></div>` : ""}
        <div class="field"><label>Email<input name="email" type="email" required autocomplete="email"></label></div>
        <div class="field"><label>Mot de passe<input name="password" type="password" minlength="8" required autocomplete="${mode === "signup" ? "new-password" : "current-password"}"></label></div>
        <button class="btn btn-primary" style="width:100%">${mode === "signup" ? "Créer mon compte · 14 jours offerts" : "Me connecter"}</button>
        <div class="error" id="authErr"></div>
      </form>
      ${mode === "signup" ? `<p class="muted" style="font-size:13px;margin:14px 0 0">Sans carte bancaire. Toutes les fonctions Pro pendant l'essai.</p>` : ""}
    </div></div>`;
    $$(".tabs button").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.m; draw(); }));
    $("#authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.currentTarget));
      try {
        await api(mode === "signup" ? "/api/auth/signup" : "/api/auth/login", { body });
        if (params.get("plan")) sessionStorage.setItem("lb_plan", JSON.stringify({ plan: params.get("plan"), period: params.get("periode") || "mensuel" }));
        location.hash = "tableau";
        boot();
      } catch (err) { $("#authErr").textContent = err.message; }
    });
  };
  draw();
}

// ---------- Création d'un établissement ----------
function businessForm(b = {}) {
  return `
    <div class="grid-2">
      <div class="field"><label>Nom de l'entreprise *<input name="name" required value="${esc(b.name)}"></label></div>
      <div class="field"><label>Activité *<input name="activity" required placeholder="ex. ostéopathe, plombier" value="${esc(b.activity)}"></label></div>
      <div class="field"><label>Ville *<input name="city" required value="${esc(b.city)}"></label></div>
      <div class="field"><label>Site internet<input name="website" placeholder="monentreprise.fr" value="${esc(b.website)}"></label></div>
      <div class="field"><label>Téléphone<input name="phone" value="${esc(b.phone)}"></label></div>
      <div class="field"><label>Adresse<input name="address" value="${esc(b.address)}"></label></div>
    </div>
    <div class="field"><label>Quartiers / communes desservis<input name="neighborhoods" placeholder="ex. Part-Dieu, Croix-Rousse, Villeurbanne" value="${esc(b.neighborhoods)}"></label></div>
    <div class="field"><label>Lien pour laisser un avis Google<input name="google_review_url" placeholder="https://g.page/r/…/review" value="${esc(b.google_review_url)}"></label>
      <p class="muted" style="font-size:13px;margin:6px 0 0">Dans votre fiche Google : « Demander des avis » → copier le lien.</p></div>`;
}

function renderOnboarding() {
  const pre = JSON.parse(sessionStorage.getItem("lb_prefill") || "{}");
  root.innerHTML = `<div class="auth"><div class="card" style="width:min(720px,100%)">
    <span class="eyebrow">Étape 1 sur 1</span>
    <h2 style="font-size:1.9rem">Parlez-nous de votre entreprise</h2>
    <p class="muted">LocalBoost s'en sert pour l'audit, vos mots-clés et vos contenus. Modifiable à tout moment.</p>
    <form id="bf">${businessForm(pre)}<button class="btn btn-primary">Lancer mon plan SEO local</button><div class="error" id="bErr"></div></form>
  </div></div>`;
  $("#bf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.currentTarget.querySelector("button");
    await busy(btn, async () => {
      const b = await api("/api/businesses", { body: Object.fromEntries(new FormData(e.currentTarget)) });
      sessionStorage.removeItem("lb_prefill");
      S.bid = b.id;
      localStorage.setItem("lb_bid", b.id);
      if (b.website) await api(B("/audit"), { method: "POST" }).catch(() => {});
      await api(B("/keywords/suggest"), { method: "POST" }).catch(() => {});
      location.hash = "tableau";
      boot();
    }, "Audit et plan en préparation…");
  });
}

// ---------- Structure ----------
const NAV = [
  ["tableau", "◧", "Tableau de bord"],
  ["audit", "⌕", "Audit du site"],
  ["mots-cles", "#", "Mots-clés"],
  ["concurrents", "⇄", "Concurrents"],
  ["contenus", "✎", "Contenus"],
  ["avis", "★", "Avis Google"],
  ["ia", "✦", "Visibilité IA"],
  ["rapport", "⎙", "Rapport"],
];

function shell(view, title, actions = "") {
  const u = S.user;
  const trialLeft = u.plan === "essai" && u.trial_ends_at ? Math.ceil((new Date(u.trial_ends_at) - Date.now()) / 864e5) : null;
  root.innerHTML = `<div class="app">
    <aside class="side" id="side">
      <a class="logo" href="/"><span class="logo-mark"><svg viewBox="0 0 24 24"><path d="M12 2C7.6 2 4 5.4 4 9.8 4 15.6 12 22 12 22s8-6.4 8-12.2C20 5.4 16.4 2 12 2zm0 10.5a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6z" fill="#fff"/></svg></span>LocalBoost</a>
      <select id="bsel" aria-label="Établissement">${S.businesses.map((b) => `<option value="${b.id}" ${b.id === S.bid ? "selected" : ""}>${esc(b.name)} · ${esc(b.city)}</option>`).join("")}</select>
      ${NAV.map(([id, ic, label]) => `<a href="#${id}" class="${view === id ? "on" : ""}"><span>${ic}</span>${label}</a>`).join("")}
      <div class="sep"></div>
      <a href="#abonnement" class="${view === "abonnement" ? "on" : ""}"><span>€</span>Abonnement</a>
      <a href="#reglages" class="${view === "reglages" ? "on" : ""}"><span>⚙</span>Réglages</a>
      <div class="foot">${esc(u.email)}<br>Offre : <b style="color:#fff">${esc(planLabel(u.plan))}</b></div>
    </aside>
    <main class="main">
      ${!u.plan_active ? `<div class="banner"><span>Votre essai est terminé. Choisissez une offre pour réactiver les automatisations.</span><a class="btn btn-accent btn-sm" href="#abonnement">Voir les offres</a></div>`
        : trialLeft !== null ? `<div class="banner"><span>Essai gratuit : encore <b>${trialLeft} jour${trialLeft > 1 ? "s" : ""}</b> avec toutes les fonctions Pro.</span><a class="btn btn-accent btn-sm" href="#abonnement">Choisir mon offre</a></div>` : ""}
      <div class="topbar"><div class="row"><button class="btn btn-ghost btn-sm menu-btn" id="menuBtn">☰</button><h1>${title}</h1></div><div class="row">${actions}</div></div>
      <div id="view"><div class="card"><span class="spinner" style="color:var(--brand)"></span></div></div>
    </main>
  </div>`;
  $("#bsel").addEventListener("change", (e) => { S.bid = Number(e.target.value); localStorage.setItem("lb_bid", S.bid); route(); });
  $("#menuBtn").addEventListener("click", () => $("#side").classList.toggle("open"));
  return $("#view");
}
const planLabel = (p) => ({ essai: "Essai gratuit", essentiel: "Essentiel", pro: "Pro", agence: "Agence", expire: "Expirée" })[p] || p;
const current = () => S.businesses.find((b) => b.id === S.bid);

const VIEWS = {};
function route() {
  const { view } = hashParts();
  // Offre choisie sur la page tarifs avant l'inscription : on l'affiche d'abord.
  if (sessionStorage.getItem("lb_plan") && view !== "abonnement") { location.hash = "abonnement"; return; }
  (VIEWS[view] || VIEWS.tableau)().catch((e) => toast(e.message, true));
}

// ---------- Tableau de bord ----------
VIEWS.tableau = async () => {
  const v = shell("tableau", "Tableau de bord", `<a class="btn btn-ghost btn-sm" href="/rapport/${S.bid}" target="_blank">Rapport PDF</a>`);
  const o = await api(B("/overview"));
  const a = o.audit;
  const st = o.stats;
  v.innerHTML = `
    <div class="kpis">
      <div class="card kpi"><div class="label">Score SEO local</div><div class="value" style="color:${a ? ringColor(a.score) : "inherit"}">${a ? a.score : "—"}<small style="font-size:16px;color:var(--muted)">/100</small></div><div class="sub">${a ? "Audit du " + new Date(a.created_at + "Z").toLocaleDateString("fr-FR") : "Aucun audit"}</div></div>
      <div class="card kpi"><div class="label">Mots-clés dans le top 3</div><div class="value">${st.top3}<small style="font-size:16px;color:var(--muted)">/${st.keywords}</small></div><div class="sub">sur Google Maps</div></div>
      <div class="card kpi"><div class="label">Avis Google</div><div class="value">${st.reviews.avg ?? "—"}</div><div class="sub">${st.reviews.n} avis · ${st.reviews.pending || 0} sans réponse</div></div>
      <div class="card kpi"><div class="label">Cité par les IA</div><div class="value">${st.geo.n ? `${st.geo.cited || 0}<small style="font-size:16px;color:var(--muted)">/${st.geo.n}</small>` : "—"}</div><div class="sub">dernières requêtes testées</div></div>
    </div>
    <div class="cols">
      <div class="card">
        <div class="spread"><h3>Vos priorités</h3><a href="#audit" class="btn btn-ghost btn-sm">Audit complet</a></div>
        ${a ? (a.priorities.map((c) => `<div class="check"><span class="ic ko">!</span><div><b>${esc(c.label)}</b><small>${esc(c.fix)}</small></div></div>`).join("") || '<p class="muted">Rien d\'urgent, bravo.</p>')
          : `<div class="empty"><b>Pas encore d'audit</b>${current().website ? `<button class="btn btn-primary btn-sm" id="runA">Lancer l'audit</button>` : `Ajoutez votre site dans <a href="#reglages">Réglages</a>.`}</div>`}
      </div>
      <div class="stack">
        <div class="card"><h3>Évolution du score</h3>
          ${o.history.length > 1 ? `<div class="spark">${o.history.map((h) => `<div style="height:${h.score}%" title="${h.score}/100"></div>`).join("")}</div>` : '<p class="muted">Le graphique apparaît après deux audits.</p>'}
        </div>
        <div class="card"><h3>Cette semaine</h3>
          <div class="stack" style="font-size:15px">
            <div class="spread"><span>Publier un post sur votre fiche Google</span><a class="btn btn-ghost btn-sm" href="#contenus">Rédiger</a></div>
            <div class="spread"><span>${st.reviews.pending ? `${st.reviews.pending} avis attendent une réponse` : "Demander des avis à vos clients"}</span><a class="btn btn-ghost btn-sm" href="#avis">Ouvrir</a></div>
            <div class="spread"><span>Tester votre visibilité dans les IA</span><a class="btn btn-ghost btn-sm" href="#ia">Tester</a></div>
          </div>
        </div>
      </div>
    </div>`;
  $("#runA")?.addEventListener("click", (e) => busy(e.currentTarget, async () => { await api(B("/audit"), { method: "POST" }); route(); }, "Analyse…"));
};

// ---------- Audit ----------
VIEWS.audit = async () => {
  const v = shell("audit", "Audit du site", `<button class="btn btn-primary btn-sm" id="rerun">Relancer l'audit</button>`);
  const o = await api(B("/overview"));
  const a = o.audit;
  $("#rerun").addEventListener("click", (e) => busy(e.currentTarget, async () => { await api(B("/audit"), { method: "POST" }); toast("Audit terminé."); route(); }, "Analyse (30 s)…"));
  if (!a) { v.innerHTML = `<div class="card empty"><b>Aucun audit pour l'instant</b>${current().website ? "Cliquez sur « Relancer l'audit »." : 'Ajoutez votre site dans <a href="#reglages">Réglages</a>.'}</div>`; return; }
  const groups = {};
  for (const c of a.checks) (groups[c.category] ||= []).push(c);
  v.innerHTML = `
    <div class="card" style="margin-bottom:20px"><div class="result-head">
      <div class="ring" style="--v:${a.score};--c:${ringColor(a.score)}"><div><div><b>${a.score}</b><small>sur 100</small></div></div></div>
      <div style="flex:1"><p class="muted" style="margin:0 0 12px">${esc(a.url)} · ${a.page.sizeKb} Ko · ${a.page.words} mots${a.speed ? ` · PageSpeed mobile ${a.speed.score}/100` : ""}</p>
      <div class="cat-bars">${Object.entries(a.categories).map(([k, c]) => `<div class="cat-bar"><span>${esc(k)}</span><div class="track"><div class="fill" style="width:${c.score}%;background:${ringColor(c.score)}"></div></div><span>${c.score}</span></div>`).join("")}</div></div>
    </div></div>
    <div class="cols" style="grid-template-columns:1fr 1fr">
      ${Object.entries(groups).map(([g, list]) => `<div class="card"><h3>${esc(g)}</h3>${list.map((c) => `
        <div class="check"><span class="ic ${c.ok ? "ok" : "ko"}">${c.ok ? "✓" : "✕"}</span><div><b>${esc(c.label)}</b>
        ${c.detail ? `<small>${esc(c.detail)}</small>` : ""}${!c.ok ? `<small style="color:var(--ink-2)">→ ${esc(c.fix)}</small>` : ""}</div></div>`).join("")}</div>`).join("")}
    </div>`;
};

// ---------- Mots-clés ----------
VIEWS["mots-cles"] = async () => {
  const v = shell("mots-cles", "Mots-clés locaux", `<button class="btn btn-ghost btn-sm" id="chk">Mettre à jour les positions</button><button class="btn btn-primary btn-sm" id="sug">Suggérer avec l'IA</button>`);
  const draw = (list) => {
    v.innerHTML = `<div class="card">
      <form id="addKw" class="row" style="margin-bottom:14px"><input name="keyword" placeholder="Ajouter un mot-clé (ex. plombier urgence ${esc(current().city)})" style="flex:1"><button class="btn btn-ghost">Ajouter</button></form>
      ${list.length ? `<table class="table"><tr><th>Mot-clé</th><th>Intention</th><th>Priorité</th><th>Position Maps</th><th></th></tr>
        ${list.map((k) => `<tr><td><b>${esc(k.keyword)}</b></td><td><span class="pill gray">${esc(k.intent || "")}</span></td>
          <td>${k.priority === 1 ? '<span class="pill">Forte</span>' : k.priority === 2 ? '<span class="pill gray">Moyenne</span>' : '<span class="pill gray">Faible</span>'}</td>
          <td><input class="pos" type="number" min="1" max="100" data-id="${k.id}" value="${k.position ?? ""}" placeholder="—" aria-label="Position"></td>
          <td><button class="btn btn-ghost btn-sm" data-del="${k.id}" aria-label="Supprimer">✕</button></td></tr>`).join("")}</table>`
        : `<div class="empty"><b>Aucun mot-clé</b>Cliquez sur « Suggérer avec l'IA » : 20 recherches locales adaptées à votre activité.</div>`}
      <p class="muted" style="font-size:13px;margin:14px 0 0">Saisissez la position de votre fiche sur Google Maps, ou activez le suivi automatique (clé SerpAPI côté serveur).</p></div>`;
    $("#addKw").addEventListener("submit", async (e) => { e.preventDefault(); await api(B("/keywords"), { body: Object.fromEntries(new FormData(e.currentTarget)) }).catch((x) => toast(x.message, true)); load(); });
    $$("input.pos", v).forEach((i) => i.addEventListener("change", () => api(B("/keywords/" + i.dataset.id), { method: "PUT", body: { position: i.value } }).then(() => toast("Position enregistrée."))));
    $$("[data-del]", v).forEach((b) => b.addEventListener("click", async () => { await api(B("/keywords/" + b.dataset.del), { method: "DELETE" }); load(); }));
  };
  const load = async () => draw(await api(B("/keywords")));
  $("#sug").addEventListener("click", (e) => busy(e.currentTarget, async () => draw(await api(B("/keywords/suggest"), { method: "POST" })), "L'IA réfléchit…"));
  $("#chk").addEventListener("click", (e) => busy(e.currentTarget, async () => draw(await api(B("/keywords/check"), { method: "POST" })), "Vérification…"));
  await load();
};

// ---------- Concurrents ----------
VIEWS.concurrents = async () => {
  const v = shell("concurrents", "Concurrents");
  const [list, o] = await Promise.all([api(B("/competitors")), api(B("/overview"))]);
  const mine = o.audit;
  v.innerHTML = `<div class="card" style="margin-bottom:20px">
      <form id="addC" class="row"><input name="name" placeholder="Nom du concurrent" style="flex:1"><input name="url" placeholder="site-concurrent.fr" required style="flex:1.3"><button class="btn btn-primary">Analyser</button></form>
      <p class="muted" style="font-size:13px;margin:10px 0 0">Astuce : tapez votre mot-clé principal sur Google Maps et ajoutez les 3 premiers.</p></div>
    ${list.length ? `<div class="card"><table class="table"><tr><th>Entreprise</th><th>Score</th>${mine ? Object.keys(mine.categories).map((k) => `<th>${esc(k)}</th>`).join("") : ""}<th>Ce qu'ils font mieux que vous</th><th></th></tr>
      ${mine ? `<tr style="background:var(--brand-soft)"><td><b>${esc(current().name)} (vous)</b></td><td><b>${mine.score}</b></td>${Object.values(mine.categories).map((c) => `<td>${c.score}</td>`).join("")}<td></td><td></td></tr>` : ""}
      ${list.map((c) => {
        const better = mine && c.result ? c.result.checks.filter((x) => x.ok && mine.checks.find((m) => m.id === x.id && !m.ok)).map((x) => x.label) : [];
        return `<tr><td><b>${esc(c.name)}</b><br><a href="${esc(c.url)}" target="_blank" rel="noopener" class="muted" style="font-size:13px">${esc(new URL(c.url).hostname)}</a></td>
          <td><b style="color:${ringColor(c.score)}">${c.score}</b></td>
          ${mine && c.result ? Object.keys(mine.categories).map((k) => `<td>${c.result.categories[k]?.score ?? "—"}</td>`).join("") : ""}
          <td style="font-size:13.5px">${better.length ? better.map(esc).join("<br>") : '<span class="muted">Rien de plus que vous</span>'}</td>
          <td><button class="btn btn-ghost btn-sm" data-del="${c.id}">✕</button></td></tr>`;
      }).join("")}</table></div>` : `<div class="card empty"><b>Aucun concurrent suivi</b>Ajoutez jusqu'à 5 concurrents pour comparer vos forces.</div>`}`;
  $("#addC").addEventListener("submit", (e) => { e.preventDefault(); const f = e.currentTarget; busy(f.querySelector("button"), async () => { await api(B("/competitors"), { body: Object.fromEntries(new FormData(f)) }); route(); }, "Analyse…"); });
  $$("[data-del]", v).forEach((b) => b.addEventListener("click", async () => { await api(B("/competitors/" + b.dataset.del), { method: "DELETE" }); route(); }));
};

// ---------- Contenus ----------
const KIND = { post: "Post fiche Google", article: "Article de blog", page_zone: "Page quartier", faq: "FAQ" };
VIEWS.contenus = async () => {
  const v = shell("contenus", "Contenus");
  const list = await api(B("/contents"));
  v.innerHTML = `<div class="card" style="margin-bottom:20px"><form id="gen" class="row">
      <select name="kind" style="width:auto">${Object.entries(KIND).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
      <input name="topic" placeholder="Sujet (facultatif) : ex. offre de rentrée, quartier Croix-Rousse…" style="flex:1">
      <button class="btn btn-primary">Rédiger avec l'IA</button></form></div>
    <div class="stack">${list.length ? list.map((c) => `
      <div class="card" data-id="${c.id}">
        <div class="spread" style="margin-bottom:10px"><div class="row"><span class="pill">${KIND[c.kind] || c.kind}</span><span class="muted" style="font-size:13px">${new Date(c.created_at + "Z").toLocaleDateString("fr-FR")}</span></div>
          <div class="row"><select class="st" style="width:auto;padding:6px 10px">${["brouillon", "valide", "publie"].map((s) => `<option value="${s}" ${c.status === s ? "selected" : ""}>${{ brouillon: "Brouillon", valide: "Validé", publie: "Publié" }[s]}</option>`).join("")}</select>
          <button class="btn btn-ghost btn-sm cp">Copier</button><button class="btn btn-ghost btn-sm sv">Enregistrer</button><button class="btn btn-ghost btn-sm del">✕</button></div></div>
        <input class="tt" value="${esc(c.title)}" style="font-weight:700;margin-bottom:8px">
        <textarea class="bd" style="min-height:200px">${esc(c.body)}</textarea>
      </div>`).join("") : `<div class="card empty"><b>Aucun contenu</b>Choisissez un type et laissez l'IA rédiger une première version. Vous relisez avant publication.</div>`}</div>`;
  $("#gen").addEventListener("submit", (e) => { e.preventDefault(); const f = e.currentTarget; busy(f.querySelector("button"), async () => { await api(B("/contents/generate"), { body: Object.fromEntries(new FormData(f)) }); toast("Contenu rédigé."); route(); }, "Rédaction (jusqu'à 1 min)…"); });
  $$("[data-id]", v).forEach((card) => {
    const id = card.dataset.id;
    const data = () => ({ title: $(".tt", card).value, body: $(".bd", card).value, status: $(".st", card).value });
    $(".sv", card).addEventListener("click", async () => { await api(B("/contents/" + id), { method: "PUT", body: data() }); toast("Enregistré."); });
    $(".st", card).addEventListener("change", async () => { await api(B("/contents/" + id), { method: "PUT", body: data() }); toast("Statut mis à jour."); });
    $(".cp", card).addEventListener("click", () => copy(`${data().title}\n\n${data().body}`));
    $(".del", card).addEventListener("click", async () => { if (confirm("Supprimer ce contenu ?")) { await api(B("/contents/" + id), { method: "DELETE" }); route(); } });
  });
};

// ---------- Avis ----------
VIEWS.avis = async () => {
  const v = shell("avis", "Avis Google", `<button class="btn btn-ghost btn-sm" id="imp">Importer depuis Google</button><button class="btn btn-primary btn-sm" id="tpl">Demander des avis</button>`);
  const list = await api(B("/reviews"));
  v.innerHTML = `<div id="tplBox"></div>
    <div class="cols">
      <div class="card"><h3>Avis reçus</h3>
        ${list.length ? list.map((r) => `<div class="review" data-id="${r.id}">
          <div class="spread"><div><b>${esc(r.author || "Client")}</b> <span class="stars">${stars(r.rating)}</span></div>
            ${r.replied ? '<span class="pill">Répondu</span>' : '<span class="pill warn">À traiter</span>'}</div>
          <p style="margin:6px 0 10px">${esc(r.text) || '<span class="muted">(sans commentaire)</span>'}</p>
          <textarea class="rp" placeholder="Votre réponse…" style="min-height:90px">${esc(r.reply || "")}</textarea>
          <div class="row" style="margin-top:8px"><button class="btn btn-ghost btn-sm ai">Rédiger avec l'IA</button><button class="btn btn-ghost btn-sm cp">Copier</button>
            <button class="btn btn-primary btn-sm ok">${r.replied ? "Mettre à jour" : "Marquer comme répondu"}</button><button class="btn btn-ghost btn-sm del">✕</button></div>
        </div>`).join("") : '<div class="empty"><b>Aucun avis</b>Importez vos avis Google ou ajoutez-les à droite.</div>'}
      </div>
      <div class="card"><h3>Ajouter un avis</h3><form id="addR">
        <div class="field"><label>Auteur<input name="author"></label></div>
        <div class="field"><label>Note<select name="rating"></label>${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${stars(n)}</option>`).join("")}</select></div>
        <div class="field"><label>Texte de l'avis<textarea name="text"></textarea></label></div>
        <button class="btn btn-ghost">Ajouter</button></form>
        <p class="muted" style="font-size:13px;margin:12px 0 0">Copiez la réponse générée puis collez-la dans votre fiche Google. La publication directe arrive avec la connexion Google Business Profile.</p></div>
    </div>`;
  $("#addR").addEventListener("submit", async (e) => { e.preventDefault(); await api(B("/reviews"), { body: Object.fromEntries(new FormData(e.currentTarget)) }).catch((x) => toast(x.message, true)); route(); });
  $("#imp").addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await api(B("/reviews/import"), { method: "POST" }); toast(`${r.added} avis importé(s).`); route(); }, "Import…"));
  $("#tpl").addEventListener("click", (e) => busy(e.currentTarget, async () => {
    const t = await api(B("/reviews/request-templates"), { method: "POST" });
    $("#tplBox").innerHTML = `<div class="card" style="margin-bottom:20px"><h3>Messages prêts à envoyer</h3><div class="grid-2">
      <div><label>SMS<textarea id="sms">${esc(t.sms)}</textarea></label><div class="row" style="margin-top:8px"><button class="btn btn-ghost btn-sm" id="cpS">Copier</button><a class="btn btn-ghost btn-sm" id="sendS" href="#">Ouvrir dans Messages</a></div></div>
      <div><label>Email<input id="eS" value="${esc(t.email_subject)}" style="margin-bottom:8px"></label><textarea id="eB">${esc(t.email_body)}</textarea><div class="row" style="margin-top:8px"><button class="btn btn-ghost btn-sm" id="cpE">Copier</button><a class="btn btn-ghost btn-sm" id="sendE" href="#">Ouvrir dans ma messagerie</a></div></div>
    </div>${current().google_review_url ? "" : '<p class="error">Ajoutez votre lien d\'avis Google dans Réglages pour qu\'il soit inséré automatiquement.</p>'}</div>`;
    $("#cpS").onclick = () => copy($("#sms").value);
    $("#cpE").onclick = () => copy(`${$("#eS").value}\n\n${$("#eB").value}`);
    $("#sendS").onclick = (ev) => { ev.preventDefault(); location.href = "sms:?&body=" + encodeURIComponent($("#sms").value); };
    $("#sendE").onclick = (ev) => { ev.preventDefault(); location.href = `mailto:?subject=${encodeURIComponent($("#eS").value)}&body=${encodeURIComponent($("#eB").value)}`; };
  }, "Rédaction…"));
  $$(".review[data-id]", v).forEach((card) => {
    const id = card.dataset.id;
    $(".ai", card).addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await api(B(`/reviews/${id}/reply`), { method: "POST" }); $(".rp", card).value = r.reply; }, "Rédaction…"));
    $(".cp", card).addEventListener("click", () => copy($(".rp", card).value));
    $(".ok", card).addEventListener("click", async () => { await api(B("/reviews/" + id), { method: "PUT", body: { reply: $(".rp", card).value, replied: true } }); toast("Avis marqué comme traité."); route(); });
    $(".del", card).addEventListener("click", async () => { await api(B("/reviews/" + id), { method: "DELETE" }); route(); });
  });
};

// ---------- Visibilité IA ----------
VIEWS.ia = async () => {
  const v = shell("ia", "Visibilité dans les IA");
  const b = current();
  const list = await api(B("/geo"));
  const sugg = [
    `Quel est le meilleur ${b.activity} à ${b.city} ?`,
    `Je cherche un ${b.activity} de confiance à ${b.city}, tu me conseilles qui ?`,
    `${b.activity} ${b.city} avis`,
  ];
  const cited = list.filter((g) => g.cited).length;
  v.innerHTML = `<div class="cols">
    <div class="card"><h3>Poser la question d'un client</h3>
      <form id="geoF" class="row"><input name="query" value="${esc(sugg[0])}" style="flex:1"><button class="btn btn-primary">Tester</button></form>
      <div class="row" style="margin-top:10px">${sugg.map((s) => `<button type="button" class="btn btn-ghost btn-sm sg">${esc(s)}</button>`).join("")}</div>
      <p class="muted" style="font-size:13px;margin:12px 0 0">L'assistant répond comme à un vrai client (avec recherche web quand votre clé le permet, sinon avec ses connaissances). On détecte si ${esc(b.name)} est recommandé, et à quel rang.</p>
    </div>
    <div class="card"><h3>Résumé</h3>
      <div class="value" style="font:800 40px var(--display)">${list.length ? Math.round((cited / list.length) * 100) + " %" : "—"}</div>
      <p class="muted">des requêtes testées vous citent (${cited}/${list.length}).</p>
      <h3 style="margin-top:14px">Pour être davantage cité</h3>
      <ul style="padding-left:18px;margin:0;font-size:14.5px;color:var(--ink-2)"><li>Une FAQ avec balisage FAQPage sur votre site</li><li>Nom, adresse, téléphone identiques partout</li><li>Des avis récents qui citent vos services</li><li>Un fichier /llms.txt qui décrit votre activité</li></ul>
    </div></div>
    <div class="card" style="margin-top:20px"><h3>Historique</h3>
      ${list.length ? `<table class="table"><tr><th>Question</th><th>Résultat</th><th>Entreprises recommandées</th><th></th></tr>${list.map((g, i) => `<tr>
        <td>${esc(g.query)}<br><span class="muted" style="font-size:12.5px">${esc(g.engine)} · ${new Date(g.created_at + "Z").toLocaleString("fr-FR")}</span></td>
        <td>${g.cited ? `<span class="pill">Cité${g.rank ? " · " + g.rank + "e" : ""}</span>` : '<span class="pill ko">Non cité</span>'}</td>
        <td style="font-size:13.5px">${g.mentioned.slice(0, 5).map((m, j) => `${j + 1}. ${esc(m.name)}`).join("<br>") || "—"}</td>
        <td><button class="btn btn-ghost btn-sm ans" data-i="${i}">Réponse</button></td></tr>
        <tr hidden id="ans${i}"><td colspan="4"><div class="geo-answer">${esc(g.answer)}</div></td></tr>`).join("")}</table>`
        : '<div class="empty"><b>Aucun test</b>Lancez votre premier test ci-dessus.</div>'}
    </div>`;
  $$(".sg", v).forEach((s) => s.addEventListener("click", () => { $("#geoF input").value = s.textContent; }));
  $$(".ans", v).forEach((s) => s.addEventListener("click", () => { const r = $("#ans" + s.dataset.i); r.hidden = !r.hidden; }));
  $("#geoF").addEventListener("submit", (e) => { e.preventDefault(); const f = e.currentTarget; busy(f.querySelector("button"), async () => {
    const r = await api(B("/geo/check"), { body: Object.fromEntries(new FormData(f)) });
    toast(r.cited ? `Bonne nouvelle : vous êtes cité${r.rank ? " (" + r.rank + "e)" : ""}.` : "Vous n'êtes pas encore cité sur cette question.");
    route();
  }, "Recherche (1 à 2 min)…"); });
};

// ---------- Rapport ----------
VIEWS.rapport = async () => {
  const v = shell("rapport", "Rapport mensuel");
  const u = S.user;
  v.innerHTML = `<div class="cols"><div class="card"><h3>Rapport de ${esc(current().name)}</h3>
      <p class="muted">Score, positions, avis, visibilité IA et priorités du mois. Ouvrez-le puis « Télécharger en PDF » pour l'envoyer.</p>
      <a class="btn btn-primary" href="/rapport/${S.bid}" target="_blank">Ouvrir le rapport</a></div>
    <div class="card"><h3>Marque blanche</h3>
      ${u.plan === "agence" ? `<form id="ag"><div class="field"><label>Nom de votre agence<input name="agency_name" value="${esc(u.agency_name)}"></label></div>
        <div class="field"><label>Couleur<input name="agency_color" type="color" value="${esc(u.agency_color || "#0f766e")}" style="height:44px;padding:4px"></label></div>
        <button class="btn btn-ghost">Enregistrer</button></form>`
        : '<p class="muted">Avec l\'offre Agence, vos rapports portent votre nom et vos couleurs.</p><a class="btn btn-ghost" href="#abonnement">Voir l\'offre Agence</a>'}
    </div></div>`;
  $("#ag")?.addEventListener("submit", async (e) => { e.preventDefault(); await api("/api/me/agency", { method: "PUT", body: Object.fromEntries(new FormData(e.currentTarget)) }); S.user = (await api("/api/me")).user; toast("Enregistré."); });
};

// ---------- Abonnement ----------
VIEWS.abonnement = async () => {
  const v = shell("abonnement", "Abonnement");
  S.plans ||= await api("/api/plans");
  const pending = JSON.parse(sessionStorage.getItem("lb_plan") || "null");
  sessionStorage.removeItem("lb_plan");
  let period = pending?.period || "mensuel";
  const draw = () => {
    v.innerHTML = `<p>Offre actuelle : <b>${esc(planLabel(S.user.plan))}</b>${S.plans.stripe ? "" : ' <span class="pill warn">Paiement en mode démo (Stripe non configuré)</span>'}</p>
      <div class="toggle"><button data-p="mensuel" class="${period === "mensuel" ? "on" : ""}">Mensuel</button><button data-p="annuel" class="${period === "annuel" ? "on" : ""}">Annuel <span class="save">2 mois offerts</span></button></div>
      <div class="plans">${S.plans.plans.map((p) => `<div class="plan ${p.id === (pending?.plan || "pro") ? "rec" : ""}">
        <h3>${esc(p.name)}</h3><p class="muted" style="margin:0">${esc(p.tagline)}</p>
        <div class="price">${period === "annuel" ? p.yearlyPerMonth : p.monthly} €<small> / mois HT</small></div>
        <div class="muted" style="font-size:13.5px">${period === "annuel" ? `facturé ${p.yearly} € par an` : "sans engagement"}</div>
        <ul>${p.features.map((f) => `<li ${f.endsWith(":") ? "data-head" : ""}>${esc(f)}</li>`).join("")}</ul>
        ${S.user.plan === p.id ? '<span class="btn btn-ghost" style="cursor:default">Offre actuelle</span>' : `<button class="btn btn-primary" data-plan="${p.id}">Choisir ${esc(p.name)}</button>`}
      </div>`).join("")}</div>`;
    $$(".toggle button", v).forEach((b) => b.addEventListener("click", () => { period = b.dataset.p; draw(); }));
    $$("[data-plan]", v).forEach((b) => b.addEventListener("click", () => busy(b, async () => {
      const r = await api("/api/billing/checkout", { body: { plan: b.dataset.plan, period } });
      if (r.url) location.href = r.url;
      else { toast("Offre activée (mode démo)."); await boot(); }
    }, "Redirection…")));
  };
  draw();
};

// ---------- Réglages ----------
VIEWS.reglages = async () => {
  const v = shell("reglages", "Réglages");
  const b = current();
  v.innerHTML = `<div class="card" style="margin-bottom:20px"><h3>${esc(b.name)}</h3><form id="eb">${businessForm(b)}
      <div class="row"><button class="btn btn-primary">Enregistrer</button><button type="button" class="btn btn-ghost" id="delB" style="color:var(--ko)">Supprimer cet établissement</button></div></form></div>
    <div class="cols" style="grid-template-columns:1fr 1fr">
      <div class="card"><h3>Ajouter un établissement</h3><p class="muted">${S.businesses.length}/${S.limits.maxBusinesses} utilisés avec votre offre.</p><button class="btn btn-ghost" id="addB">Nouvel établissement</button></div>
      <div class="card"><h3>Compte</h3><p class="muted">${esc(S.user.email)}</p><button class="btn btn-ghost" id="out">Se déconnecter</button></div>
    </div><div id="newB"></div>`;
  $("#eb").addEventListener("submit", (e) => { e.preventDefault(); const f = e.currentTarget; busy(f.querySelector("button"), async () => {
    await api(B(""), { method: "PUT", body: Object.fromEntries(new FormData(f)) }); S.businesses = await api("/api/businesses"); toast("Enregistré."); route(); }); });
  $("#delB").addEventListener("click", async () => {
    if (!confirm(`Supprimer définitivement « ${b.name} » et toutes ses données (audits, contenus, avis) ? Cette action est irréversible.`)) return;
    await api(B(""), { method: "DELETE" }); localStorage.removeItem("lb_bid"); S.bid = null; boot();
  });
  $("#addB").addEventListener("click", () => {
    $("#newB").innerHTML = `<div class="card" style="margin-top:20px"><h3>Nouvel établissement</h3><form id="nb">${businessForm()}<button class="btn btn-primary">Créer</button></form></div>`;
    $("#nb").addEventListener("submit", (e) => { e.preventDefault(); const f = e.currentTarget; busy(f.querySelector("button"), async () => {
      const nb = await api("/api/businesses", { body: Object.fromEntries(new FormData(f)) }); S.bid = nb.id; localStorage.setItem("lb_bid", nb.id);
      if (nb.website) await api(B("/audit"), { method: "POST" }).catch(() => {}); location.hash = "tableau"; boot(); }, "Création…"); });
    $("#nb").scrollIntoView({ behavior: "smooth" });
  });
  $("#out").addEventListener("click", async () => { await api("/api/auth/logout", { method: "POST" }); location.href = "/"; });
};

boot().catch((e) => { root.innerHTML = `<div class="auth"><div class="card"><b>Erreur de chargement</b><p class="error">${esc(e.message)}</p></div></div>`; });
