CREATE TABLE `streams` (
	`frameId` text PRIMARY KEY NOT NULL,
	`actor` text NOT NULL,
	`escaped` integer NOT NULL,
	`lastActivity` integer NOT NULL,
	`base` text NOT NULL,
	`tail` text NOT NULL,
	`issues` text NOT NULL,
	`renames` text NOT NULL
);
