import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { checkTransport, parsePollAge } from '../deploy/tunnel-transport-health.mjs';
const now = Math.floor(Date.now()/1000);
assert.equal(parsePollAge('commands_poll_last_successful_timestamp_seconds ' + (now-30), now),30);
assert.equal(parsePollAge('commands_poll_last_successful_timestamp_seconds ' + (now+60), now),null);
assert.equal(parsePollAge('',now),null);
assert.equal(parsePollAge('commands_poll_last_successful_timestamp_seconds{channel="main"} '+(now-2).toExponential(),now),2);
let poll=now, ready=true, live=true, metricsAvailable=true;
const server=createServer((req,res)=>{
  if(req.url==='/metrics' && !metricsAvailable){res.statusCode=503;res.end();}
  else if(req.url==='/metrics') res.end('commands_poll_last_successful_timestamp_seconds '+poll+'\n');
  else if(req.url==='/healthz' && !live){res.statusCode=503;res.end();}
  else if(req.url==='/readyz' && !ready){res.statusCode=503;res.end();}
  else res.end('ok');
});
server.listen(0,'127.0.0.1');await once(server,'listening');
try {
  const port=server.address().port;
  assert.equal((await checkTransport(port)).ok,true);
  poll=now-600;
  const stale=await checkTransport(port);
  assert.equal(stale.live,true);assert.equal(stale.ok,false);assert.equal(stale.poll_fresh,false);
  assert.deepEqual(stale.failures,['poll_stale']);
  poll=now;ready=false;
  assert.deepEqual((await checkTransport(port)).failures,['readiness_failed']);
  ready=true;live=false;
  assert.deepEqual((await checkTransport(port)).failures,['liveness_failed']);
  live=true;metricsAvailable=false;
  assert.deepEqual((await checkTransport(port)).failures,['metrics_unavailable']);
  metricsAvailable=true;poll=now+60;
  assert.deepEqual((await checkTransport(port)).failures,['poll_timestamp_unverified']);
  poll=now;ready=false;live=false;
  assert.deepEqual((await checkTransport(port)).failures,['liveness_failed','readiness_failed']);
  ready=true;live=true;
  const recovered=await checkTransport(port);
  assert.equal(recovered.ok,true);assert.deepEqual(recovered.failures,[]);
  console.log('PASS transport health classification and recovery observation');
} finally { await new Promise(resolve=>server.close(resolve)); }
