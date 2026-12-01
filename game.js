const $ = s => document.querySelector(s);
const cv = $('#c'), ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
let sid, weapon, P, wave = 0, score = 0, kills = 0, state = 'menu', running = false, last = 0;
let enemies = [], pb = [], eb = [], fx = [], swing = null;
let runStart = 0, runTime = 0, timerRunning = false;
const fmtTime = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const keys = {}, mouse = { x: W / 2, y: H / 2, down: false };

// ---- backend helper (GET when no body, POST otherwise) ----
const api = (path, body) => fetch('/api/' + path, body === undefined ? {} : {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ sid, ...body })
}).then(r => r.json());

// ---- screens ----
const show = id => ['menu', 'game', 'scores'].forEach(s => $('#' + s).classList.toggle('hidden', s !== id));
const overlay = html => { const o = $('#overlay'); o.innerHTML = html; o.classList.remove('hidden'); };
const hideOv = () => $('#overlay').classList.add('hidden');

document.querySelectorAll('#menu .card').forEach(b => b.onclick = () => {
  document.querySelectorAll('#menu .card').forEach(c => c.classList.remove('sel'));
  b.classList.add('sel'); weapon = b.dataset.w; $('#start').disabled = false;
});
$('#start').onclick = () => startGame().catch(() => alert('Backend not reachable. Run: python server.py'));
$('#showScores').onclick = openScores;
$('#back').onclick = () => show('menu');

async function openScores() {
  const list = await api('scores');
  $('#list').innerHTML = list.length ? list.map((s, i) =>
    `<li><span>${i + 1}. ${s.name.replace(/[<>&]/g, '')}</span><span>${s.score} pts | wave ${s.wave}${s.time != null ? ' | ' + fmtTime(s.time) : ''} | ${s.weapon}${s.won ? ' | won' : ''}</span></li>`).join('')
    : '<li>No scores yet. Finish a run to claim the first spot.</li>';
  show('scores');
}

// ---- run flow ----
async function startGame() {
  const r = await api('new', { weapon });
  sid = r.sid; P = { ...r.player, x: W / 2, y: H / 2, r: 14, inv: 0, cdt: 0, flash: 0 };
  wave = 0; score = 0; kills = 0; enemies = []; pb = []; eb = []; fx = []; swing = null;
  runStart = performance.now(); runTime = 0; timerRunning = true;
  show('game'); hideOv();
  if (!running) { running = true; requestAnimationFrame(t => { last = t; loop(t); }); }
  await nextWave();
}

async function nextWave() {
  const r = await api('wave', {}); wave = r.wave; state = 'banner';
  const boss = r.enemies.some(e => e.kind.startsWith('boss'));
  overlay(`<h2>Wave ${wave}</h2>${boss ? '<p class="warn">Boss incoming</p>' : ''}`);
  enemies = r.enemies.map(spawn); pb = []; eb = [];
  await new Promise(s => setTimeout(s, 1600));
  hideOv(); state = 'play';
}

function spawn(e) {
  const side = Math.floor(Math.random() * 4), t = Math.random();
  const x = side < 2 ? t * W : side === 2 ? 0 : W, y = side < 2 ? (side === 0 ? 0 : H) : t * H;
  const r = e.kind.startsWith('boss') ? 34 : 14;
  return { ...e, x, y, r, max: e.hp, flash: 0, st: 'walk', t: 2.5, bounces: 0, cdt: Math.random() * (e.cooldown || 1) + 0.5 };
}

async function showUpgrades() {
  const r = await api('upgrades', {});
  overlay(`<h2>Wave ${wave} cleared</h2><p>Pick an upgrade</p><div class="row">${r.options.map(o =>
    `<button class="card" data-k="${o.key}"><b>${o.name}</b><small>${o.desc}</small></button>`).join('')}</div>`);
  document.querySelectorAll('#overlay .card').forEach(b => b.onclick = async () => {
    const u = await api('upgrade', { key: b.dataset.k });
    Object.assign(P, u.player); hideOv(); nextWave();
  });
}

function end(won) {
  if (state === 'over') return;
  state = 'over';
  if (timerRunning) { runTime = (performance.now() - runStart) / 1000; timerRunning = false; }
  overlay(`<h2>${won ? 'Victory' : 'You died'}</h2><p>Score ${score} | Wave ${wave} | Time ${fmtTime(runTime)}</p>
    <input id="nm" maxlength="12" placeholder="Your name"><div class="row">
    <button id="sub">Save score</button><button id="skip" class="ghost">Main menu</button></div>`);
  $('#sub').onclick = async () => { await api('submit', { name: $('#nm').value.trim() || 'Player' }); hideOv(); openScores(); };
  $('#skip').onclick = () => { hideOv(); show('menu'); };
}

// ---- backend-driven damage ----
async function hitEnemy(e) {
  const r = await api('hit_enemy', { id: e.id });
  if (r.ignored) return;
  e.hp = r.hp; e.flash = 0.1; score = Math.max(score, r.score);
  fx.push({ x: e.x, y: e.y - e.r, t: 0.7, s: (r.crit ? 'CRIT ' : '') + r.dmg, c: r.crit ? '#ffcc4d' : '#fff' });
  if (r.dead) { enemies = enemies.filter(x => x !== e); kills++; }
  if (r.cleared) {
    P.hp = r.playerHp; state = 'clear'; eb = []; pb = [];
    setTimeout(() => r.victory ? end(true) : showUpgrades(), 700);
  }
}

async function hurt(src) {
  if (P.inv > 0 || state === 'over') return;
  P.inv = 0.5;
  const r = await api('hit_player', { src });
  if (!r.dmg) return;
  P.hp = r.hp; P.flash = 0.15;
  fx.push({ x: P.x, y: P.y - 20, t: 0.7, s: '-' + r.dmg, c: '#ff5a5a' });
  if (r.dead) end(false);
}

// ---- simulation ----
const mv = (e, ux, uy, sp, dt) => {
  e.x = Math.max(e.r, Math.min(W - e.r, e.x + ux * sp * dt));
  e.y = Math.max(e.r, Math.min(H - e.r, e.y + uy * sp * dt));
};
// Keep enemies from stacking on top of each other. Overlapping pairs are pushed
// apart (a few passes so dense crowds settle), and bigger monsters shove
// smaller ones out of the way. The small buffer leaves a visible gap.
function separateEnemies() {
  const PAD = 1.5;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < enemies.length; i++) {
      const a = enemies[i];
      for (let j = i + 1; j < enemies.length; j++) {
        const b = enemies[j], min = a.r + b.r + PAD;
        let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
        if (d >= min) continue;
        if (d < 0.001) { dx = 1; dy = 0; } else { dx /= d; dy /= d; }
        const push = min - d, aw = b.r / (a.r + b.r), bw = a.r / (a.r + b.r);
        a.x -= dx * push * aw; a.y -= dy * push * aw;
        b.x += dx * push * bw; b.y += dy * push * bw;
        a.x = Math.max(a.r, Math.min(W - a.r, a.x)); a.y = Math.max(a.r, Math.min(H - a.r, a.y));
        b.x = Math.max(b.r, Math.min(W - b.r, b.x)); b.y = Math.max(b.r, Math.min(H - b.r, b.y));
      }
    }
  }
}

function shoot(e, ang, src) {
  eb.push({ x: e.x, y: e.y, vx: Math.cos(ang) * e.bspeed, vy: Math.sin(ang) * e.bspeed, src });
}

function update(dt) {
  if (timerRunning) runTime = (performance.now() - runStart) / 1000;
  fx.forEach(f => { f.t -= dt; f.y -= 25 * dt; }); fx = fx.filter(f => f.t > 0);
  if (state !== 'play') return;
  P.cdt -= dt; P.inv -= dt; P.flash -= dt;
  if (swing) { swing.t -= dt; if (swing.t <= 0) swing = null; }

  let dx = (keys.d || 0) - (keys.a || 0), dy = (keys.s || 0) - (keys.w || 0);
  const m = Math.hypot(dx, dy) || 1;
  mv(P, dx / m, dy / m, P.speed, dt);

  const ang = Math.atan2(mouse.y - P.y, mouse.x - P.x);
  if (mouse.down && P.cdt <= 0) {
    P.cdt = P.cooldown;
    if (P.weapon === 'sword') {
      swing = { a: ang, t: 0.15 };
      enemies.slice().forEach(e => {
        if (Math.hypot(e.x - P.x, e.y - P.y) > P.range + e.r) return;
        const da = Math.abs(((Math.atan2(e.y - P.y, e.x - P.x) - ang + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        if (da < P.arc / 2) hitEnemy(e);
      });
    } else pb.push({ x: P.x, y: P.y, vx: Math.cos(ang) * P.bspeed, vy: Math.sin(ang) * P.bspeed });
  }

  pb.forEach(b => {
    b.x += b.vx * dt; b.y += b.vy * dt;
    const e = enemies.find(e => Math.hypot(e.x - b.x, e.y - b.y) < e.r + 4);
    if (e) { b.dead = true; hitEnemy(e); }
    if (b.x < 0 || b.x > W || b.y < 0 || b.y > H) b.dead = true;
  });
  pb = pb.filter(b => !b.dead);

  for (const e of enemies) {
    e.flash -= dt;
    const d = Math.hypot(P.x - e.x, P.y - e.y) || 1, ux = (P.x - e.x) / d, uy = (P.y - e.y) / d;
    const touch = d < e.r + P.r;
    if (e.kind === 'melee') {
      mv(e, ux, uy, e.speed, dt); if (touch) hurt('melee');
    } else if (e.kind === 'shooter') {
      const k = d > 260 ? 1 : d < 180 ? -1 : 0;
      mv(e, ux * k, uy * k, e.speed, dt);
      if ((e.cdt -= dt) <= 0) { e.cdt = e.cooldown; shoot(e, Math.atan2(uy, ux), 'bullet'); }
    } else if (e.kind === 'boss_melee') {
      e.t -= dt;
      if (e.st === 'walk') {
        mv(e, ux, uy, e.speed, dt); if (touch) hurt('boss_melee');
        if (e.t <= 0) { e.st = 'warn'; e.t = e.warn; e.ux = ux; e.uy = uy; }
      } else if (e.st === 'warn') {            // red charging warning, aim locks in the last 0.3s
        if (e.t > 0.3) { e.ux = ux; e.uy = uy; }
        if (e.t <= 0) { e.st = 'charge'; e.t = 2.4; e.bounces = 0; }
      } else if (e.st === 'charge') {
        mv(e, e.ux, e.uy, e.charge_speed, dt); if (touch) hurt('boss_charge');
        // Ricochet off the wall up to three times before stopping to rest.
        const hitX = (e.ux < 0 && e.x <= e.r) || (e.ux > 0 && e.x >= W - e.r);
        const hitY = (e.uy < 0 && e.y <= e.r) || (e.uy > 0 && e.y >= H - e.r);
        if (hitX || hitY) {
          if (hitX) e.ux = -e.ux;
          if (hitY) e.uy = -e.uy;
          e.bounces = (e.bounces || 0) + 1;
          e.flash = 0.12;
          e.x = Math.max(e.r + 0.5, Math.min(W - e.r - 0.5, e.x));
          e.y = Math.max(e.r + 0.5, Math.min(H - e.r - 0.5, e.y));
          if (e.bounces >= 3) { e.st = 'rest'; e.t = 1; }
          else e.t = 2.4;                    // long enough to reach the next wall
        }
        if (e.t <= 0) { e.st = 'rest'; e.t = 1; }
      } else if (e.t <= 0) { e.st = 'walk'; e.t = 2.5; }
    } else {                                    // boss_shooter: fires nonstop at normal rate
      const k = d < 240 ? -1 : 0.3;
      mv(e, ux * k - uy * 0.8, uy * k + ux * 0.8, e.speed, dt);
      if ((e.cdt -= dt) <= 0) {
        e.cdt = e.cooldown; const a = Math.atan2(uy, ux);
        [-0.28, 0, 0.28].forEach(o => shoot(e, a + o, 'boss_bullet'));
      }
      if (touch) hurt('boss_bullet');
    }
  }

  separateEnemies();

  eb.forEach(b => {
    b.x += b.vx * dt; b.y += b.vy * dt;
    if (Math.hypot(P.x - b.x, P.y - b.y) < P.r + 5) { b.dead = true; hurt(b.src); }
    if (b.x < -10 || b.x > W + 10 || b.y < -10 || b.y > H + 10) b.dead = true;
  });
  eb = eb.filter(b => !b.dead);
}

// ---- rendering ----
const circle = (x, y, r, c) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); };

// Shared: which way the enemy is "looking" (bosses face their locked charge dir).
const faceAngle = e => (e.kind === 'boss_melee' && (e.st === 'warn' || e.st === 'charge'))
  ? Math.atan2(e.uy, e.ux)
  : Math.atan2(P.y - e.y, P.x - e.x);

function drawSpider(e, now, big) {
  const r = e.r, rate = big ? 6 : 10;
  ctx.save(); ctx.translate(e.x, e.y); ctx.rotate(faceAngle(e));
  // eight bent, wiggling legs
  ctx.strokeStyle = big ? '#2b2136' : '#33253f';
  ctx.lineWidth = big ? 4 : 2; ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const a = side * (0.5 + i * 0.6) + Math.sin(now * rate + i * 1.6 + (side > 0 ? 0 : Math.PI)) * 0.14;
      const kx = Math.cos(a) * r * (big ? 1.15 : 1.05), ky = Math.sin(a) * r * (big ? 1.15 : 1.05);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55);
      ctx.lineTo(kx, ky);
      ctx.lineTo(kx + Math.cos(a + side * 0.5) * r * (big ? 0.95 : 0.7),
                 ky + Math.sin(a + side * 0.5) * r * (big ? 0.95 : 0.7));
      ctx.stroke();
    }
  }
  // abdomen and head
  ctx.fillStyle = big ? '#241a2e' : '#3a2a47';
  ctx.beginPath(); ctx.ellipse(-r * 0.35, 0, r * 0.85, r * 0.7, 0, 0, 7); ctx.fill();
  ctx.fillStyle = big ? '#3a2545' : '#4a3560';
  ctx.beginPath(); ctx.ellipse(r * 0.35, 0, r * 0.55, r * 0.5, 0, 0, 7); ctx.fill();
  if (big) {   // teal hourglass, matching the old boss colour
    const ax = -r * 0.35;
    ctx.fillStyle = 'rgba(26,188,156,0.9)';
    ctx.beginPath(); ctx.moveTo(ax - r * 0.18, -r * 0.34); ctx.lineTo(ax + r * 0.18, -r * 0.34); ctx.lineTo(ax, 0); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(ax - r * 0.18, r * 0.34); ctx.lineTo(ax + r * 0.18, r * 0.34); ctx.lineTo(ax, 0); ctx.closePath(); ctx.fill();
    // dripping silk at the mouth
    ctx.strokeStyle = 'rgba(220,235,255,0.55)'; ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(r * 0.82, -r * 0.08); ctx.lineTo(r * 1.08, -r * 0.2);
    ctx.moveTo(r * 0.82, r * 0.08); ctx.lineTo(r * 1.02, r * 0.22);
    ctx.stroke();
  }
  // eyes
  ctx.fillStyle = big ? '#aef0ff' : '#ff4d4d';
  const eyes = big ? [[0.6, -0.22, 0.1], [0.6, 0.22, 0.1], [0.42, -0.34, 0.07], [0.42, 0.34, 0.07]]
                   : [[0.62, -0.18, 0.12], [0.62, 0.18, 0.12]];
  for (const [ex, ey, er] of eyes) { ctx.beginPath(); ctx.arc(r * ex, r * ey, r * er, 0, 7); ctx.fill(); }
  ctx.restore();
}

function drawSkeleton(e, now) {
  const r = e.r, x = e.x, y = e.y + Math.sin(now * 4 + e.id) * 1.5;
  // tattered purple cowl
  ctx.fillStyle = '#4a2b63';
  ctx.beginPath(); ctx.arc(x, y, r * 1.02, 0, 7); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x - r * 0.9, y - r * 0.1);
  ctx.quadraticCurveTo(x, y - r * 1.5, x + r * 0.9, y - r * 0.1);
  ctx.closePath(); ctx.fill();
  // skull and jaw
  ctx.fillStyle = '#efe7d2';
  ctx.beginPath(); ctx.arc(x, y - r * 0.05, r * 0.82, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.ellipse(x, y + r * 0.5, r * 0.46, r * 0.3, 0, 0, 7); ctx.fill();
  // sockets, nose and teeth
  ctx.fillStyle = '#231a14';
  circle(x - r * 0.3, y - r * 0.15, r * 0.2, '#231a14');
  circle(x + r * 0.3, y - r * 0.15, r * 0.2, '#231a14');
  ctx.beginPath(); ctx.moveTo(x, y + r * 0.02); ctx.lineTo(x - r * 0.09, y + r * 0.22); ctx.lineTo(x + r * 0.09, y + r * 0.22); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#231a14'; ctx.lineWidth = Math.max(1, r * 0.08);
  ctx.beginPath(); ctx.moveTo(x - r * 0.3, y + r * 0.44); ctx.lineTo(x + r * 0.3, y + r * 0.44); ctx.stroke();
  for (let i = -2; i <= 2; i++) {
    ctx.beginPath(); ctx.moveTo(x + i * r * 0.12, y + r * 0.36); ctx.lineTo(x + i * r * 0.12, y + r * 0.52); ctx.stroke();
  }
}

function drawMinotaur(e, now) {
  const r = e.r, bob = e.st === 'charge' ? 0 : Math.sin(now * 5 + e.id) * 1.5;
  ctx.save(); ctx.translate(e.x, e.y + bob); ctx.rotate(faceAngle(e));
  // furred body
  ctx.fillStyle = '#5a3a26';
  ctx.beginPath(); ctx.arc(-r * 0.12, 0, r * 0.92, 0, 7); ctx.fill();
  // head and muzzle
  ctx.fillStyle = '#7b4f2f';
  ctx.beginPath(); ctx.arc(r * 0.28, 0, r * 0.62, 0, 7); ctx.fill();
  ctx.fillStyle = '#a8744c';
  ctx.beginPath(); ctx.ellipse(r * 0.62, 0, r * 0.32, r * 0.24, 0, 0, 7); ctx.fill();
  circle(r * 0.72, -r * 0.09, r * 0.05, '#2a160c');
  circle(r * 0.72, r * 0.09, r * 0.05, '#2a160c');
  // big curved horns
  ctx.strokeStyle = '#e9dbb6'; ctx.lineWidth = r * 0.17; ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(r * 0.02, side * r * 0.44);
    ctx.quadraticCurveTo(r * 0.5, side * r * 0.98, r * 1.05, side * r * 0.55);
    ctx.stroke();
  }
  // glowing eyes, brighter while winding up a charge
  const eye = (e.st === 'warn' || e.st === 'charge') ? '#ff2a2a' : '#ff6a3d';
  circle(r * 0.42, -r * 0.22, r * 0.09, eye);
  circle(r * 0.42, r * 0.22, r * 0.09, eye);
  // gold nose ring
  ctx.strokeStyle = '#e8c25a'; ctx.lineWidth = Math.max(1.5, r * 0.06);
  ctx.beginPath(); ctx.arc(r * 0.85, 0, r * 0.16, -Math.PI / 2, Math.PI / 2); ctx.stroke();
  ctx.restore();
}

function drawEnemy(e, now) {
  if (e.kind === 'melee') drawSpider(e, now, false);
  else if (e.kind === 'shooter') drawSkeleton(e, now);
  else if (e.kind === 'boss_melee') drawMinotaur(e, now);
  else drawSpider(e, now, true);   // boss_shooter: giant web-spitting spider
  if (e.flash > 0) {               // hit flash overlay
    ctx.save(); ctx.globalAlpha = 0.6;
    circle(e.x, e.y, e.r * 1.05, '#fff');
    ctx.restore();
  }
}

function drawWebBullet(b, now) {
  const x = b.x, y = b.y;
  ctx.strokeStyle = 'rgba(220,235,255,0.4)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - b.vx * 0.05, y - b.vy * 0.05); ctx.stroke();
  ctx.fillStyle = 'rgba(200,230,255,0.22)';
  ctx.strokeStyle = 'rgba(225,240,255,0.9)';
  ctx.beginPath(); ctx.arc(x, y, 6.5, 0, 7); ctx.fill(); ctx.stroke();
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3 + now * 2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * 6.5, y + Math.sin(a) * 6.5); ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(x, y, 3.2, 0, 7); ctx.stroke();
}

function draw() {
  ctx.fillStyle = '#14100d'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#1f1812'; ctx.beginPath();
  for (let i = 0; i <= W; i += 40) { ctx.moveTo(i, 0); ctx.lineTo(i, H); }
  for (let i = 0; i <= H; i += 40) { ctx.moveTo(0, i); ctx.lineTo(W, i); }
  ctx.stroke();
  if (!P) return;

  const now = Date.now() / 1000;
  for (const e of enemies) {
    if (e.st === 'warn') {
      ctx.save(); ctx.translate(e.x, e.y); ctx.rotate(Math.atan2(e.uy, e.ux));
      ctx.fillStyle = `rgba(255,40,40,${0.25 + 0.2 * Math.sin(Date.now() / 50)})`;
      ctx.fillRect(0, -e.r, 1400, e.r * 2); ctx.restore();
    }
    drawEnemy(e, now);
    ctx.fillStyle = '#000'; ctx.fillRect(e.x - e.r, e.y - e.r - 10, e.r * 2, 5);
    ctx.fillStyle = '#7aa84e'; ctx.fillRect(e.x - e.r, e.y - e.r - 10, e.r * 2 * Math.max(0, e.hp / e.max), 5);
    if (e.st === 'warn') { ctx.fillStyle = '#ff4040'; ctx.font = '20px monospace'; ctx.fillText('!', e.x - 5, e.y - e.r - 16); }
  }
  pb.forEach(b => circle(b.x, b.y, 4, '#ffd36b'));
  eb.forEach(b => b.src === 'boss_bullet' ? drawWebBullet(b, now) : circle(b.x, b.y, 5, '#ff6b3d'));

  const ang = Math.atan2(mouse.y - P.y, mouse.x - P.x);
  circle(P.x, P.y, P.r, P.flash > 0 ? '#ff8a8a' : '#4aa3df');
  ctx.strokeStyle = '#efe3c8'; ctx.lineWidth = 4; ctx.beginPath();
  ctx.moveTo(P.x, P.y); ctx.lineTo(P.x + Math.cos(ang) * 24, P.y + Math.sin(ang) * 24); ctx.stroke();
  if (swing) {
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 6; ctx.beginPath();
    ctx.arc(P.x, P.y, P.range, swing.a - P.arc / 2, swing.a + P.arc / 2); ctx.stroke();
  }
  ctx.lineWidth = 1; ctx.font = '12px monospace';
  fx.forEach(f => { ctx.globalAlpha = Math.min(1, f.t * 2); ctx.fillStyle = f.c; ctx.fillText(f.s, f.x - 10, f.y); });
  ctx.globalAlpha = 1;

  $('#hp').style.width = Math.max(0, P.hp / P.max * 100) + '%';
  $('#hpt').textContent = `${P.hp}/${P.max}`;
  $('#wave').textContent = wave + '/10'; $('#kills').textContent = kills; $('#score').textContent = score;
  $('#time').textContent = fmtTime(runTime);

  const boss = enemies.find(e => e.kind.startsWith('boss'));
  $('#bossbar').classList.toggle('hidden', !boss);
  if (boss) {
    $('#bossname').textContent = boss.kind === 'boss_melee' ? 'Minotaur' : 'Giant Spider';
    $('#bosshp').style.width = Math.max(0, boss.hp / boss.max * 100) + '%';
    $('#bosshpt').textContent = `${Math.max(0, Math.ceil(boss.hp))}/${boss.max}`;
  }
}

function loop(t) {
  const dt = Math.min(0.05, (t - last) / 1000); last = t;
  update(dt); draw(); requestAnimationFrame(loop);
}

// ---- input ----
// Use e.code so movement keeps working with IMEs / non-US keyboard layouts,
// and support arrow keys alongside WASD.
const MOVE_KEYS = {
  KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd',
  ArrowUp: 'w', ArrowLeft: 'a', ArrowDown: 's', ArrowRight: 'd',
};
const typing = e => /^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable;
const moveKey = e => MOVE_KEYS[e.code] || MOVE_KEYS['Key' + (e.key || '').toUpperCase()];
addEventListener('keydown', e => {
  if (typing(e)) return;                 // don't hijack the name input
  const k = moveKey(e);
  if (k) { keys[k] = 1; e.preventDefault(); }
});
addEventListener('keyup', e => { const k = moveKey(e); if (k) keys[k] = 0; });
addEventListener('blur', () => Object.keys(keys).forEach(k => { keys[k] = 0; }));
cv.addEventListener('mousemove', e => {
  const r = cv.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) * W / r.width; mouse.y = (e.clientY - r.top) * H / r.height;
});
cv.addEventListener('mousedown', () => mouse.down = true);
addEventListener('mouseup', () => mouse.down = false);
