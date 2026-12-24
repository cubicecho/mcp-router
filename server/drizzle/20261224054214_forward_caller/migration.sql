ALTER TABLE "servers" ADD COLUMN "forward_caller" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "forward_headers" jsonb DEFAULT '["x-agent-id","x-run-id"]' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD COLUMN "forward_caller" boolean;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD COLUMN "forward_headers" jsonb;