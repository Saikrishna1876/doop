CREATE TABLE `property_history` (
	`frameId` text PRIMARY KEY NOT NULL,
	`requestId` text NOT NULL,
	`html` text NOT NULL,
	`width` real NOT NULL,
	`height` real NOT NULL,
	`updatedAt` integer NOT NULL,
	`updatedBy` text NOT NULL,
	`event` text NOT NULL
);
