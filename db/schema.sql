-- Hackabacus license store. Safe to run repeatedly.

create table if not exists licenses (
  id                         bigint generated always as identity primary key,
  key                        text not null unique,
  -- Who decides whether this license is good:
  --   lemonsqueezy  Lemon Squeezy until the cutoff date, then this table
  --   stripe        Stripe webhooks
  --   manual        this table only (issued or overridden with scripts/licenses.mjs)
  source                     text not null check (source in ('lemonsqueezy', 'stripe', 'manual')),
  status                     text not null default 'active' check (status in ('active', 'expired', 'disabled')),
  plan                       text,
  activation_limit           integer,               -- null = unlimited
  expires_at                 timestamptz,           -- null = never
  customer_name              text,
  customer_email             text,
  ls_order_id                bigint,
  ls_subscription_id         bigint,
  ls_product_id              bigint,
  stripe_customer_id         text,
  stripe_subscription_id     text unique,
  stripe_payment_intent_id   text unique,
  stripe_checkout_session_id text unique,
  key_emailed_at             timestamptz,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);

-- When the customer was emailed to install the version that works after Lemon Squeezy.
alter table licenses add column if not exists update_emailed_at timestamptz;

-- Billing location from Lemon Squeezy or Stripe. Often only the country is known.
alter table licenses add column if not exists customer_city text;
alter table licenses add column if not exists customer_region text;
alter table licenses add column if not exists customer_country text; -- two-letter code

create index if not exists licenses_email_idx on licenses (lower(customer_email));
create index if not exists licenses_ls_subscription_idx on licenses (ls_subscription_id);
create index if not exists licenses_ls_order_idx on licenses (ls_order_id);

-- One row per activated machine. id is the instance_id stored by the add-in.
create table if not exists activations (
  id             text primary key,
  license_id     bigint not null references licenses (id) on delete cascade,
  name           text not null,
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  deactivated_at timestamptz
);

create index if not exists activations_license_idx on activations (license_id) where deactivated_at is null;

-- One 50% student code per .edu address. Stripe tracks whether it has been used.
create table if not exists student_codes (
  id           bigint generated always as identity primary key,
  email        text not null unique,
  code         text not null unique,
  sent_count   integer not null default 0,
  last_sent_at timestamptz,
  created_at   timestamptz not null default now()
);
