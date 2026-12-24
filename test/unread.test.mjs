import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandoffUnread, createTicketUnread } from '../public/unread.mjs';

const projects = (status, extra = {}) => [{ id: 'project', features: [{ issues: [{ path: 'ticket.md', status, ...extra }] }] }];

test('ticket changes persist until acknowledged and revert to the seen baseline', () => {
  let saved;
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  let unread = createTicketUnread(storage);
  unread.scan(projects('ready-for-agent'));
  assert.equal(unread.has('project', 'ticket.md'), false);
  unread.scan(projects('claimed'));
  unread = createTicketUnread(storage);
  unread.scan(projects('claimed'));
  assert.equal(unread.has('project', 'ticket.md'), true);
  assert.equal(unread.change('project', 'ticket.md').from[0], 'ready-for-agent');
  unread.scan(projects('ready-for-agent'));
  assert.equal(unread.has('project', 'ticket.md'), false);
  unread.scan(projects('resolved'));
  unread.acknowledge('project', 'ticket.md');
  assert.equal(createTicketUnread(storage).has('project', 'ticket.md'), false);
});

test('derived completion and acceptance notify without a raw status change', () => {
  const unread = createTicketUnread();
  unread.scan(projects('claimed'));
  unread.scan(projects('claimed', { complete: true }));
  assert.equal(unread.has('project', 'ticket.md'), true);
  unread.acknowledge('project', 'ticket.md');
  unread.scan(projects('claimed', { acceptance: true }));
  assert.equal(unread.has('project', 'ticket.md'), true);
});

test('failed scans preserve unread and removed projects discard their baselines', () => {
  const unread = createTicketUnread();
  unread.scan(projects('claimed'));
  unread.scan(projects('resolved'));
  unread.scan([{ id: 'project', error: 'unavailable' }]);
  assert.equal(unread.has('project', 'ticket.md'), true);
  unread.scan([]);
  assert.equal(unread.has('project', 'ticket.md'), false);
});

test('invalid storage and denied writes allow scanning and acknowledging', () => {
  const unread = createTicketUnread({ getItem() { return 'invalid'; }, setItem() { throw Error('denied'); } });
  unread.scan(projects('claimed'));
  unread.scan(projects('resolved'));
  unread.acknowledge('project', 'ticket.md');
  assert.equal(unread.has('project', 'ticket.md'), false);
});

const memStorage = () => {
  let saved = null;
  return { getItem: () => saved, setItem: (_, value) => { saved = value; } };
};
const handoff = (id, mtimeMs, extra = {}) => ({ id, mtimeMs, exists: true, ...extra });

test('handoff first scan baselines stock without dots and persists initialization', () => {
  const storage = memStorage();
  const unread = createHandoffUnread(storage);
  unread.scan([handoff('auto:a.md', 100), handoff('manual-1', 200, { source: 'manual' })]);
  assert.equal(unread.has('auto:a.md'), false);
  assert.equal(unread.has('manual-1'), false);
  assert.equal(unread.hasAny(), false);

  const reloaded = createHandoffUnread(storage);
  reloaded.scan([handoff('auto:a.md', 100), handoff('manual-1', 200, { source: 'manual' })]);
  assert.equal(reloaded.hasAny(), false);
  reloaded.scan([handoff('auto:a.md', 100)]);
  assert.equal(reloaded.has('auto:a.md'), false);
});

test('handoff new arrivals light up only after an unchanged follow-up scan and survive restart', () => {
  const storage = memStorage();
  const unread = createHandoffUnread(storage);
  unread.scan([handoff('auto:a.md', 100)]);

  unread.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 100)]);
  assert.equal(unread.has('auto:b.md'), false, 'first observation is still a write-settle candidate');
  assert.equal(unread.hasAny(), false);

  unread.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 105)]);
  assert.equal(unread.has('auto:b.md'), false, 'mtime changed again while writing, still not stable');

  unread.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 105)]);
  assert.equal(unread.has('auto:b.md'), true, 'second unchanged observation marks unread');
  assert.equal(unread.hasAny(), true);

  const reloaded = createHandoffUnread(storage);
  assert.equal(reloaded.has('auto:b.md'), true, 'persisted unread is restored before the next scan');
  reloaded.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 105)]);
  assert.equal(reloaded.has('auto:b.md'), true, 'repeated unchanged scans do not clear unread');

  assert.equal(reloaded.acknowledge('auto:b.md'), true);
  assert.equal(reloaded.acknowledge('auto:b.md'), false);
  assert.equal(reloaded.has('auto:b.md'), false);
  assert.equal(reloaded.hasAny(), false);
  reloaded.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 105)]);
  assert.equal(reloaded.has('auto:b.md'), false, 'acknowledged version stays read across later scans');
  assert.equal(createHandoffUnread(storage).has('auto:b.md'), false, 'acknowledgement persisted across restart');
});

test('handoff transient files never flash unread and acknowledging an unsettled item suppresses delayed dot', () => {
  const unread = createHandoffUnread();
  unread.scan([]);
  unread.scan([handoff('auto:tmp.md', 10)]);
  assert.equal(unread.has('auto:tmp.md'), false);
  unread.scan([]);
  assert.equal(unread.has('auto:tmp.md'), false, 'vanished candidate never lights up');
  assert.equal(unread.hasAny(), false);

  unread.scan([handoff('auto:keep.md', 20)]);
  assert.equal(unread.acknowledge('auto:keep.md'), true, 'opening an observed candidate records it as seen');
  unread.scan([handoff('auto:keep.md', 20)]);
  assert.equal(unread.has('auto:keep.md'), false, 'stabilizing after open does not create a delayed dot');
});

test('handoff overwrite notifies after settle and reverting to the seen mtime stays read', () => {
  const unread = createHandoffUnread();
  unread.scan([handoff('auto:a.md', 100)]);
  unread.scan([handoff('auto:a.md', 200)]);
  assert.equal(unread.has('auto:a.md'), false, 'overwrite waits for a stable scan too');
  unread.scan([handoff('auto:a.md', 100)]);
  assert.equal(unread.has('auto:a.md'), false, 'mtime reverting to the seen baseline never lights up');
  unread.scan([handoff('auto:a.md', 100)]);
  assert.equal(unread.has('auto:a.md'), false);

  unread.scan([handoff('auto:a.md', 200)]);
  unread.scan([handoff('auto:a.md', 200)]);
  assert.equal(unread.has('auto:a.md'), true);
});

test('handoff removed records reset identity while unavailable manual entries keep baseline', () => {
  const unread = createHandoffUnread();
  const manual = handoff('manual-1', 100, { source: 'manual' });
  unread.scan([handoff('auto:a.md', 100), manual]);

  unread.scan([]);
  assert.equal(unread.hasAny(), false);
  unread.scan([handoff('auto:a.md', 100)]);
  assert.equal(unread.has('auto:a.md'), false, 'reappearing after removal is a fresh candidate');
  unread.scan([handoff('auto:a.md', 100)]);
  assert.equal(unread.has('auto:a.md'), true, 'reappearing item lights up after stability');

  const missingManual = handoff('manual-1', 0, { source: 'manual', exists: false });
  unread.scan([missingManual]);
  unread.scan([missingManual]);
  assert.equal(unread.has('manual-1'), false, 'unavailable manual registration is not marked unread');
  unread.scan([manual]);
  assert.equal(unread.has('manual-1'), false, 'prior read baseline survives temporary manual file absence');

  unread.scan([handoff('manual-2', 500, { source: 'manual', exists: false })]);
  unread.scan([handoff('manual-2', 500, { source: 'manual', exists: false })]);
  assert.equal(unread.has('manual-2'), false);
});

test('handoff scan reports whether the unread set changed', () => {
  const unread = createHandoffUnread();
  assert.equal(unread.scan([handoff('auto:a.md', 100)]), false, 'first baseline leaves unread set empty');
  assert.equal(unread.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 50)]), false, 'new candidate not yet unread');
  assert.equal(unread.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 50)]), true, 'candidate turning unread reports true');
  assert.equal(unread.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 50)]), false, 'unchanged unread set reports false');
  assert.equal(unread.acknowledge('auto:b.md'), true);
  assert.equal(unread.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 50)]), false, 'acknowledged item stays read on next scan');
});

test('handoff corrupt storage and denied writes keep baseline and memory state working', () => {
  const corrupt = createHandoffUnread(memStorage());
  const storage = { getItem: () => '{broken', setItem() { throw Error('denied'); } };
  const denied = createHandoffUnread(storage);
  denied.scan([handoff('auto:a.md', 100)]);
  assert.equal(denied.has('auto:a.md'), false, 'broken JSON baselines stock as read');
  denied.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 10)]);
  denied.scan([handoff('auto:a.md', 100), handoff('auto:b.md', 10)]);
  assert.equal(denied.has('auto:b.md'), true, 'denied setItem does not break in-memory unread');
  denied.acknowledge('auto:b.md');
  assert.equal(denied.has('auto:b.md'), false);
  denied.scan(null);
  assert.equal(denied.hasAny(), false, 'non-array payload is ignored without clearing state');
  assert.ok(corrupt);
});
