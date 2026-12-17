# LocalBoost

Le référencement local automatique pour les entreprises de proximité : audit du site, mots-clés locaux,
contenus (posts Google, articles, pages quartier, FAQ), avis Google, visibilité dans les assistants IA,
concurrents et rapport mensuel (marque blanche pour les agences).

## Démarrer

```bash
cd localboost
npm install
cp .env.example .env   # puis compléter
npm start              # http://localhost:4300
```

Node 22.13 ou plus récent (base SQLite intégrée `node:sqlite`, fichier `data/localboost.db`).

## Ce qui marche sans configuration
- Site public, audit gratuit réel (lecture de la page, JSON-LD, sitemap, robots, llms.txt…), tarifs.
- Comptes, essai 14 jours, établissements, audits, concurrents, mots-clés (saisie manuelle), avis (saisie manuelle), rapport PDF.
- Abonnements en **mode démo** : l'offre choisie s'active directement.

## Clés à ajouter dans `.env`
| Variable | Sert à |
|---|---|
| `ANTHROPIC_API_KEY` | Toute l'IA : mots-clés, contenus, réponses aux avis, messages de demande d'avis, test de visibilité IA (Claude + recherche web). En local, `ant auth login` suffit. |
| `GEMINI_API_KEY` | Alternative à Claude (Google AI Studio). Avec `AI_PROVIDER=auto` (défaut), Gemini prend le relais si Claude est indisponible ; la visibilité IA interroge alors Gemini avec la recherche Google. `GEMINI_MODELS` (liste, essayée dans l'ordre si un modèle est saturé). |
| `STRIPE_SECRET_KEY` (`sk_test_…`) + `STRIPE_WEBHOOK_SECRET` | Paiement réel (Checkout, abonnements mensuels/annuels). Webhook : `POST /api/billing/webhook`. |
| `PAGESPEED_API_KEY` | Score de vitesse mobile Google dans l'audit (sans clé, le quota partagé est souvent épuisé : le critère est alors ignoré). |
| `GOOGLE_PLACES_API_KEY` | Import automatique des 5 derniers avis Google. |
| `SERPAPI_KEY` | Suivi automatique des positions Google Maps. |

## Pilote automatique
Toutes les 6 h (`AUTOPILOT_INTERVAL_MIN`), pour chaque compte actif : audit si le dernier a plus de 7 jours,
un brouillon de post Google par semaine, et un test de visibilité IA par semaine (offres Pro, Agence, essai).
`AUTOPILOT=off` pour désactiver.

## Reste à faire avant la mise en ligne
- Mentions légales, CGV, politique de confidentialité (`public/mentions-legales.html`).
- Publication directe sur la fiche Google (API Google Business Profile, accès à demander à Google).
- Tests de visibilité sur d'autres assistants (ChatGPT, Perplexity) : aujourd'hui Claude ou Gemini.
- Emails transactionnels (mot de passe oublié, rapport mensuel envoyé automatiquement).

## Mise en ligne (Render)
Le fichier `render.yaml` décrit le service. Sur Render : **New → Blueprint**, choisir ce dépôt, puis coller
`GEMINI_API_KEY` (et `ANTHROPIC_API_KEY` si besoin) quand Render les demande. Les clés ne sont jamais dans le dépôt.
Offre gratuite : données effacées à chaque redémarrage, mise en veille après 15 min d'inactivité.
