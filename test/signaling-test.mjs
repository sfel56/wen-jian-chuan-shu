const base = 'http://127.0.0.1:8787';
const room = 'TEST' + Math.floor(Math.random() * 9000 + 1000);

function waitMessage(ws, predicate, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for ' + label)), 5000);
    function onMessage(event) {
      const data = JSON.parse(event.data);
      if (predicate(data)) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMessage);
        resolve(data);
      }
    }
    ws.addEventListener('message', onMessage);
  });
}

async function main() {
  const health = await (await fetch(base + '/api/health')).json();
  if (!health.ok) throw new Error('health failed');

  const ice = await (await fetch(base + '/api/ice')).json();
  if (!Array.isArray(ice.iceServers) || ice.turnConfigured !== false) throw new Error('ice failed');

  const html = await (await fetch(base + '/')).text();
  if (!html.includes('文件传输') || !html.includes('/app.js')) throw new Error('html failed');

  const a = new WebSocket('ws://127.0.0.1:8787/api/ws?room=' + room);
  const roleA = await waitMessage(a, d => d.type === 'role', 'role A');
  if (roleA.role !== 'host') throw new Error('A should be host');

  const b = new WebSocket('ws://127.0.0.1:8787/api/ws?room=' + room);
  const [roleB, joinedA] = await Promise.all([
    waitMessage(b, d => d.type === 'role', 'role B'),
    waitMessage(a, d => d.type === 'peer-joined', 'peer joined A')
  ]);
  if (roleB.role !== 'guest') throw new Error('B should be guest');

  const signalPromise = waitMessage(b, d => d.type === 'signal' && d.data && d.data.test === 'hello', 'signal relay');
  a.send(JSON.stringify({ type: 'signal', data: { test: 'hello' } }));
  await signalPromise;

  const c = new WebSocket('ws://127.0.0.1:8787/api/ws?room=' + room);
  const full = await waitMessage(c, d => d.type === 'error' && d.code === 'room_full', 'room full');
  if (!full) throw new Error('room full failed');
  c.close();

  const promotedPromise = waitMessage(b, d => d.type === 'role' && d.role === 'host' && d.promoted, 'promotion');
  a.close();
  await promotedPromise;
  b.close();

  console.log(JSON.stringify({ ok: true, room, health, iceServers: ice.iceServers.length, signaling: 'host/guest/relay/full/promotion OK' }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
