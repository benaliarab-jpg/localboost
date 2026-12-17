// Audit SEO local réel : récupère la page, l'analyse et calcule un score pondéré.
import * as cheerio from "cheerio";
import { lookup } from "node:dns/promises";
import net from "node:net";

const UA = "LocalBoostBot/1.0 (+audit SEO local)";
const MAX_BYTES = 3_000_000;

// --- Protection SSRF : on ne récupère que des hôtes publics en http(s). ---
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 10 || a === 127 || a === 0 || a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateIp(v6.slice(7));
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

export function normalizeUrl(input) {
  let s = String(input || "").trim();
  if (!s) throw new Error("Indiquez l'adresse de votre site.");
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  const u = new URL(s);
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Adresse invalide.");
  if (!u.hostname.includes(".")) throw new Error("Adresse invalide : ajoutez le domaine complet (ex. monsite.fr).");
  return u;
}

async function assertPublic(u) {
  const addrs = await lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error(`Le site ${u.hostname} est introuvable.`);
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error("Adresse non autorisée.");
}

async function safeFetch(url, { timeout = 12000, maxRedirects = 4 } = {}) {
  let current = new URL(url);
  for (let i = 0; i <= maxRedirects; i++) {
    await assertPublic(current);
    const started = Date.now();
    const res = await fetch(current, {
      redirect: "manual",
      headers: { "user-agent": UA, accept: "text/html,*/*" },
      signal: AbortSignal.timeout(timeout),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current);
      if (!["http:", "https:"].includes(current.protocol)) throw new Error("Redirection invalide.");
      continue;
    }
    const reader = res.body?.getReader();
    const chunks = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) { await reader.cancel(); break; }
        chunks.push(value);
      }
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return { res, text, finalUrl: current, ms: Date.now() - started, bytes: size };
  }
  throw new Error("Trop de redirections.");
}

async function exists(url) {
  try {
    const { res, text } = await safeFetch(url, { timeout: 6000 });
    return res.ok && text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

async function pageSpeed(url) {
  const key = process.env.PAGESPEED_API_KEY ? `&key=${process.env.PAGESPEED_API_KEY}` : "";
  try {
    const r = await fetch(
      `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&category=performance${key}`,
      { signal: AbortSignal.timeout(Number(process.env.PAGESPEED_TIMEOUT_MS || 25000)) },
    );
    if (!r.ok) return null;
    const j = await r.json();
    const lh = j.lighthouseResult;
    return {
      score: Math.round((lh?.categories?.performance?.score ?? 0) * 100),
      lcp: lh?.audits?.["largest-contentful-paint"]?.displayValue,
      cls: lh?.audits?.["cumulative-layout-shift"]?.displayValue,
    };
  } catch {
    return null;
  }
}

const norm = (s) =>
  String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const has = (hay, needle) => !!needle && norm(hay).includes(norm(needle));

function jsonLdTypes($) {
  const types = [];
  const nodes = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).contents().text());
      const walk = (n) => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (n && typeof n === "object") {
          if (n["@type"]) {
            [].concat(n["@type"]).forEach((t) => types.push(String(t)));
            nodes.push(n);
          }
          if (n["@graph"]) walk(n["@graph"]);
        }
      };
      walk(data);
    } catch { /* JSON-LD invalide : ignoré */ }
  });
  return { types, nodes };
}

const LOCAL_TYPES = /LocalBusiness|Store|Restaurant|Dentist|Physician|Attorney|Accounting|AutoRepair|Plumber|Electrician|RealEstateAgent|HealthAndBeautyBusiness|ExerciseGym|SportsActivityLocation|ProfessionalService|HomeAndConstructionBusiness|MedicalBusiness|LodgingBusiness|FoodEstablishment|DrivingSchool|TaxiService|TravelAgency|EducationalOrganization/i;

/**
 * Lance l'audit. `ctx` = { city, activity, name } pour vérifier la pertinence locale.
 * `withSpeed` = interroge PageSpeed Insights (plus lent, plus précis).
 */
export async function runAudit(input, ctx = {}, { withSpeed = true } = {}) {
  const url = normalizeUrl(input);
  const speedPromise = withSpeed ? pageSpeed(url.href) : Promise.resolve(null);
  const { res, text: html, finalUrl, ms, bytes } = await safeFetch(url.href);
  if (!res.ok) throw new Error(`Le site répond avec une erreur ${res.status}.`);

  const $ = cheerio.load(html);
  const origin = finalUrl.origin;
  const [robots, sitemap, llms, speed] = await Promise.all([
    exists(origin + "/robots.txt"),
    exists(origin + "/sitemap.xml"),
    exists(origin + "/llms.txt"),
    speedPromise,
  ]);

  const title = $("title").first().text().trim();
  const desc = $('meta[name="description"]').attr("content")?.trim() || "";
  const h1s = $("h1").map((_, e) => $(e).text().trim()).get().filter(Boolean);
  const bodyText = $("body").text().replace(/\s+/g, " ");
  const words = bodyText.split(" ").filter((w) => w.length > 2).length;
  const imgs = $("img");
  const imgsWithAlt = imgs.filter((_, e) => ($(e).attr("alt") || "").trim().length > 0).length;
  const { types, nodes } = jsonLdTypes($);
  const localNode = nodes.find((n) => LOCAL_TYPES.test([].concat(n["@type"]).join(" ")));
  const hasTel = $('a[href^="tel:"]').length > 0 || /(?:\+33|0)\s?[1-9](?:[\s.-]?\d{2}){4}/.test(bodyText);
  const hasPostal = /\b\d{5}\b/.test(bodyText) && /(rue|avenue|bd|boulevard|place|chemin|route|allée|quai|cours)/i.test(bodyText);
  const hasMap = /google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|openstreetmap/i.test(html);
  const robotsMeta = $('meta[name="robots"]').attr("content") || "";
  const internalLinks = new Set(
    $("a[href]").map((_, e) => {
      try {
        const u = new URL($(e).attr("href"), finalUrl);
        return u.origin === origin ? u.pathname : null;
      } catch { return null; }
    }).get().filter(Boolean),
  ).size;
  const city = ctx.city?.trim();
  const activity = ctx.activity?.trim();

  const checks = [];
  const add = (category, id, label, weight, ok, detail, fix) =>
    checks.push({ category, id, label, weight, ok: !!ok, detail, fix });

  // Technique
  add("Technique", "https", "Site sécurisé (HTTPS)", 5, finalUrl.protocol === "https:",
    finalUrl.protocol, "Activez un certificat SSL (gratuit chez la plupart des hébergeurs).");
  add("Technique", "indexable", "Page indexable par Google", 10, !/noindex/i.test(robotsMeta),
    robotsMeta || "aucune balise robots bloquante", "Retirez la balise « noindex » de la page d'accueil.");
  add("Technique", "mobile", "Adapté au mobile (viewport)", 6, $('meta[name="viewport"]').length > 0,
    null, "Ajoutez la balise meta viewport pour l'affichage mobile.");
  add("Technique", "weight", "Page légère et rapide à charger", 5, bytes < 1_500_000 && ms < 2500,
    `${Math.round(bytes / 1024)} Ko, ${ms} ms`, "Compressez les images et réduisez les scripts.");
  if (speed) {
    add("Technique", "pagespeed", "Performance mobile (Google PageSpeed)", 10, speed.score >= 60,
      `${speed.score}/100${speed.lcp ? ` · LCP ${speed.lcp}` : ""}`, "Optimisez les images (WebP), le cache et les scripts tiers.");
  }
  add("Technique", "sitemap", "Plan du site (sitemap.xml)", 3, !!sitemap, null,
    "Créez un sitemap.xml et déclarez-le dans Google Search Console.");
  add("Technique", "robots", "Fichier robots.txt", 2, !!robots, null, "Ajoutez un robots.txt qui pointe vers le sitemap.");

  // Contenu & mots-clés
  add("Contenu", "title", "Balise titre présente et bien dimensionnée", 6, title.length >= 25 && title.length <= 65,
    title ? `« ${title} » (${title.length} car.)` : "absente", "Titre de 30 à 60 caractères : activité + ville + marque.");
  if (city) add("Contenu", "title_city", `La ville (${city}) apparaît dans le titre`, 8, has(title, city),
    null, `Ajoutez « ${city} » dans le titre de la page d'accueil.`);
  if (activity) add("Contenu", "title_activity", `L'activité (${activity}) apparaît dans le titre`, 5,
    has(title, activity) || has(title, activity.split(" ")[0]), null, `Ajoutez « ${activity} » dans le titre.`);
  add("Contenu", "desc", "Méta-description présente", 5, desc.length >= 70 && desc.length <= 170,
    desc ? `${desc.length} caractères` : "absente", "Rédigez une description de 120 à 160 caractères avec ville et appel à l'action.");
  add("Contenu", "h1", "Un titre principal H1 unique", 5, h1s.length === 1,
    h1s.length ? `${h1s.length} H1 : « ${h1s[0].slice(0, 60)} »` : "aucun H1", "Un seul H1 par page, qui décrit votre activité et votre ville.");
  if (city) add("Contenu", "h1_city", "Le H1 ou le contenu cite votre ville", 4,
    h1s.some((h) => has(h, city)) || (norm(bodyText).split(norm(city)).length - 1) >= 3,
    null, `Citez « ${city} » et vos quartiers dans le H1 et le texte.`);
  add("Contenu", "words", "Contenu suffisant (300 mots ou plus)", 5, words >= 300, `${words} mots`,
    "Enrichissez la page : services, zone d'intervention, FAQ, avis.");
  add("Contenu", "alts", "Images décrites (attribut alt)", 4, imgs.length === 0 || imgsWithAlt / imgs.length >= 0.8,
    `${imgsWithAlt}/${imgs.length} images`, "Décrivez chaque image (ex. « cabinet d'ostéopathie à Lyon 3 »).");
  add("Contenu", "links", "Maillage interne (pages services, zones)", 4, internalLinks >= 8,
    `${internalLinks} liens internes`, "Créez une page par service et par ville/quartier desservi.");

  // Signaux locaux
  add("Local", "schema", "Données structurées « LocalBusiness »", 10, !!localNode,
    types.length ? `types trouvés : ${[...new Set(types)].slice(0, 5).join(", ")}` : "aucun JSON-LD",
    "Ajoutez un JSON-LD LocalBusiness (nom, adresse, téléphone, horaires, géo).");
  add("Local", "schema_nap", "Adresse et téléphone dans les données structurées", 4,
    !!(localNode && localNode.address && localNode.telephone), null,
    "Complétez « address » et « telephone » dans le JSON-LD.");
  add("Local", "tel", "Téléphone cliquable visible", 6, hasTel, null, "Affichez votre numéro en lien « tel: » en haut de page.");
  add("Local", "address", "Adresse postale visible", 5, hasPostal, null, "Affichez l'adresse complète (rue, code postal, ville) dans le pied de page.");
  add("Local", "map", "Carte ou lien Google Maps", 4, hasMap, null, "Intégrez la carte Google Maps de votre fiche.");
  add("Local", "reviews", "Avis clients mis en avant", 3,
    /avis|témoignage|review|★|étoiles/i.test(bodyText) || types.some((t) => /Review|AggregateRating/i.test(t)),
    null, "Affichez vos avis Google sur le site (et le balisage AggregateRating).");
  add("Local", "og", "Aperçu de partage (Open Graph)", 2, $('meta[property="og:title"]').length > 0, null,
    "Ajoutez les balises og:title, og:description, og:image.");

  // Visibilité IA
  add("IA", "faq", "FAQ structurée (réponses citables par les IA)", 4,
    types.some((t) => /FAQPage/i.test(t)) || /questions fréquentes|faq/i.test(bodyText), null,
    "Ajoutez une FAQ avec balisage FAQPage : les IA reprennent ces réponses.");
  add("IA", "llms", "Fichier llms.txt pour les assistants IA", 2, !!llms, null,
    "Publiez un /llms.txt qui résume votre activité, vos services et votre zone.");
  add("IA", "entity", "Identité claire (nom, activité, ville au même endroit)", 4,
    !!(localNode && localNode.name) || (has(bodyText, ctx.name) && has(bodyText, city)), null,
    "Répétez nom + activité + ville de manière cohérente (site, fiche Google, annuaires).");

  const total = checks.reduce((s, c) => s + c.weight, 0);
  const earned = checks.reduce((s, c) => s + (c.ok ? c.weight : 0), 0);
  const score = Math.round((earned / total) * 100);
  const categories = {};
  for (const c of checks) {
    const k = (categories[c.category] ||= { earned: 0, total: 0 });
    k.total += c.weight;
    if (c.ok) k.earned += c.weight;
  }
  for (const k of Object.values(categories)) k.score = Math.round((k.earned / k.total) * 100);

  return {
    url: finalUrl.href,
    fetchedAt: new Date().toISOString(),
    score,
    categories,
    speed,
    page: { title, description: desc, h1: h1s[0] || null, words, responseMs: ms, sizeKb: Math.round(bytes / 1024) },
    checks,
    priorities: checks.filter((c) => !c.ok).sort((a, b) => b.weight - a.weight).slice(0, 5),
  };
}
