-- Thai Legends Online — Authoritative Economy & Account PostgreSQL Schema (Phase 1–3)

CREATE TABLE IF NOT EXISTS accounts (
  account_key TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL UNIQUE,
  email TEXT DEFAULT '',
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  otp_code_hash TEXT DEFAULT '',
  otp_expires_at TIMESTAMPTZ,
  otp_deadline_at TIMESTAMPTZ,
  password_hash TEXT DEFAULT '',
  auth_provider TEXT NOT NULL DEFAULT 'password',
  role TEXT NOT NULL DEFAULT 'player',
  status TEXT NOT NULL DEFAULT 'active',
  active_session_id TEXT DEFAULT '',
  token_version INTEGER NOT NULL DEFAULT 1,
  last_ip TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS account_server_entitlements (
  account_key TEXT NOT NULL REFERENCES accounts(account_key) ON DELETE CASCADE,
  server_id TEXT NOT NULL,
  diamonds INTEGER NOT NULL DEFAULT 0 CHECK (diamonds >= 0),
  vip_expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_key, server_id)
);

CREATE TABLE IF NOT EXISTS characters (
  char_id TEXT PRIMARY KEY,
  account_key TEXT NOT NULL REFERENCES accounts(account_key) ON DELETE CASCADE,
  server_id TEXT NOT NULL,
  slot_index INTEGER NOT NULL CHECK (slot_index >= 0 AND slot_index <= 3),
  display_name TEXT NOT NULL,
  hero_class TEXT NOT NULL,
  class_tier INTEGER NOT NULL DEFAULT 1 CHECK (class_tier BETWEEN 1 AND 3),
  high_class_id TEXT DEFAULT '',
  faction TEXT NOT NULL DEFAULT 'neutral',
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  exp BIGINT NOT NULL DEFAULT 0 CHECK (exp >= 0),
  gold BIGINT NOT NULL DEFAULT 220 CHECK (gold >= 0),
  stat_points INTEGER NOT NULL DEFAULT 0 CHECK (stat_points >= 0),
  akom_points INTEGER NOT NULL DEFAULT 3 CHECK (akom_points >= 0),
  allocated_stats_json JSONB NOT NULL DEFAULT '{"str":0,"agi":0,"int":0,"vit":0}'::jsonb,
  akom_ranks_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  energy INTEGER NOT NULL DEFAULT 200 CHECK (energy >= 0),
  energy_updated_at BIGINT NOT NULL DEFAULT 0,
  tower_floor INTEGER NOT NULL DEFAULT 1 CHECK (tower_floor BETWEEN 1 AND 100),
  mentor_id TEXT DEFAULT '',
  presets_json JSONB NOT NULL DEFAULT '{"active":"farm","farm":{},"boss":{}}'::jsonb,
  materials_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  consumables_json JSONB NOT NULL DEFAULT '{"hpPotions":3,"mpPotions":2,"enhanceStones":2,"optionStones":0,"gradeStones":0,"antiBreakTalismans":0,"reviveTalismans":1,"worldMegaphones":0,"resetBuildScrolls":0}'::jsonb,
  active_map_id TEXT NOT NULL DEFAULT 'ban_sila_town',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_key, server_id, slot_index)
);

CREATE TABLE IF NOT EXISTS item_instances (
  uid TEXT PRIMARY KEY,
  owner_char_id TEXT NOT NULL REFERENCES characters(char_id) ON DELETE CASCADE,
  owner_account_key TEXT NOT NULL,
  server_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  name_th TEXT NOT NULL,
  slot TEXT NOT NULL,
  rarity TEXT NOT NULL DEFAULT 'common',
  grade_color INTEGER NOT NULL DEFAULT 1 CHECK (grade_color BETWEEN 1 AND 4),
  enhance_level INTEGER NOT NULL DEFAULT 0 CHECK (enhance_level BETWEEN 0 AND 12),
  atk_bonus INTEGER NOT NULL DEFAULT 0,
  def_bonus INTEGER NOT NULL DEFAULT 0,
  hp_bonus INTEGER NOT NULL DEFAULT 0,
  mp_bonus INTEGER NOT NULL DEFAULT 0,
  crit_bonus NUMERIC(6,4) NOT NULL DEFAULT 0,
  move_bonus NUMERIC(6,4) NOT NULL DEFAULT 0,
  options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  tradable BOOLEAN NOT NULL DEFAULT TRUE,
  locked BOOLEAN NOT NULL DEFAULT FALSE,
  min_level INTEGER NOT NULL DEFAULT 1,
  price INTEGER NOT NULL DEFAULT 50,
  state TEXT NOT NULL DEFAULT 'bag' CHECK (state IN ('bag','equipped','escrow','market','stash','destroyed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_items_owner_state ON item_instances(owner_char_id, state);

CREATE TABLE IF NOT EXISTS market_listings (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  seller_account_key TEXT NOT NULL,
  seller_char_id TEXT NOT NULL,
  seller_name TEXT NOT NULL,
  item_uid TEXT NOT NULL REFERENCES item_instances(uid),
  template_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  rarity TEXT NOT NULL,
  enhance_level INTEGER NOT NULL DEFAULT 0,
  price_gold BIGINT NOT NULL CHECK (price_gold > 0),
  deposit_gold BIGINT NOT NULL CHECK (deposit_gold >= 0),
  tax_rate NUMERIC(4,2) NOT NULL DEFAULT 0.15,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','sold','cancelled','expired')),
  buyer_account_key TEXT DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sold_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_market_active ON market_listings(server_id, status, slot);

CREATE TABLE IF NOT EXISTS direct_trades (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  initiator_char_id TEXT NOT NULL,
  partner_char_id TEXT NOT NULL,
  initiator_gold BIGINT NOT NULL DEFAULT 0 CHECK (initiator_gold >= 0),
  partner_gold BIGINT NOT NULL DEFAULT 0 CHECK (partner_gold >= 0),
  initiator_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  partner_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  initiator_locked BOOLEAN NOT NULL DEFAULT FALSE,
  partner_locked BOOLEAN NOT NULL DEFAULT FALSE,
  initiator_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  partner_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled','expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mailbox_items (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  recipient_char_id TEXT NOT NULL,
  recipient_account_key TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  gold_amount BIGINT NOT NULL DEFAULT 0 CHECK (gold_amount >= 0),
  item_uid TEXT DEFAULT '',
  claimed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mailbox_char ON mailbox_items(recipient_char_id, claimed_at);

CREATE TABLE IF NOT EXISTS codex_entries (
  account_key TEXT NOT NULL,
  server_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('monster','gear')),
  kills_count INTEGER NOT NULL DEFAULT 0,
  donated BOOLEAN NOT NULL DEFAULT FALSE,
  milestone_claimed BOOLEAN NOT NULL DEFAULT FALSE,
  bonus_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_key, server_id, entry_id, kind)
);

CREATE TABLE IF NOT EXISTS server_events_claims (
  account_key TEXT NOT NULL,
  server_id TEXT NOT NULL,
  claim_key TEXT NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_key, server_id, claim_key)
);

CREATE TABLE IF NOT EXISTS economy_ledger (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  server_id TEXT NOT NULL,
  account_key TEXT NOT NULL,
  char_id TEXT DEFAULT '',
  reason_code TEXT NOT NULL,
  delta_gold BIGINT NOT NULL DEFAULT 0,
  delta_diamonds INTEGER NOT NULL DEFAULT 0,
  balance_after_gold BIGINT NOT NULL DEFAULT 0,
  meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_server_reason ON economy_ledger(server_id, reason_code, created_at);

CREATE TABLE IF NOT EXISTS kv_snapshots (
  snap_key TEXT PRIMARY KEY,
  value_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
