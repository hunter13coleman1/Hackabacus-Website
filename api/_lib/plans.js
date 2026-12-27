// The Hackabacus store ID. The add-in rejects any license whose store_id differs, and
// existing installs have it in their encrypted cache, so it must never change.
export const STORE_ID = 323910;

// activations = machines allowed per unit bought. Prices are only used by
// scripts/stripe-setup.mjs; at checkout Stripe looks the price up by lookup key.
export const PLANS = {
  'individual-monthly':   { name: 'Hackabacus - Individual (Monthly)',   amount: 1400,  interval: 'month', activations: 1, trialDays: 7 },
  'individual-annual':    { name: 'Hackabacus - Individual (Annual)',    amount: 13900, interval: 'year',  activations: 2, trialDays: 7 },
  'individual-perpetual': { name: 'Hackabacus - Individual (Perpetual)', amount: 34900, interval: null,    activations: 2, trialDays: 0 },
  'team-monthly':         { name: 'Hackabacus - Team (Monthly)',         amount: 1200,  interval: 'month', activations: 2, trialDays: 7, minSeats: 5, maxSeats: 25 },
  'team-annual':          { name: 'Hackabacus - Team (Annual)',          amount: 9900,  interval: 'year',  activations: 2, trialDays: 7, minSeats: 5, maxSeats: 25 },
};

export const getPlan = (id) => (Object.hasOwn(PLANS, id ?? '') ? PLANS[id] : null);

export const lookupKey = (planId) => `hackabacus-${planId}`;
