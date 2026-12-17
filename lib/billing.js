// Offres publiques + paiement Stripe (mode test). Sans clé Stripe : mode démo, l'offre s'active directement.
import Stripe from "stripe";

export const PLANS = {
  essentiel: {
    name: "Essentiel",
    monthly: 49,
    tagline: "Pour être bien placé sur Google Maps dans votre ville.",
    maxBusinesses: 1,
    features: [
      "Audit SEO local complet chaque semaine",
      "20 mots-clés locaux suivis",
      "4 posts Google Business par mois",
      "Réponses aux avis rédigées par l'IA",
      "Campagnes de demande d'avis (SMS / email)",
      "Rapport mensuel PDF",
    ],
    pro: false,
  },
  pro: {
    name: "Pro",
    monthly: 99,
    tagline: "Pour dominer votre secteur sur Google et dans les IA.",
    maxBusinesses: 3,
    features: [
      "Tout Essentiel, plus :",
      "Articles, pages quartier et FAQ rédigés par l'IA",
      "Test hebdomadaire de votre visibilité dans les assistants IA",
      "Analyse de 5 concurrents",
      "Jusqu'à 3 établissements",
      "Support prioritaire",
    ],
    pro: true,
    recommended: true,
  },
  agence: {
    name: "Agence",
    monthly: 249,
    tagline: "Pour les agences et les réseaux multi-sites.",
    maxBusinesses: 15,
    features: [
      "Tout Pro, plus :",
      "Jusqu'à 15 établissements",
      "Rapports en marque blanche (votre logo, vos couleurs)",
      "Concurrents illimités",
      "Accompagnement au démarrage",
    ],
    pro: true,
  },
};

export const TRIAL_DAYS = 14;
export const YEARLY_DISCOUNT = 0.2; // 2 mois offerts sur l'annuel

export function planLimits(plan) {
  if (plan === "essai") return { maxBusinesses: 1, pro: true };
  return PLANS[plan] || { maxBusinesses: 0, pro: false };
}

export function priceFor(plan, period) {
  const p = PLANS[plan];
  if (!p) return null;
  return period === "annuel" ? Math.round(p.monthly * 12 * (1 - YEARLY_DISCOUNT)) : p.monthly;
}

export const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

export async function createCheckout({ user, plan, period, baseUrl }) {
  const amount = priceFor(plan, period);
  if (!amount) throw new Error("Offre inconnue.");
  return stripe.checkout.sessions.create({
    mode: "subscription",
    customer_email: user.stripe_customer_id ? undefined : user.email,
    customer: user.stripe_customer_id || undefined,
    client_reference_id: String(user.id),
    metadata: { user_id: String(user.id), plan },
    subscription_data: { metadata: { user_id: String(user.id), plan } },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "eur",
          unit_amount: amount * 100,
          recurring: { interval: period === "annuel" ? "year" : "month" },
          product_data: { name: `LocalBoost ${PLANS[plan].name} (${period})` },
        },
      },
    ],
    allow_promotion_codes: true,
    success_url: `${baseUrl}/api/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/app#abonnement`,
  });
}
