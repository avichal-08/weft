CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"embedding_model" text,
	"embedding" vector,
	CONSTRAINT "memory_kind" CHECK ("memories"."kind" in ('semantic', 'episodic')),
	CONSTRAINT "memory_text_length" CHECK (char_length("memories"."text") between 1 and 300),
	CONSTRAINT "memory_embedding_pair" CHECK (("memories"."embedding_model" is null) = ("memories"."embedding" is null))
);
