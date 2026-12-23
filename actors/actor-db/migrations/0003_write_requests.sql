CREATE TABLE `write_requests` (
	`requestId` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`at` integer NOT NULL,
	`chars` integer NOT NULL,
	`writesHash` text NOT NULL,
	`answer` text NOT NULL
);
