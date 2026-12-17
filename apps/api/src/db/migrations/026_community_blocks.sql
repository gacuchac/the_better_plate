-- Blocking in the community (App Store guideline 1.2, ADR-016): the blocker stops seeing every listing
-- by that author. Listings stay anonymous: the blocker is never told who the author is, and the author
-- is never told they were blocked. Blocks end when either account is deleted.
create table community_blocks (
  user_id uuid not null references "users" ("id") on delete cascade,
  blocked_user_id uuid not null references "users" ("id") on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, blocked_user_id),
  check (user_id <> blocked_user_id)
);
