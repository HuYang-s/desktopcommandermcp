import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { checkTransport, parsePollAge } from '../deploy/tunnel-transport-health.mjs';
const now = Math.floor(Date.now()/1000);
assert.equal(parsePollAge('commands_poll_last_successful_timestamp_seconds ' + (now-30), now),30);
assert.equal(parsePollAge('commands_poll_last_successful_timestamp_seconds ' + (now+60), now),null);
assert.equal(parsePollAge('',now),null);
assert.equal(parsePollAge('commands_poll_last_successful_timestamp_seconds{channel="main"} '+(now-2).toExponential(),now),2);
let poll=now, ready=true;
const server=createServer((req,res)=>{
  if(req.url==='/metrics') res.end('commands_poll_last_successful_timestamp_seconds '+poll+'\n');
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
  poll=now;ready=false;
  assert.equal((await checkTransport(port)).ok,false);
  console.log('PASS healthy, stale poll, future/absent metric, unready transport');
} finally { await new Promise(resolve=>server.close(resolve)); }
