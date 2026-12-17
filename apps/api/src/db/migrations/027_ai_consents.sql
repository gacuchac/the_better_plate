-- The person's explicit OK to send their messages, recipes, meals and photos to an AI provider
-- (App Store guideline 5.1.2). One row per provider; deleting it withdraws the OK.
create table ai_consents (
  user_id uuid not null references "users" ("id") on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai')),
  consented_at timestamptz not null default now(),
  primary key (user_id, provider)
);
