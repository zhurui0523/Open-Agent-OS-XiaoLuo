ALTER TABLE `xiaoluo_v2_auth_sessions`
  ADD `prev_refresh_token_hash` varchar(64) NULL AFTER `refresh_token_hash`,
  ADD `prev_refresh_grace_expires_at` datetime(3) NULL AFTER `prev_refresh_token_hash`;
