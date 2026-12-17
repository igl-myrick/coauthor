// Imports nothing, so the server can read the version without bundling the schema
// (`@coauthor/editor/version`).

/**
 * The content schema's version. Increment it in the same change that adds a node, mark or
 * attribute: clients with a lower version become read-only, because they would otherwise delete
 * or strip what they don't know (docs/adr/0004), and in one that adds something every editor
 * must do. Version 2: editors record where their edits move text (docs/adr/0006). Renaming or removing anything needs an
 * approved migration plan instead (CLAUDE.md).
 */
export const CONTENT_SCHEMA_VERSION = 2;
