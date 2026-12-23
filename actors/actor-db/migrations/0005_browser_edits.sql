CREATE TABLE `browser_edits` (
	`requestId` text PRIMARY KEY NOT NULL,
	`frameId` text NOT NULL,
	`editHash` text NOT NULL,
	`revision` integer NOT NULL,
	`at` integer NOT NULL,
	`event` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `replaced_html` (
	`revision` integer NOT NULL,
	`frameId` text NOT NULL,
	`html` text NOT NULL,
	`chars` integer NOT NULL,
	`width` real NOT NULL,
	`height` real NOT NULL,
	`updatedAt` integer NOT NULL,
	`updatedBy` text NOT NULL,
	PRIMARY KEY(`revision`, `frameId`)
);
