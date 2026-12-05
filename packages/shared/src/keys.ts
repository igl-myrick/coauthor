// The one snake_case ↔ camelCase conversion (spec §6.3): the server's envelopes and rows
// are snake_case; Dexie and the rest of the client use camelCase (spec §5).
//
// Shallow on purpose: a push entry is a snake_case envelope around a camelCase `payload`,
// so converting nested keys would corrupt payloads. Convert each row and each envelope
// separately.

/** `allow_copies` → `allowCopies`. */
export type SnakeToCamel<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<SnakeToCamel<Tail>>}`
  : S;

/** `allowCopies` → `allow_copies`. */
export type CamelToSnake<S extends string> = S extends `${infer C}${infer Rest}`
  ? `${C extends Lowercase<C> ? C : `_${Lowercase<C>}`}${CamelToSnake<Rest>}`
  : S;

/** `T` with every top-level key in camelCase; value types unchanged. */
export type CamelKeys<T> = { [K in keyof T as K extends string ? SnakeToCamel<K> : K]: T[K] };

/** `T` with every top-level key in snake_case; value types unchanged. */
export type SnakeKeys<T> = { [K in keyof T as K extends string ? CamelToSnake<K> : K]: T[K] };

const toCamel = (key: string) => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const toSnake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** A new object with the top-level keys in camelCase; values are the same references. */
export function toCamelKeys<T extends Record<string, unknown>>(obj: T): CamelKeys<T> {
  // The runtime rename is the same transform as SnakeToCamel, which TS cannot see.
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [toCamel(k), v])) as CamelKeys<T>;
}

/** A new object with the top-level keys in snake_case; values are the same references. */
export function toSnakeKeys<T extends Record<string, unknown>>(obj: T): SnakeKeys<T> {
  // The runtime rename is the same transform as CamelToSnake, which TS cannot see.
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [toSnake(k), v])) as SnakeKeys<T>;
}
