# coauthor

A collaborative, offline-capable document editor. These are the words for its concepts, used the same way in code, UI copy, specs and conversation.

## Language

### Documents

**Document**:
One rich-text work with its own title, content, comments and access grants.
_Avoid_: file, page, note, doc

**Copy**:
A new, independent document made from another document's current content, with no link back to its source.
_Avoid_: duplicate, fork, version

**Last edited**:
When the server last received a change to a document's content, accurate to about 15 minutes.
_Avoid_: modified, updated

**Starred**:
A document one user has marked to find quickly; it affects nobody else.
_Avoid_: favorite, pinned

### Lifecycle

**Trash**:
An owner's act of hiding a document from everyone; it can be restored, and the owner can still read it.
_Avoid_: delete, remove

**Restore**:
An owner's act of returning a trashed document to normal.

**Purge**:
The permanent destruction of a document, leaving only a tombstone. "Delete forever" is its UI label.
_Avoid_: delete, hard delete

**Archive**:
One user's act of hiding a document from their own main list; it affects nobody else and survives trash and restore.
_Avoid_: hide, trash

### Access

**Role**:
What a user may do with a document: viewer, commenter, editor or owner.
_Avoid_: permission, access level

**Owner**:
The one principal with the owner role on a document. A role, not a record of who created the document.
_Avoid_: creator, author

**Collaborator**:
Anyone with a live access grant on a document, the owner included.
_Avoid_: member, participant

**Access grant**:
One principal's role on one document.
_Avoid_: permission, share, ACL entry

**Sharing**:
Giving someone a role on a document, by a direct grant, an invite or a share link.

**Invite**:
A pending access grant for an email address that has no account yet.

**Share link**:
A revocable link that gives a fixed role to any signed-in user who opens it.

**Transfer**:
The owner handing the owner role to an existing collaborator, becoming an editor themselves.
_Avoid_: hand over, reassign

**Revoke**:
The owner removing someone else's access grant.
_Avoid_: remove, kick, unshare

**Leave**:
A collaborator removing their own access grant. The owner cannot leave without transferring first.
_Avoid_: unsubscribe, remove myself

**Shared document**:
A live document on which someone other than the owner has a live access grant. Pending invites and unused share links do not make a document shared.

**Unshared document**:
A document that is not shared: only its owner has a live access grant, or it is in Trash.
_Avoid_: personal document, private document (personal means one user's starred, archived and last-opened state)

### Accounts

**Account deletion**:
A user permanently removing their account. Refused while they own a shared document; purges their unshared documents, ends their access to everything else, and leaves their profile as "Deleted user".
_Avoid_: close account, deactivate

**Deleted user**:
How a deleted account's profile appears wherever it is still named, such as on comments or as who shared something.
_Avoid_: former user, unknown user

### Comments

**Thread**:
A conversation attached to a span of a document's content; it can be resolved.

**Comment**:
One message in a thread. Deleting a comment and account deletion are the only senses in which "delete" is used; documents are trashed or purged.
