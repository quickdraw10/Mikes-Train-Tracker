// Connects to Network Rail's open data feeds (STOMP over TCP) and hands
// each message batch to a callback. Reconnects with exponential backoff
// and uses durable subscriptions so a short drop doesn't lose messages.

import stompit from 'stompit';

export const TOPICS = {
  td: process.env.NR_TD_TOPIC || '/topic/TD_ALL_SIG_AREA',
  trust: process.env.NR_TRUST_TOPIC || '/topic/TRAIN_MVT_ALL_TOC'
};

// Watchdog: Network Rail's feeds never go quiet for long (signalling messages arrive every few
// seconds, day and night). A connection can stall without closing, or a subscription can fail and
// never come back, so if nothing arrives for SILENT_MS, or one feed is silent for ONE_SILENT_MS
// while the other is still talking, the connection is dropped and made again from scratch.
const SILENT_MS = Number(process.env.NR_SILENT_MS || 5 * 60000);
const ONE_SILENT_MS = Number(process.env.NR_ONE_SILENT_MS || 20 * 60000);

export function connectFeeds({ user, pass, topics = ['td', 'trust'], onMessage, log = console.log, now = () => Date.now(), checkEvery = 60000 }) {
  const status = { connects: 0, restarts: 0, lastRestart: null, lastReason: null, last: {}, since: now() };
  let close = null, gen = 0, pending = false;
  const start = () => {
    pending = false;
    const mine = ++gen; // errors from an old, closed connection are ignored
    status.connects++;
    status.since = now();
    for (const t of topics) status.last[t] = null;
    close = openOnce({ user, pass, topics, log, onMessage: (name, data) => { status.last[name] = now(); onMessage(name, data); },
      onSubscribeError: () => { if (mine === gen) restart('subscription failed'); } });
  };
  const restart = (reason) => {
    if (pending) return; // one restart at a time
    pending = true;
    status.restarts++; status.lastRestart = now(); status.lastReason = reason;
    log('[feeds] reconnecting from scratch:', reason);
    try { close && close(); } catch { /* already closed */ }
    setTimeout(start, 2000);
  };
  const check = () => {
    const t = now();
    const lasts = topics.map((n) => status.last[n] || status.since);
    if (t - Math.max(...lasts) > SILENT_MS) return restart(`nothing from Network Rail for ${Math.round((t - Math.max(...lasts)) / 60000)} min`);
    const quiet = topics.find((n, k) => t - lasts[k] > ONE_SILENT_MS);
    if (quiet) restart(`${quiet} silent for ${Math.round((t - lasts[topics.indexOf(quiet)]) / 60000)} min`);
  };
  const timer = setInterval(check, checkEvery);
  if (timer.unref) timer.unref();
  start();
  return { status, check, stop: () => { clearInterval(timer); try { close && close(); } catch { /* fine */ } } };
}

function openOnce({ user, pass, topics, onMessage, onSubscribeError, log }) {
  const host = process.env.NR_HOST || 'publicdatafeeds.networkrail.co.uk';
  const port = Number(process.env.NR_PORT || 61618);
  const clientId = process.env.NR_CLIENT_ID || user;
  const manager = new stompit.ConnectFailover(
    [{ host, port, connectHeaders: { host: '/', login: user, passcode: pass, 'heart-beat': '15000,15000', 'client-id': clientId } }],
    { initialReconnectDelay: 1000, maxReconnectDelay: 60000, useExponentialBackOff: true, maxReconnects: -1, randomize: false }
  );
  manager.on('error', (e) => log('[feeds] connection error:', e.message));
  manager.on('connecting', (c) => log('[feeds] connecting to', c.serverProperties.remoteAddress.transportPath));

  const channel = new stompit.Channel(manager, { alwaysConnected: true });
  for (const name of topics) {
    const destination = TOPICS[name];
    channel.subscribe(
      { destination, ack: 'client-individual', 'activemq.subscriptionName': clientId + '-' + name },
      (err, message, sub) => {
        if (err) { log('[feeds] subscribe error on', destination, err.message); return onSubscribeError(); }
        message.readString('utf-8', (e, body) => {
          channel.ack(message);
          if (e) return;
          try { onMessage(name, JSON.parse(body)); } catch (x) { log('[feeds] bad message on', name, x.message); }
        });
      }
    );
    log('[feeds] subscribed to', destination);
  }
  return () => { channel.close(); try { manager.disconnect && manager.disconnect(); } catch { /* fine */ } };
}
