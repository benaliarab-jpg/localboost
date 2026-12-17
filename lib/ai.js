// Fonctions IA : mots-clés, contenus, réponses aux avis, mesure de visibilité IA.
// Deux moteurs : Claude (Anthropic) et Gemini (Google AI Studio).
// AI_PROVIDER = auto (défaut : Claude puis Gemini si Claude est indisponible) | claude | gemini.
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI, ApiError as GeminiApiError } from "@google/genai";

export class AiError extends Error {
  constructor(message, { unavailable = false } = {}) {
    super(message);
    this.unavailable = unavailable; // vrai = moteur non utilisable (clé, crédit) : on essaie le suivant
  }
}

// ---------- Moteur Claude ----------
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
let claudeClient;
const claudeOk = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);
// Le repli serveur relance la requête sur un autre modèle si celui-ci refuse.
const CLAUDE_BASE = () => ({
  model: CLAUDE_MODEL,
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
});

function claudeError(err) {
  if (err instanceof AiError) return err;
  if (err instanceof Anthropic.AuthenticationError)
    return new AiError("Claude : clé ANTHROPIC_API_KEY invalide.", { unavailable: true });
  if (err instanceof Anthropic.PermissionDeniedError)
    return new AiError("Claude : accès refusé pour cette clé.", { unavailable: true });
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message))
    return new AiError("Claude : plus de crédit sur le compte Anthropic (Console → Billing).", { unavailable: true });
  if (err instanceof Anthropic.RateLimitError) return new AiError("Claude momentanément saturé, réessayez dans une minute.");
  if (err instanceof Anthropic.BadRequestError) return new AiError("Requête refusée par Claude : " + err.message);
  if (err instanceof Anthropic.APIError) return new AiError(`Erreur Claude (${err.status}).`);
  if (/credential|api key|apiKey|authToken/i.test(String(err?.message)))
    return new AiError("Claude non configuré.", { unavailable: true });
  return new AiError("Erreur Claude : " + (err?.message || err));
}

function claudeText(msg) {
  if (msg.stop_reason === "refusal") throw new AiError("L'IA a refusé cette demande.");
  return msg.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
}

const claude = {
  name: "Claude",
  available: claudeOk,
  async ask({ system, prompt, effort = "low", schema }) {
    try {
      const msg = await (claudeClient ||= new Anthropic()).beta.messages.create({
        ...CLAUDE_BASE(),
        max_tokens: 16000,
        output_config: schema ? { effort, format: { type: "json_schema", schema } } : { effort },
        system,
        messages: [{ role: "user", content: prompt }],
      });
      const text = claudeText(msg);
      return schema ? JSON.parse(text) : text;
    } catch (e) {
      throw claudeError(e);
    }
  },
  // Réponse d'assistant avec recherche web, comme pour un vrai client.
  async searchAnswer(question, city) {
    try {
      const messages = [{ role: "user", content: question }];
      let msg;
      for (let i = 0; i < 3; i++) {
        msg = await (claudeClient ||= new Anthropic()).beta.messages.create({
          ...CLAUDE_BASE(),
          max_tokens: 16000,
          output_config: { effort: "low" },
          tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 4, user_location: { type: "approximate", city, country: "FR" } }],
          messages,
        });
        if (msg.stop_reason !== "pause_turn") break;
        messages.push({ role: "assistant", content: msg.content });
      }
      return { text: claudeText(msg), engine: "Claude" };
    } catch (e) {
      throw claudeError(e);
    }
  },
};

// ---------- Moteur Gemini ----------
// Plusieurs modèles, essayés dans l'ordre : si l'un est saturé (503), lent ou retiré, on passe au suivant
// et on le met de côté 10 minutes.
const GEMINI_MODELS = (process.env.GEMINI_MODELS || process.env.GEMINI_MODEL || "gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite")
  .split(",").map((m) => m.trim()).filter(Boolean);
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 45000);
const cooldown = new Map(); // modèle -> date jusqu'à laquelle on l'évite
let geminiSearchBlockedUntil = 0;
let geminiClient;
const geminiOk = () => !!process.env.GEMINI_API_KEY;
const getGemini = () => (geminiClient ||= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const statusOf = (err) => (err instanceof GeminiApiError ? err.status : null);
const isTimeout = (err) => err?.name === "AbortError" || /aborted/i.test(String(err?.message));

function geminiError(err) {
  if (err instanceof AiError) return err;
  const status = statusOf(err);
  if (status === 400 && /api key/i.test(err.message)) return new AiError("Gemini : clé GEMINI_API_KEY invalide.", { unavailable: true });
  if (status === 401 || status === 403) return new AiError("Gemini : accès refusé pour cette clé.", { unavailable: true });
  if (status === 429) return new AiError("Gemini : quota atteint (offre gratuite limitée), réessayez plus tard.");
  if (status === 503 || isTimeout(err)) return new AiError("Gemini est saturé en ce moment, réessayez dans quelques minutes.");
  if (status === 404) return new AiError("Gemini : aucun modèle disponible (variable GEMINI_MODELS).", { unavailable: true });
  if (status) return new AiError(`Erreur Gemini (${status}) : ${err.message}`);
  return new AiError("Erreur Gemini : " + (err?.message || err));
}

function geminiText(res) {
  const text = res.text?.trim();
  if (!text) throw new AiError(`Gemini n'a pas répondu (${res.candidates?.[0]?.finishReason || res.promptFeedback?.blockReason || "réponse vide"}).`);
  return text;
}

async function geminiGenerate(contents, config) {
  const now = Date.now();
  const models = GEMINI_MODELS.filter((m) => !(cooldown.get(m) > now));
  let last;
  for (const model of models.length ? models : GEMINI_MODELS) {
    try {
      const res = await getGemini().models.generateContent({
        model,
        contents,
        config: { ...config, abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS) },
      });
      return geminiText(res);
    } catch (e) {
      last = e;
      const s = statusOf(e);
      if (s === 503 || s === 429 || s === 404 || isTimeout(e)) {
        // 404 : modèle retiré (1 jour) · 429 : quota par minute (65 s) · 503/délai : saturé (10 min)
        cooldown.set(model, Date.now() + (s === 404 ? 864e5 : s === 429 ? 65e3 : 10 * 60e3));
        continue; // modèle suivant
      }
      throw geminiError(e);
    }
  }
  // Tous saturés : une seconde chance sur le dernier modèle (le plus léger) après une courte pause.
  if ([503, 429].includes(statusOf(last)) || isTimeout(last)) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const res = await getGemini().models.generateContent({
        model: GEMINI_MODELS.at(-1),
        contents,
        config: { ...config, abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS) },
      });
      return geminiText(res);
    } catch (e) {
      last = e;
    }
  }
  throw geminiError(last);
}

const gemini = {
  name: "Gemini",
  available: geminiOk,
  async ask({ system, prompt, schema }) {
    const text = await geminiGenerate(prompt, {
      systemInstruction: system,
      ...(schema ? { responseMimeType: "application/json", responseJsonSchema: schema } : {}),
    });
    if (!schema) return text;
    try { return JSON.parse(text); } catch { throw new AiError("Gemini a renvoyé une réponse illisible, réessayez."); }
  },
  // Avec recherche Google ; si elle n'est pas incluse dans le quota (offre gratuite), réponse sans recherche,
  // signalée par le nom du moteur.
  async searchAnswer(question) {
    if (!(geminiSearchBlockedUntil > Date.now())) {
      try {
        return { text: await geminiGenerate(question, { tools: [{ googleSearch: {} }] }), engine: "Gemini" };
      } catch (e) {
        if (!/quota/i.test(e.message)) throw e;
        geminiSearchBlockedUntil = Date.now() + 3600e3; // on ne réessaie la recherche qu'une heure plus tard
        cooldown.clear(); // le quota de recherche ne concerne pas les réponses simples
      }
    }
    return { text: await geminiGenerate(question, {}), engine: "Gemini (sans recherche web)" };
  },
};

// ---------- Choix du moteur ----------
function engines() {
  const pref = (process.env.AI_PROVIDER || "auto").toLowerCase();
  const list = pref === "gemini" ? [gemini] : pref === "claude" ? [claude] : [claude, gemini];
  const ready = list.filter((e) => e.available());
  if (!ready.length)
    throw new AiError("IA non configurée : ajoutez ANTHROPIC_API_KEY ou GEMINI_API_KEY dans le fichier .env puis redémarrez.");
  return ready;
}

// Essaie chaque moteur dans l'ordre ; passe au suivant seulement s'il est inutilisable (clé, crédit).
async function withEngine(fn) {
  const errors = [];
  for (const engine of engines()) {
    try {
      return { engine: engine.name, value: await fn(engine) };
    } catch (e) {
      if (!(e instanceof AiError && e.unavailable)) throw e;
      errors.push(e.message);
    }
  }
  throw new AiError("IA indisponible. " + errors.join(" · "));
}

const ask = async (opts) => (await withEngine((e) => e.ask(opts))).value;
const askJson = async (opts) => (await withEngine((e) => e.ask(opts))).value;

export function activeEngines() {
  try { return engines().map((e) => e.name); } catch { return []; }
}

const SYSTEM =
  "Tu es un expert du référencement local en France (Google, fiche Google Business Profile, Google Maps, et visibilité dans les assistants IA). " +
  "Tu écris en français naturel, concret, sans jargon, sans superlatifs creux ni promesses invérifiables. " +
  "Tu n'inventes jamais de chiffres, d'avis, de prix ou de distinctions sur l'entreprise.";

const describe = (b) =>
  `Entreprise : ${b.name}\nActivité : ${b.activity}\nVille : ${b.city}` +
  (b.neighborhoods ? `\nQuartiers / communes desservis : ${b.neighborhoods}` : "") +
  (b.address ? `\nAdresse : ${b.address}` : "") +
  (b.phone ? `\nTéléphone : ${b.phone}` : "") +
  (b.website ? `\nSite : ${b.website}` : "");

export async function suggestKeywords(b) {
  const out = await askJson({
    system: SYSTEM,
    prompt:
      `${describe(b)}\n\nPropose 20 mots-clés de recherche locale que de vrais clients tapent sur Google ou demandent à une IA pour trouver ce type d'entreprise dans cette zone. ` +
      "Mélange : activité + ville, activité + quartier, services précis + ville, requêtes « près de moi », questions. " +
      "intent = transactionnel | informationnel | navigation. priority = 1 (fort potentiel) à 3.",
    schema: {
      type: "object",
      properties: {
        keywords: {
          type: "array",
          items: {
            type: "object",
            properties: {
              keyword: { type: "string" },
              intent: { type: "string", enum: ["transactionnel", "informationnel", "navigation"] },
              priority: { type: "integer", enum: [1, 2, 3] },
            },
            required: ["keyword", "intent", "priority"],
            additionalProperties: false,
          },
        },
      },
      required: ["keywords"],
      additionalProperties: false,
    },
  });
  return out.keywords;
}

const KINDS = {
  post: "un post pour la fiche Google Business Profile (100 à 250 mots, un appel à l'action final, 2 ou 3 emojis maximum)",
  article: "un article de blog optimisé SEO local (800 à 1100 mots, en Markdown avec ## sous-titres, une FAQ de 3 questions à la fin)",
  page_zone: "une page de site dédiée à un quartier ou une commune desservie (500 à 700 mots, Markdown, sous-titres, éléments concrets de la zone sans inventer d'adresses)",
  faq: "une FAQ de 8 questions/réponses courtes que les clients posent vraiment, en Markdown (### Question puis réponse)",
};

export async function generateContent(b, kind, topic) {
  if (!KINDS[kind]) throw new AiError("Type de contenu inconnu.");
  return askJson({
    system: SYSTEM,
    effort: "medium",
    prompt:
      `${describe(b)}\n\nRédige ${KINDS[kind]}.` +
      (topic ? `\nSujet souhaité : ${topic}` : "\nChoisis toi-même le sujet le plus utile pour attirer des clients locaux.") +
      "\nIntègre naturellement la ville et l'activité. Pas de contenu générique interchangeable.",
    schema: {
      type: "object",
      properties: { title: { type: "string" }, body: { type: "string" } },
      required: ["title", "body"],
      additionalProperties: false,
    },
  });
}

export async function replyToReview(b, review) {
  return ask({
    system: SYSTEM,
    prompt:
      `${describe(b)}\n\nAvis client (${review.rating}/5) de ${review.author || "un client"} :\n"""${review.text || "(sans texte)"}"""\n\n` +
      "Rédige la réponse publique du gérant : 40 à 90 mots, personnalisée (reprend un détail de l'avis), polie, " +
      "en citant naturellement l'activité et la ville une fois. Si l'avis est négatif : reconnais, ne te justifie pas longuement, propose un contact direct. " +
      "Réponds uniquement avec le texte de la réponse.",
  });
}

export async function reviewRequestTemplates(b) {
  const link = b.google_review_url || "[lien vers votre fiche Google]";
  return askJson({
    system: SYSTEM,
    prompt:
      `${describe(b)}\nLien pour laisser un avis : ${link}\n\n` +
      "Écris un SMS (moins de 300 caractères) et un email (objet + corps de 80 mots max) pour demander un avis Google à un client satisfait. " +
      "Ton chaleureux, sans pression, sans contrepartie (interdit par Google). Inclus le lien tel quel.",
    schema: {
      type: "object",
      properties: { sms: { type: "string" }, email_subject: { type: "string" }, email_body: { type: "string" } },
      required: ["sms", "email_subject", "email_body"],
      additionalProperties: false,
    },
  });
}

/**
 * Visibilité IA : pose à l'assistant (avec recherche web) la question d'un client,
 * puis extrait les entreprises recommandées pour savoir si la nôtre est citée.
 * `engine` dans le résultat = l'assistant réellement interrogé (Claude ou Gemini).
 */
export async function geoCheck(b, query) {
  const question = `${query}\nDonne-moi tes recommandations précises (noms des entreprises).`;
  const { value: { text: answer, engine } } = await withEngine((e) => e.searchAnswer(question, b.city));

  const { businesses } = await askJson({
    system: "Tu extrais des informations d'un texte, sans rien ajouter.",
    prompt: `Liste, dans l'ordre où elles apparaissent, les entreprises recommandées dans ce texte (nom et site si présent) :\n"""${answer}"""`,
    schema: {
      type: "object",
      properties: {
        businesses: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, website: { type: "string" } },
            required: ["name", "website"],
            additionalProperties: false,
          },
        },
      },
      required: ["businesses"],
      additionalProperties: false,
    },
  });

  const n = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
  const domain = b.website ? n(new URL(/^https?:/.test(b.website) ? b.website : "https://" + b.website).hostname.replace(/^www\./, "")) : null;
  const idx = businesses.findIndex(
    (x) => (n(x.name).length >= 3 && n(b.name).length >= 3 && (n(x.name).includes(n(b.name)) || n(b.name).includes(n(x.name)))) || (domain && n(x.website).includes(domain)),
  );
  const cited = idx >= 0 || (n(b.name).length >= 3 && n(answer).includes(n(b.name)));
  return { engine, cited, rank: idx >= 0 ? idx + 1 : null, mentioned: businesses, answer };
}
