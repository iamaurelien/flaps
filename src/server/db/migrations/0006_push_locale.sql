-- Preferred UI locale per push subscription (J9): push notifications match the subscriber's language.
ALTER TABLE push_subscriptions ADD COLUMN locale TEXT NOT NULL DEFAULT 'fr' CHECK (locale IN ('fr', 'es'));
