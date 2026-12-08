import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom has no scrollTo, and the router calls it on every navigation.
window.scrollTo = () => {};

// Vitest runs without globals, so React Testing Library cannot register its
// own cleanup; unmount rendered trees after each test here.
afterEach(() => {
  cleanup();
});
