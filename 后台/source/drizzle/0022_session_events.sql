CREATE TABLE `xiaoluo_v2_session_events` (
	`id` varchar(160) NOT NULL,
	`user_id` varchar(160) NOT NULL,
	`conversation_id` varchar(160) NOT NULL,
	`seq` int unsigned NOT NULL,
	`type` varchar(64) NOT NULL,
	`payload_json` longtext NOT NULL,
	`ts_ms` bigint unsigned NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `xiaoluo_v2_session_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_events_user_conv_seq_unique` ON `xiaoluo_v2_session_events` (`user_id`,`conversation_id`,`seq`);
--> statement-breakpoint
CREATE INDEX `session_events_conv_type_idx` ON `xiaoluo_v2_session_events` (`conversation_id`,`type`);
--> statement-breakpoint
CREATE INDEX `session_events_user_created_idx` ON `xiaoluo_v2_session_events` (`user_id`,`created_at`);