import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import {WZService} from '../electron/lib/service.mjs';
import {temp, resources, codec, config, proxyAdapter, listen, close} from './helpers.mjs';

async function fixture(t, handler) {
  const server = http.createServer(handler);
  const port = await listen(server);
  const root = await temp();
  const service = new WZService({root, resources, codec, adapter: proxyAdapter()});
  t.after(async () => {
    await close(server);
    await service.close();
    await fs.rm(root, {recursive: true, force: true});
  });
  await service.init();
  return {service, url: 'http://127.0.0.1:' + port};
}

const wasCancelled = error => error?.code === 'WZ_CANCELLED';
const submit = (service, action, payload) => service.dispatch(action, payload);

test('cancelling all subscription updates stops before the next URL and keeps stored profiles', async t => {
  const visited = [];
  const received = Promise.withResolvers();
  const raw = config();
  const {service, url} = await fixture(t, (req, res) => {
    visited.push(req.url);
    if (req.url === '/second') return res.end(raw);
    res.write('partial');
    received.resolve();
  });
  for (const name of ['first', 'second']) {
    await service.addRaw(raw, {url: url + '/' + name, name, intervalHours: 1});
  }
  const before = structuredClone(service.vault.data.profiles);
  const updating = submit(service, 'refreshAll', {});
  await received.promise;
  service.cancelPendingDownloads();
  const result = await Promise.allSettled([updating]);
  assert.deepEqual(visited, ['/first']);
  assert.ok(wasCancelled(result[0].reason));
  assert.deepEqual(service.vault.data.profiles, before);
});

test('cancelling URL import during core validation keeps the subscription out of the vault', async t => {
  const validating = Promise.withResolvers();
  const release = Promise.withResolvers();
  const {service, url} = await fixture(t, (_req, res) => res.end(config()));
  const validate = service.runtime.validate.bind(service.runtime);
  service.runtime.validate = async (...args) => {
    validating.resolve();
    await release.promise;
    return validate(...args);
  };
  const importing = submit(service, 'importURL', {url});
  await validating.promise;
  service.cancelPendingDownloads();
  release.resolve();
  await assert.rejects(importing, wasCancelled);
  assert.equal(service.state().profiles.length, 0);
  assert.equal(service.active(), undefined);
});

test('an import cancelled while queued makes no HTTP request, and an immediate retry works', async t => {
  let hits = 0;
  const {service, url} = await fixture(t, (_req, res) => { hits++; res.end(config()); });
  const release = Promise.withResolvers();
  const busy = service.enqueue(() => release.promise);
  const importing = submit(service, 'importURL', {url});
  service.cancelPendingDownloads();
  release.resolve();
  await busy;
  await assert.rejects(importing, wasCancelled);
  assert.equal(hits, 0);
  await submit(service, 'importURL', {url});
  assert.equal(hits, 1);
  assert.equal(service.state().profiles.length, 1);
});

for (const action of ['connect', 'disconnect']) {
  test(action + ' interrupts a stalled scheduled refresh and uses the saved configuration', async t => {
    const received = Promise.withResolvers();
    const closed = Promise.withResolvers();
    const {service, url} = await fixture(t, (_req, res) => {
      res.on('close', () => closed.resolve(true));
      res.write('partial');
      received.resolve(res);
    });
    await service.addRaw(config(), {url, intervalHours: 1});
    await service.command('settings', {systemProxy: false});
    if (action === 'disconnect') await service.command('connect');
    const saved = service.active().raw;
    service.active().lastAttempt = 0;
    const updating = service.enqueue(signal => service.updateDue(signal), 'maintenance');
    const stalled = await received.promise;
    const foreground = submit(service, action, {});
    const timer = setTimeout(() => closed.resolve(false), 2500);
    const preempted = await closed.promise;
    clearTimeout(timer);
    if (!preempted) stalled.end();
    await Promise.all([foreground, updating]);
    assert.ok(preempted, 'scheduled HTTP request was still blocking the user action');
    assert.equal(service.active().raw, saved);
    assert.equal(service.active().error, '');
    assert.equal(service.runtime.status.phase, action === 'connect' ? 'running' : 'stopped');
  });
}
