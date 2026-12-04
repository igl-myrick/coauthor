# Schema additions make outdated clients read-only

Status: accepted (maintainer, 2026-12-04)

Clients run different versions of the content schema against the same documents: the PWA waits for the user to accept an update, the desktop app updates on its own schedule, and offline devices can lag for days. `CLAUDE.md` assumed that adding node types or optional attributes was therefore safe. With the Yjs binding we use (`@tiptap/y-tiptap` 3.3.1), it is not. An outdated client destroys what it doesn't know, for every collaborator:

- **An unknown node type is deleted from the shared document as soon as the outdated client opens it.** When the binding cannot build a node, its default is to remove it from the Yjs document "so later projections do not repeat the failure" (`createNodeFromYElement`). Only when the app registers an invalid-content handler does it keep the content and pause instead. Tiptap's Collaboration extension registers that handler only when the editor option `enableContentCheck` is on; it is off by default.
- **An unknown attribute is stripped when the outdated client edits the node that carries it**, including edits inside that node's children. ProseMirror drops attributes its schema doesn't define, and `updateYFragment` then deletes every shared attribute the local node lacks. A mark's unknown attribute is stripped when that run of text is edited. No error is raised, so the content check does not catch this.

A probe confirmed both on 2026-12-04. A newer client wrote a heading with an extra attribute, a blockquote with an extra attribute, a text style with an extra attribute and a new block node. One edit by a client without those additions deleted the new node every time (even when the edit was elsewhere), and stripped each attribute when the edit fell inside its node or text run. The probe applied the binding's own steps (`initProseMirrorDoc`, a transaction, `updateYFragment`) without an editor view.

## Decision

1. **The content schema has a version.** `packages/editor` exports `CONTENT_SCHEMA_VERSION`, an integer starting at `1`. Adding a node type, a mark type or an attribute to a node or mark increments it, in the same change. Renaming or removing anything still needs an approved migration plan, as before.
2. **The server makes outdated clients read-only.** A client sends its `CONTENT_SCHEMA_VERSION` when it connects to Hocuspocus. The server, which imports the same package, sets the connection to read-only when the client's version is lower than its own, and tells the client why with a reason distinct from a role change. A client with a higher version than the server (a client deployed before the server) is admitted normally: it knows everything the server does.
3. **An outdated client stops editing everywhere, and stays stopped.** On that reason, the client makes every editor non-editable and asks the user to update. It persists the fact that it is outdated, so it stays non-editable offline and after restarts until the app updates. Without this, an outdated client that had already received newer content could strip attributes offline and sync the damage after updating. Local unsynced changes made before it learned it was outdated are kept (they could not touch content they had never seen) and sync once the updated client reconnects. This is **not** the role-downgrade flow in spec §2: the client must never reset its local content for this reason.
4. **Every editor turns on Tiptap's content check** (`enableContentCheck: true`) and handles `contentError` by making the editor non-editable and asking the user to update, never by discarding content. This covers content the version check cannot see coming, such as a document a newer client wrote while this one was offline.
5. **Adding a new value to an existing attribute needs no version bump** when older clients already treat unknown values harmlessly. Preset colors are the model: `preset:<name>` is a value of the existing `color` attribute, and a client that doesn't know a preset renders no color and keeps the value.
6. **A test pins the binding's behavior.** `packages/editor` keeps a test showing that an outdated schema deletes unknown nodes and strips unknown attributes, so a Tiptap or `y-tiptap` upgrade that changes this fails loudly and this ADR gets revisited.

## Consequences

- Every schema addition forces every client to update before it can edit again. In between, it can still open and read documents. Additions should be batched into releases rather than shipped one at a time.
- The PWA's "update available" prompt (`registerType: 'prompt'`) stays non-intrusive for ordinary releases, but after a schema bump, editing waits on it.
- Images (slice plan task 7.3) will be the first new node type, so they ship with the first version bump.

## Considered options

- **Keep the rule as written in `CLAUDE.md`.** Rejected: any outdated client deletes new nodes and strips new attributes from shared documents, which is silent data loss for everyone.
- **Only turn on the content check.** It prevents node deletion, but unknown attributes never trigger it, so attribute stripping would continue.
- **A schema version per document**, so only documents that use newer features lock out outdated clients. More precise, but the server would have to know which features a document uses, tracked on every update. Not worth it while schema changes are rare; reconsider if version bumps start to hurt.
- **Never add attributes; only add new values or new node types.** Too restrictive (images need a node with attributes), and new node types are the worse case anyway.
