import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lagosDate } from './ai/chat';
import { createClock } from './clock';

test('a pinned clock says the same date every time, in Lagos and in UTC', () => {
  const clock = createClock('2026-12-01');
  assert.equal(lagosDate(clock()), '2026-12-01');
  assert.equal(clock().toISOString().slice(0, 10), '2026-12-01');

  // Changing a returned Date does not move the clock.
  clock().setFullYear(2030);
  assert.equal(lagosDate(clock()), '2026-12-01');
});

test('without a pinned date the clock is the real one', () => {
  const before = Date.now();
  const now = createClock(undefined)().getTime();
  assert.ok(now >= before && now <= Date.now());
});
