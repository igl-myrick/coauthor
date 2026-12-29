import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  type onMessageParameters,
} from '@hocuspocus/provider';
import { afterEach, beforeEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { createAnswerReader, hasAllOfServer } from './server-answer';

const SYNC = 0;
const AWARENESS = 1;
const STEP_1 = 0;
const STEP_2 = 1;
const UPDATE = 2;

let socket: HocuspocusProviderWebsocket;
let provider: HocuspocusProvider;

beforeEach(() => {
  socket = new HocuspocusProviderWebsocket({ url: 'ws://127.0.0.1:1', autoConnect: false });
  provider = new HocuspocusProvider({ name: 'doc', websocketProvider: socket, token: '' });
});

afterEach(() => {
  provider.destroy();
  socket.destroy();
});

/** An unsigned number as the protocol writes it: 7 bits a byte, lowest first. */
function varUint(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 127) {
    bytes.push((rest & 127) | 128);
    rest >>>= 7;
  }
  return [...bytes, rest];
}

function frame(type: number, syncType: number, payload: Uint8Array): Uint8Array {
  const name = new TextEncoder().encode('doc');
  return new Uint8Array([
    ...varUint(name.length),
    ...name,
    ...varUint(type),
    ...varUint(syncType),
    ...varUint(payload.length),
    ...payload,
  ]);
}

/** The bytes as the provider's `message` event hands them over. */
function received(bytes: Uint8Array): onMessageParameters['message'] {
  let message: onMessageParameters['message'] | undefined;
  const keep = (event: onMessageParameters) => {
    message = event.message;
  };
  provider.on('message', keep);
  try {
    provider.onMessage(new MessageEvent('message', { data: bytes }));
  } catch {
    // The provider applies the message after the event, and throws on a malformed one.
  }
  provider.off('message', keep);
  if (message === undefined) throw new Error('the provider passed no message on');
  return message;
}

const step1 = (server: Y.Doc) => received(frame(SYNC, STEP_1, Y.encodeStateVector(server)));
const step2 = (server: Y.Doc, client: Y.Doc) =>
  received(frame(SYNC, STEP_2, Y.encodeStateAsUpdate(server, Y.encodeStateVector(client))));

function answerOf(server: Y.Doc, client: Y.Doc) {
  const reader = createAnswerReader();
  expect(reader.read(step1(server))).toBeNull();
  const answer = reader.read(step2(server, client));
  if (answer === null) throw new Error('no answer');
  return answer;
}

/** A server and a client doc, both with "hello". */
function syncedDocs(): { server: Y.Doc; client: Y.Doc } {
  const client = new Y.Doc();
  client.getText('t').insert(0, 'hello');
  const server = new Y.Doc();
  Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
  return { server, client };
}

test('step 1 then step 2 give what the server has', () => {
  const { server, client } = syncedDocs();
  server.getText('t').delete(0, 1);
  const { onServer } = answerOf(server, client);
  expect(Y.equalSnapshots(onServer, Y.snapshot(server))).toBe(true);
});

test('it has all of a doc the server is level with, or ahead of', () => {
  const { server, client } = syncedDocs();
  expect(answerOf(server, client).hasAllOf(client)).toBe(true);
  server.getText('t').insert(5, ' there');
  server.getText('t').delete(0, 2);
  expect(answerOf(server, client).hasAllOf(client)).toBe(true);
});

test('it lacks an insertion the server never got', () => {
  const { server, client } = syncedDocs();
  client.getText('t').insert(5, '!');
  expect(answerOf(server, client).hasAllOf(client)).toBe(false);
});

test('it lacks a deletion the server never got', () => {
  const { server, client } = syncedDocs();
  client.getText('t').delete(1, 2);
  expect(answerOf(server, client).hasAllOf(client)).toBe(false);
});

/**
 * A doc holding "hello", and an edit that builds on one it never got: Yjs keeps such an edit
 * apart, as pending, until the missing one arrives.
 */
function docWithPendingEdit(): Y.Doc {
  const { server: doc, client: writer } = syncedDocs();
  writer.getText('t').insert(5, ' lost');
  const before = Y.encodeStateVector(writer);
  writer.getText('t').insert(10, ' kept');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(writer, before));
  expect(doc.store.pendingStructs).not.toBeNull();
  expect(doc.getText('t').toJSON()).toBe('hello');
  return doc;
}

test('it has all of a doc whose only extra is an edit still missing the one before it', () => {
  const server = docWithPendingEdit();
  const client = new Y.Doc();
  // As the provider applies the answer: the server passes on what it holds as pending.
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  expect(client.store.pendingStructs).not.toBeNull();
  expect(answerOf(server, client).hasAllOf(client)).toBe(true);
});

test('with an edit pending, it still lacks a deletion or an insertion the server never got', () => {
  const server = docWithPendingEdit();
  const deleted = new Y.Doc();
  Y.applyUpdate(deleted, Y.encodeStateAsUpdate(server));
  deleted.getText('t').delete(1, 2);
  expect(answerOf(server, deleted).hasAllOf(deleted)).toBe(false);
  const inserted = new Y.Doc();
  Y.applyUpdate(inserted, Y.encodeStateAsUpdate(server));
  inserted.getText('t').insert(0, '!');
  expect(answerOf(server, inserted).hasAllOf(inserted)).toBe(false);
});

test('a deletion the server holds as pending doesn’t pass for the text it deletes', () => {
  const { server, client } = syncedDocs();
  client.getText('t').insert(5, ' lost');
  const insertion = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
  const before = Y.snapshot(client);
  client.getText('t').delete(5, 5);
  // Only the deletion arrives: no new structs, just the delete set.
  Y.applyUpdate(server, Y.encodeStateAsUpdate(client, Y.encodeStateVector(before.sv)));
  expect(server.store.pendingDs).not.toBeNull();

  const answer = answerOf(server, client);
  expect(answer.hasAllOf(client)).toBe(false);
  // The record stops at the first saved change the answer lacks: here the insertion.
  expect(Y.snapshotContainsUpdate(answer.onServer, insertion)).toBe(false);
});

test('step 2 alone, an update and other messages give nothing', () => {
  const { server, client } = syncedDocs();
  const reader = createAnswerReader();
  expect(reader.read(step2(server, client))).toBeNull();
  expect(reader.read(step1(server))).toBeNull();
  const update = Y.encodeStateAsUpdate(server);
  expect(reader.read(received(frame(SYNC, UPDATE, update)))).toBeNull();
  expect(reader.read(received(frame(AWARENESS, STEP_2, update)))).toBeNull();
  // None of them cost the step 1 already read.
  expect(reader.read(step2(server, client))).not.toBeNull();
  // An answer uses its step 1 up.
  expect(reader.read(step2(server, client))).toBeNull();
});

test('reset forgets a lone step 1', () => {
  const { server, client } = syncedDocs();
  const reader = createAnswerReader();
  reader.read(step1(server));
  reader.reset();
  expect(reader.read(step2(server, client))).toBeNull();
});

test('a truncated message gives nothing', () => {
  const { server } = syncedDocs();
  const reader = createAnswerReader();
  const vector = frame(SYNC, STEP_1, Y.encodeStateVector(server));
  expect(reader.read(received(vector.slice(0, -1)))).toBeNull();
  expect(reader.read(step1(server))).toBeNull();
  const update = Y.encodeStateAsUpdate(server);
  expect(reader.read(received(frame(SYNC, STEP_2, update).slice(0, -3)))).toBeNull();
  // Cut short before it was framed: the lengths add up, the update doesn't.
  expect(reader.read(step1(server))).toBeNull();
  expect(reader.read(received(frame(SYNC, STEP_2, update.slice(0, -3))))).toBeNull();
});

test('a doc has all of the server’s only with every insertion and deletion', () => {
  const server = new Y.Doc();
  server.getText('t').insert(0, 'one two three');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
  expect(hasAllOfServer(doc, Y.snapshot(server))).toBe(true);
  // More is fine.
  const ahead = new Y.Doc();
  Y.applyUpdate(ahead, Y.encodeStateAsUpdate(doc));
  ahead.getText('t').delete(0, 5);
  ahead.getText('t').insert(0, 'more');
  expect(hasAllOfServer(ahead, Y.snapshot(server))).toBe(true);

  // Two deletions, of which the doc gets the second first.
  server.getText('t').delete(0, 2);
  const first = Y.encodeStateAsUpdate(server);
  server.getText('t').delete(6, 2);
  doc.getText('t').delete(8, 2);
  expect(hasAllOfServer(doc, Y.snapshot(server))).toBe(false);
  Y.applyUpdate(doc, first);
  expect(hasAllOfServer(doc, Y.snapshot(server))).toBe(true);

  server.getText('t').insert(0, 'new');
  expect(hasAllOfServer(doc, Y.snapshot(server))).toBe(false);
  expect(hasAllOfServer(new Y.Doc(), Y.snapshot(server))).toBe(false);
});

test('a deletion of text the server lacks itself is not missed', () => {
  const writer = new Y.Doc();
  writer.getText('t').insert(0, 'one two');
  const deletion = Y.createDeleteSet();
  writer.getText('t').delete(2, 5);
  for (const [client, items] of Y.snapshot(writer).ds.clients) deletion.clients.set(client, items);
  const doc = new Y.Doc();
  // The server has three letters, the last deleted, and a deletion that goes on past them.
  const three = new Y.Doc();
  three.clientID = writer.clientID;
  three.getText('t').insert(0, 'one');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(three));
  const onServer = Y.createSnapshot(deletion, new Map([[writer.clientID, 3]]));

  expect(hasAllOfServer(doc, onServer)).toBe(false);
  doc.getText('t').delete(2, 1);
  expect(hasAllOfServer(doc, onServer)).toBe(true);
});
