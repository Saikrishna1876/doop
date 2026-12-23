CREATE TABLE `property_edits` (
	`requestId` text PRIMARY KEY NOT NULL,
	`digest` text NOT NULL,
	`version` integer NOT NULL,
	`changed` integer NOT NULL,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `property_edits_expiry_idx` ON `property_edits` (`expiresAt`);