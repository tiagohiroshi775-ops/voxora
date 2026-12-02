'use strict';

const {performance, monitorEventLoopDelay} = require('node:perf_hooks');

module.exports = function createMetrics() {
  const boundaries = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const buckets = new Array(boundaries.length + 1).fill(0);
  const lag = monitorEventLoopDelay({resolution:20});
  lag.enable();
  let total = 0;
  let errors = 0;
  let rejected = 0;
  let aborted = 0;
  let previous = process.cpuUsage();
  let previousAt = performance.now();
  let cpuPercent = null;
  setInterval(() => {
    const now = performance.now();
    const usage = process.cpuUsage();
    cpuPercent = Math.round(((usage.user + usage.system - previous.user - previous.system) /
      (now - previousAt)) / 10) / 10;
    previous = usage;
    previousAt = now;
  }, 5000).unref();

  function observe(res, stream) {
    const started = performance.now();
    function closed() {
      if (!res.writableFinished && !(stream && res.headersSent && res.statusCode === 200)) aborted++;
    }
    res.once('close', closed);
    res.once('finish', () => {
      res.off('close', closed);
      if (stream && res.statusCode === 200) return;
      total++;
      if (res.statusCode >= 500) errors++;
      else if (res.statusCode >= 400) rejected++;
      const elapsed = performance.now() - started;
      const index = boundaries.findIndex(boundary => elapsed <= boundary);
      buckets[index === -1 ? boundaries.length : index]++;
    });
  }

  function percentile(percent) {
    if (!total) return null;
    const rank = Math.ceil(total * percent);
    let sum = 0;
    for (let i = 0; i < buckets.length; i++) {
      sum += buckets[i];
      if (sum >= rank) return boundaries[i] ?? '>10000';
    }
  }

  function snapshot() {
    const {rss, heapUsed} = process.memoryUsage();
    return {uptimeSeconds:Math.floor(process.uptime()), cpuPercent, rssBytes:rss, heapUsedBytes:heapUsed,
      eventLoopP95Ms:lag.count ? Math.round(lag.percentile(95) / 1e6) : null,
      requests:total, errors5xx:errors, rejected4xx:rejected, aborted,
      latencyUpperBoundMs:{p50:percentile(0.50), p95:percentile(0.95), p99:percentile(0.99)}};
  }

  return {observe, snapshot};
};
