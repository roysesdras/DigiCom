-- ====================================================================
-- DigiCom Sovereign Realtime Chat - Enterprise PostgreSQL Schema
-- High-concurrency schema optimized for millions of users & multi-core scaling
-- ====================================================================

-- 1. Users Table
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username VARCHAR(100) UNIQUE NOT NULL,
    display_name VARCHAR(150),
    password_hash TEXT NOT NULL,
    role VARCHAR(50) NOT NULL DEFAULT 'family',
    is_banned SMALLINT DEFAULT 0,
    recovery_pin_hash TEXT DEFAULT NULL,
    backup_key_hash TEXT DEFAULT NULL,
    hide_push_content SMALLINT DEFAULT 0,
    avatar_url TEXT DEFAULT NULL,
    last_active_at TIMESTAMPTZ DEFAULT NULL,
    privacy_last_seen VARCHAR(30) DEFAULT 'contacts',
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_last_active ON users(last_active_at);

-- 2. Push Subscriptions Table
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    platform TEXT DEFAULT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_push_user_id ON push_subscriptions(user_id);

-- 3. Messages Table
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    channel_type VARCHAR(50) NOT NULL, -- 'direct', 'salon', 'system'
    sender_id TEXT NOT NULL,
    sender_name VARCHAR(150) NOT NULL,
    receiver_id TEXT, -- User ID or Salon ID
    content TEXT NOT NULL, -- AES-256-GCM encrypted payload or E2EE ciphertext
    context_data TEXT,
    timestamp TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    deleted_scope VARCHAR(50) DEFAULT NULL,
    deleted_by TEXT DEFAULT NULL,
    deleted_at TIMESTAMPTZ DEFAULT NULL,
    is_read SMALLINT DEFAULT 0,
    is_edited SMALLINT DEFAULT 0,
    edited_at TIMESTAMPTZ DEFAULT NULL,
    reactions TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_type, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_messages_receiver ON messages(receiver_id);
CREATE INDEX IF NOT EXISTS idx_messages_direct_pair ON messages(channel_type, sender_id, receiver_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_messages_direct_reverse ON messages(channel_type, receiver_id, sender_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_messages_salon ON messages(channel_type, receiver_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(receiver_id, is_read, deleted_scope);

-- 4. User Contacts Table
CREATE TABLE IF NOT EXISTS user_contacts (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    contact_id TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_user_contacts_user ON user_contacts(user_id);

-- 5. Contact Requests Table
CREATE TABLE IF NOT EXISTS contact_requests (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL,
    receiver_id TEXT NOT NULL,
    status VARCHAR(30) DEFAULT 'pending', -- 'pending', 'accepted', 'rejected'
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(sender_id, receiver_id)
);
CREATE INDEX IF NOT EXISTS idx_contact_req_receiver ON contact_requests(receiver_id, status);
CREATE INDEX IF NOT EXISTS idx_contact_req_sender ON contact_requests(sender_id, status);

-- 6. Salons Table
CREATE TABLE IF NOT EXISTS salons (
    id TEXT PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    description TEXT,
    icon VARCHAR(50) DEFAULT '🛡️',
    created_by TEXT NOT NULL,
    avatar_url TEXT,
    pinned_message_id TEXT,
    broadcast_only SMALLINT DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 7. Salon Members Table
CREATE TABLE IF NOT EXISTS salon_members (
    id BIGSERIAL PRIMARY KEY,
    salon_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role VARCHAR(50) DEFAULT 'member', -- 'admin', 'moderator', 'member'
    is_blocked SMALLINT DEFAULT 0,
    last_read_at TIMESTAMPTZ,
    joined_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(salon_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_salon_members_salon ON salon_members(salon_id);
CREATE INDEX IF NOT EXISTS idx_salon_members_user ON salon_members(user_id);

-- 8. Salon Message Read Tracking
CREATE TABLE IF NOT EXISTS salon_message_reads (
    id BIGSERIAL PRIMARY KEY,
    salon_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    read_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_salon_msg_reads_msg ON salon_message_reads(message_id);
CREATE INDEX IF NOT EXISTS idx_salon_msg_reads_user ON salon_message_reads(salon_id, user_id);

-- 9. Polls Table
CREATE TABLE IF NOT EXISTS polls (
    id TEXT PRIMARY KEY,
    salon_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    question TEXT NOT NULL,
    options TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_polls_salon ON polls(salon_id);

-- 10. Poll Votes Table
CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    option_index INTEGER NOT NULL,
    voted_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(poll_id, user_id)
);

-- 11. Pinned Messages Table (v2)
CREATE TABLE IF NOT EXISTS pinned_messages_v2 (
    id BIGSERIAL PRIMARY KEY,
    channel_type VARCHAR(50) NOT NULL,
    target_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pinned_unique_v2 ON pinned_messages_v2(channel_type, target_id, message_id);

-- 12. Salon Tasks Table
CREATE TABLE IF NOT EXISTS salon_tasks (
    id TEXT PRIMARY KEY,
    salon_id TEXT NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    assigned_to TEXT,
    status VARCHAR(50) DEFAULT 'todo',
    due_date TIMESTAMPTZ,
    last_reminder_date TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_salon_tasks ON salon_tasks(salon_id, status);

-- 13. Salon Threads Table
CREATE TABLE IF NOT EXISTS salon_threads (
    id TEXT PRIMARY KEY,
    parent_message_id TEXT NOT NULL,
    salon_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    sender_name VARCHAR(150) NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_salon_threads ON salon_threads(parent_message_id, created_at ASC);

-- 14. Salon Decisions Table
CREATE TABLE IF NOT EXISTS salon_decisions (
    id TEXT PRIMARY KEY,
    salon_id TEXT NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    source_message_id TEXT,
    responsible_id TEXT,
    decided_by TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_salon_decisions ON salon_decisions(salon_id, created_at DESC);

-- 15. Salon Finances Table
CREATE TABLE IF NOT EXISTS salon_finances (
    salon_id TEXT PRIMARY KEY,
    target_amount NUMERIC(14, 2) DEFAULT 0,
    currency VARCHAR(20) DEFAULT 'FCFA',
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 16. Salon Finance Transactions Table
CREATE TABLE IF NOT EXISTS salon_finance_transactions (
    id TEXT PRIMARY KEY,
    salon_id TEXT NOT NULL,
    type VARCHAR(50) NOT NULL,
    member_id TEXT,
    member_name VARCHAR(150),
    amount NUMERIC(14, 2) NOT NULL,
    category VARCHAR(100) DEFAULT 'Autre',
    receipt_url TEXT,
    note TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_salon_finances ON salon_finance_transactions(salon_id, created_at DESC);

-- 17. Direct Contracts Table
CREATE TABLE IF NOT EXISTS direct_contracts (
    id TEXT PRIMARY KEY,
    user1_id TEXT NOT NULL,
    user2_id TEXT NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    amount NUMERIC(14, 2) DEFAULT 0,
    currency VARCHAR(20) DEFAULT 'FCFA',
    deadline TIMESTAMPTZ,
    status VARCHAR(50) DEFAULT 'pending',
    created_by TEXT NOT NULL,
    accepted_by TEXT,
    accepted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_direct_contracts ON direct_contracts(user1_id, user2_id, status);

-- 18. Direct Deadlines Table
CREATE TABLE IF NOT EXISTS direct_deadlines (
    id TEXT PRIMARY KEY,
    user1_id TEXT NOT NULL,
    user2_id TEXT NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    due_date TIMESTAMPTZ NOT NULL,
    type VARCHAR(50) DEFAULT 'deadline',
    status VARCHAR(50) DEFAULT 'pending',
    last_reminder_date TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_direct_deadlines ON direct_deadlines(user1_id, user2_id, status);

-- 19. Direct User Pins Table
CREATE TABLE IF NOT EXISTS direct_user_pins (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    contact_id TEXT NOT NULL,
    title VARCHAR(255) NOT NULL,
    content TEXT NOT NULL,
    category VARCHAR(50) DEFAULT 'note',
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_direct_user_pins ON direct_user_pins(user_id, contact_id);

-- 20. Direct Payments Table
CREATE TABLE IF NOT EXISTS direct_payments (
    id TEXT PRIMARY KEY,
    user1_id TEXT NOT NULL,
    user2_id TEXT NOT NULL,
    contract_id TEXT,
    amount NUMERIC(14, 2) NOT NULL,
    currency VARCHAR(20) DEFAULT 'FCFA',
    payment_method VARCHAR(50) DEFAULT 'Mobile Money',
    reference TEXT,
    receipt_url TEXT,
    note TEXT,
    paid_by TEXT NOT NULL,
    status VARCHAR(50) DEFAULT 'declared',
    confirmed_by TEXT,
    confirmed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_direct_payments ON direct_payments(user1_id, user2_id, status);

-- 21. System Announcements Table
CREATE TABLE IF NOT EXISTS system_announcements (
    id BIGSERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    content TEXT NOT NULL,
    image_url TEXT DEFAULT NULL,
    author_id TEXT,
    author_name VARCHAR(150),
    is_active SMALLINT DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 22. Password Reset Requests Table
CREATE TABLE IF NOT EXISTS password_reset_requests (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    username VARCHAR(100) NOT NULL,
    temp_code_hash TEXT,
    temp_code_display VARCHAR(50),
    expires_at BIGINT,
    status VARCHAR(30) DEFAULT 'pending',
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_reset_req_user ON password_reset_requests(username, status);

-- 23. Reviews Table
CREATE TABLE IF NOT EXISTS reviews (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    role VARCHAR(100),
    rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
    comment TEXT NOT NULL,
    is_approved SMALLINT DEFAULT 1,
    ip_address VARCHAR(45),
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_reviews_approved ON reviews(is_approved, created_at DESC);
