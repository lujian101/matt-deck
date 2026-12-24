// Track acknowledged ticket states separately from the latest scan.
export function createTicketUnread(storage) {
  let records = new Map();
  try {
    const saved = JSON.parse(storage?.getItem('matt-ticket-unread') || '[]');
    const valid = saved.filter(item => Array.isArray(item) && typeof item[0] === 'string'
      && typeof item[1]?.current === 'string' && typeof item[1]?.seen === 'string');
    for (const [id, record] of valid) {
      if (!Array.isArray(JSON.parse(id)) || !Array.isArray(JSON.parse(record.current))
        || !Array.isArray(JSON.parse(record.seen))) throw Error('Invalid ticket baseline');
    }
    records = new Map(valid);
  } catch {}
  const key = (project, path) => JSON.stringify([project, path]);
  const save = () => {
    try { storage?.setItem('matt-ticket-unread', JSON.stringify([...records])); } catch {}
  };
  return {
    scan(projects) {
      const present = new Set();
      for (const project of projects) {
        // Preserve baselines when a project cannot be read temporarily.
        if (project.error) continue;
        for (const feature of project.features ?? []) {
          for (const issue of feature.issues ?? []) {
            const id = key(project.id, issue.path);
            present.add(id);
            const current = JSON.stringify([issue.canonicalStatus || issue.status || '',
              Boolean(issue.complete), Boolean(issue.cancelled), Boolean(issue.acceptance)]);
            const previous = records.get(id);
            records.set(id, { current, seen: previous?.seen ?? current });
          }
        }
      }
      const failed = new Set(projects.filter(project => project.error).map(project => project.id));
      for (const id of records.keys()) {
        if (!present.has(id) && !failed.has(JSON.parse(id)[0])) records.delete(id);
      }
      save();
    },
    has(project, path) {
      const record = records.get(key(project, path));
      return Boolean(record && record.current !== record.seen);
    },
    change(project, path) {
      const record = records.get(key(project, path));
      if (!record || record.current === record.seen) return null;
      return { from: JSON.parse(record.seen), to: JSON.parse(record.current) };
    },
    acknowledge(project, path) {
      const record = records.get(key(project, path));
      if (record) { record.seen = record.current; save(); }
    },
  };
}

// Track new or rewritten handoff documents from scan snapshots alone, without
// filesystem watchers. A changed signature only becomes unread once observed
// unchanged in two consecutive scans so mid-write files never flash a dot.
export function createHandoffUnread(storage) {
  const STORAGE_KEY = 'matt-handoff-unread';
  let initialized = false;
  let records = new Map();
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || 'null');
    if (saved && saved.initialized === true && Array.isArray(saved.records)) {
      for (const entry of saved.records) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !entry[0]) continue;
        const record = entry[1];
        if (record && typeof record.seen === 'string' && typeof record.last === 'string'
          && typeof record.stable === 'boolean') {
          records.set(entry[0], { seen: record.seen, last: record.last, stable: record.stable });
        }
      }
      initialized = true;
    }
  } catch {
    initialized = false;
    records = new Map();
  }
  const save = () => {
    try { storage?.setItem(STORAGE_KEY, JSON.stringify({ initialized, records: [...records] })); } catch {}
  };
  const stampOf = item => String(Math.max(0, Number(item?.mtimeMs) || 0));
  const isUnreadRecord = record => record.stable && record.seen !== record.last;
  const unreadSignature = () => {
    const ids = [];
    for (const [id, record] of records) if (isUnreadRecord(record)) ids.push(id);
    return ids.sort().join('\n');
  };
  return {
    // Returns true when the set of unread handoff ids changed during this scan.
    scan(handoffs) {
      if (!Array.isArray(handoffs)) return false;
      const before = unreadSignature();
      const present = new Set();
      if (!initialized) {
        // First run baselines existing stock as already read.
        records = new Map();
        for (const item of handoffs) {
          if (!item || typeof item.id !== 'string' || !item.id) continue;
          present.add(item.id);
          if (item.exists === false) continue;
          const stamp = stampOf(item);
          records.set(item.id, { seen: stamp, last: stamp, stable: true });
        }
        initialized = true;
        save();
        return before !== unreadSignature();
      }
      for (const item of handoffs) {
        if (!item || typeof item.id !== 'string' || !item.id) continue;
        present.add(item.id);
        // Temporarily unreadable manual registrations keep their prior baseline.
        if (item.exists === false) continue;
        const stamp = stampOf(item);
        const record = records.get(item.id);
        if (!record) {
          records.set(item.id, { seen: '', last: stamp, stable: false });
        } else if (record.last !== stamp) {
          record.last = stamp;
          record.stable = false;
        } else {
          record.stable = true;
        }
      }
      for (const id of records.keys()) {
        if (!present.has(id)) records.delete(id);
      }
      save();
      return before !== unreadSignature();
    },
    has(id) {
      const record = records.get(String(id ?? ''));
      return Boolean(record && isUnreadRecord(record));
    },
    hasAny() {
      for (const record of records.values()) {
        if (isUnreadRecord(record)) return true;
      }
      return false;
    },
    acknowledge(id) {
      const record = records.get(String(id ?? ''));
      if (!record) return false;
      const changed = isUnreadRecord(record) || !record.stable;
      record.seen = record.last;
      record.stable = true;
      if (changed) save();
      return changed;
    },
  };
}
