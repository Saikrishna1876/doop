CREATE TABLE `canvas_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text
);
--> statement-breakpoint
CREATE TABLE `component_revisions` (
	`componentId` text NOT NULL,
	`rev` integer NOT NULL,
	`snapshot` text NOT NULL,
	PRIMARY KEY(`componentId`, `rev`)
);
--> statement-breakpoint
CREATE TABLE `components` (
	`id` text PRIMARY KEY NOT NULL,
	`rev` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`def` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `design_tokens` (
	`name` text PRIMARY KEY NOT NULL,
	`order` real NOT NULL,
	`updatedAt` integer NOT NULL,
	`token` text NOT NULL
);
