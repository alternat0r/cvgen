// What each plan includes. This is the only place the limits are written down: the server
// enforces them, and the editor reads the same table to show locks and explain them.
//
// Change a number here to change it everywhere. Plans are only ever *added to* an account
// (see server/plan-cli.js for now), and nothing here deletes anyone's data.

import { MAX_PROFILES, TEMPLATES } from './schema.js';

export const PLANS = {
  free: { label: 'Free', maxProfiles: 2, premiumTemplates: false, customAddress: false, branding: true },
  premium: { label: 'Premium', maxProfiles: MAX_PROFILES, premiumTemplates: true, customAddress: true, branding: false },
};

// Premium is a single payment, made once, that unlocks everything for the account for good.
export const PREMIUM_PRICE = { cents: 200, currency: 'usd', label: 'US$2' };

// Templates in these groups need a plan with `premiumTemplates`.
export const PREMIUM_TEMPLATE_GROUPS = new Set(['Creative']);

export function isPremiumTemplate(templateId) {
  const template = TEMPLATES.find((t) => t.id === templateId);
  return Boolean(template && PREMIUM_TEMPLATE_GROUPS.has(template.group));
}

/**
 * The plan that applies to an account right now: 'premium' until its end date (if it has one),
 * otherwise 'free'. A date that can't be read counts as expired, so a mistake never grants access.
 * `user` may be null for someone who isn't signed in.
 */
export function planIdOf(user, now = Date.now()) {
  if (user?.plan !== 'premium') return 'free';
  const end = user.planExpiresAt ? Date.parse(user.planExpiresAt) : Infinity;
  return end > now ? 'premium' : 'free';
}

export const entitlementsOf = (planId) => PLANS[planId] ?? PLANS.free;

export const templateAllowed = (planId, templateId) =>
  !isPremiumTemplate(templateId) || entitlementsOf(planId).premiumTemplates;
