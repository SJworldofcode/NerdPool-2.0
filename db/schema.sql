-- NerdPool schema (Postgres). Mirrors the four Google Sheet tabs.
-- Ids stay text so existing ids like "1" carry over unchanged.

CREATE TABLE IF NOT EXISTS carpools (
  id      text PRIMARY KEY,
  name    text NOT NULL,
  active  boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS members (
  id            text PRIMARY KEY,
  email         text NOT NULL,
  display_name  text NOT NULL,
  member_key    text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS members_email_lower_idx ON members (lower(email));

CREATE TABLE IF NOT EXISTS carpool_memberships (
  carpool_id    text NOT NULL REFERENCES carpools(id),
  member_id     text NOT NULL REFERENCES members(id),
  display_name  text,
  member_key    text,
  active        boolean NOT NULL DEFAULT true,
  is_admin      boolean NOT NULL DEFAULT false,
  PRIMARY KEY (carpool_id, member_id)
);

-- One row per carpool, day and member. No foreign keys, so history survives a removed member.
CREATE TABLE IF NOT EXISTS np_data (
  carpool_id  text NOT NULL,
  day         date NOT NULL,
  member_id   text NOT NULL,
  role        text NOT NULL CHECK (role IN ('D', 'R', 'O')),
  update_user text,
  update_ts   timestamp NOT NULL DEFAULT localtimestamp,
  PRIMARY KEY (carpool_id, day, member_id)
);
