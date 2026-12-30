// Shared by all frames in this tab. The rolling windows outlive frame teardown.
const tab = budget(16, 120, 64);
const documents = new Map();

function budget(concurrent, attempts, mib) {
  return { concurrent, attempts, bytes: mib * 1024 ** 2, active: 0, times: [], traffic: [] };
}

function prune(account, now) {
  while (account.times[0] <= now - 60000) account.times.shift();
  while (account.traffic[0]?.until <= now) account.traffic.shift();
}

function documentBudget(key) {
  if (!documents.has(key)) documents.set(key, budget(4, 30, 16));
  return documents.get(key);
}

export function reserve(key) {
  const now = performance.now();
  prune(tab, now);
  if (tab.times.length >= tab.attempts) return false;
  for (const [id, account] of documents) {
    prune(account, now);
    if (!account.active && !account.times.length && !account.traffic.length) documents.delete(id);
  }
  const doc = documentBudget(key);
  if (doc.times.length >= doc.attempts) return false;
  doc.times.push(now);
  tab.times.push(now);
  return true;
}

export function activate(key) {
  // A long consent wait may outlive the original rolling window.
  const accounts = [documentBudget(key), tab];
  if (accounts.some(account => account.active >= account.concurrent)) return null;
  for (const account of accounts) account.active++;
  return {
    release() {
      for (const account of accounts) account.active--;
    },
    charge(bytes, incoming = false) {
      const now = performance.now();
      for (const account of accounts) prune(account, now);
      const ok = accounts.every(account => {
        const used = account.traffic.reduce((sum, item) => sum + item.bytes, 0);
        return used < account.bytes && used + bytes <= account.bytes;
      });
      if (!bytes || (!incoming && !ok)) return ok;
      // Round expiration up to a second to bound memory even for tiny chunks.
      const until = Math.ceil(now / 1000) * 1000 + 60000;
      for (const account of accounts) {
        if (account.traffic.at(-1)?.until !== until) account.traffic.push({ until, bytes: 0 });
        account.traffic.at(-1).bytes += bytes;
      }
      return ok;
    },
  };
}
