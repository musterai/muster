// Views remember what they loaded across visits (src/web/remembered.ts). That
// memory lives at module level, so clear it before every test: one test's
// data must never show up in the next.
import { beforeEach } from 'vitest';
import { forgetRememberedData } from '../../src/web/remembered.js';

beforeEach(() => {
  forgetRememberedData();
});
