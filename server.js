const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const TOKEN = process.env.BOT_TOKEN;
if (!TOKEN) { console.error('BOT_TOKEN is not set'); process.exit(1); }
const ADMINS = (process.env.ADMIN_IDS || '').split(',').map(s => Number(s.trim())).filter(Boolean);
const FILE = path.join(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname, 'db.json');

let db = { cargos: [], firms: {}, tickets: [] };
try {
  const old = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (Array.isArray(old)) db.cargos = old; else db = old;
} catch (e) { if (e.code !== 'ENOENT') throw e; }
function save() {
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(db));
  fs.renameSync(FILE + '.tmp', FILE);
}

// Проверяем, что запрос действительно пришёл из Telegram
function auth(init) {
  const p = new URLSearchParams(init || '');
  const hash = p.get('hash');
  p.delete('hash');
  const str = [...p].map(([k, v]) => k + '=' + v).sort().join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  const own = crypto.createHmac('sha256', key).update(str).digest('hex');
  if (own !== hash || Date.now() / 1000 - p.get('auth_date') > 86400) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}
async function notify(chat_id, text, extra) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id, text, ...extra })
    });
    return r.ok;
  } catch (e) { console.error(e.message); return false; }
}
const toAdmins = text => ADMINS.forEach(id => notify(id, text));
const str = (v, n = 80) => String(v ?? '').trim().slice(0, n);
class Fail { constructor(code) { this.code = code; } }

const FIELDS = ['company', 'from', 'to', 'cargo', 'weight', 'volume', 'truck', 'price', 'currency', 'date', 'phone', 'username', 'comment'];
function cargoData(body, uid) {
  const firm = db.firms[uid];
  if (firm?.status !== 'approved') throw new Fail(403);
  const c = {};
  for (const k of FIELDS) c[k] = str(body[k], k === 'comment' ? 500 : 80);
  c.username = c.username.replace(/\W/g, '');
  if (!firm.names.includes(c.company) || !c.from || !c.to || !c.phone || !(Number(c.weight) > 0)) throw new Fail(400);
  return c;
}
const approved = c => db.firms[c.owner]?.status === 'approved';
function show(c, uid) {
  const { owner, views, likes, ...rest } = c;
  return { ...rest, views: views.length, likes: likes.length, liked: likes.includes(uid), mine: owner === uid, verified: approved(c) };
}

const DOMAIN = process.env.RAILWAY_PUBLIC_DOMAIN;
const HOOK = crypto.createHash('sha256').update(TOKEN).digest('hex');
const TRUCKS = { tent: 'Тент', ref: 'Рефрижератор', bort: 'Бортовой', cont: 'Контейнеровоз', other: 'Другой кузов' };
const cargoText = c => [
  `📦 ${c.from} → ${c.to}`,
  [c.cargo, c.weight + ' т', c.volume && c.volume + ' м³', TRUCKS[c.truck]].filter(Boolean).join(', '),
  `💰 ${c.price ? c.price + ' ' + c.currency : 'Договорная'}`,
  c.date && '📅 ' + c.date,
  `🏢 ${c.company} ✓`,
  `📞 ${c.phone}${c.username ? '  @' + c.username : ''}`,
  c.comment
].filter(Boolean).join('\n');

function addCargo(data, uid) {
  if (db.cargos.filter(c => c.owner === uid).length >= 200) throw new Fail(429);
  db.cargos.push({ ...data, id: crypto.randomUUID(), owner: uid, views: [], likes: [] });
  save();
  if (process.env.CHANNEL_ID) notify(process.env.CHANNEL_ID, cargoText(data));
}

const TXT = {
  ru: { hi: 'Кто вы?', driver: '🚚 Я водитель', firm: '🏢 Я фирма', app: 'Открыть приложение', more: 'Подробнее', next: 'Ещё грузы', pick: 'Свежие грузы 👆', none: 'Грузов пока нет', stat: 'Ваши грузы|Просмотры|Лайки', reg: 'Зарегистрируйте фирму в приложении.', pending: 'Фирма на проверке.', blocked: 'Фирма заблокирована.' },
  uz: { hi: 'Siz kimsiz?', driver: '🚚 Men haydovchiman', firm: '🏢 Men firmaman', app: 'Ilovani ochish', more: 'Batafsil', next: 'Yana yuklar', pick: 'Yangi yuklar 👆', none: 'Hozircha yuk yo‘q', stat: 'Yuklaringiz|Ko‘rishlar|Layklar', reg: 'Firmani ilovada ro‘yxatdan o‘tkazing.', pending: 'Firma tekshirilmoqda.', blocked: 'Firma bloklangan.' },
  en: { hi: 'Who are you?', driver: '🚚 I’m a driver', firm: '🏢 I’m a company', app: 'Open app', more: 'Details', next: 'More cargo', pick: 'Latest cargo 👆', none: 'No cargo yet', stat: 'Your cargo|Views|Likes', reg: 'Register your company in the app.', pending: 'Company under review.', blocked: 'Company blocked.' }
};
const callTg = (method, body) => fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

async function onUpdate({ message, callback_query: q }) {
  const m = q ? q.message : message;
  if (m?.chat?.type !== 'private') return;
  const id = m.chat.id, code = (q || message).from.language_code || '';
  const T = TXT[code.startsWith('uz') ? 'uz' : code.startsWith('ru') ? 'ru' : 'en'];
  const app = (text, query = '') => ({ text, web_app: { url: `https://${DOMAIN}/${query}` } });
  const say = (text, rows) => notify(id, text, { reply_markup: { inline_keyboard: rows } });
  if (!q) return say(T.hi, [[{ text: T.driver, callback_data: 'driver:0' }], [{ text: T.firm, callback_data: 'firm' }]]);
  await callTg('answerCallbackQuery', { callback_query_id: q.id });

  if (q.data === 'firm') {
    const firm = db.firms[id], mine = db.cargos.filter(c => c.owner === id);
    if (firm?.status !== 'approved') return say(T[firm?.status] || T.reg, [[app(T.app, '?view=company')]]);
    const nums = [mine.length, mine.reduce((n, c) => n + c.views.length, 0), mine.reduce((n, c) => n + c.likes.length, 0)];
    return say(`🏢 ${firm.name}\n` + T.stat.split('|').map((label, i) => `${label}: ${nums[i]}`).join('\n'), [[app(T.app, '?view=company')]]);
  }

  const offset = Number(q.data.split(':')[1]) || 0;
  const all = db.cargos.filter(approved).reverse();
  const page = all.slice(offset, offset + 5);
  if (!page.length) return say(T.none, [[app(T.app)]]);
  for (const c of page) await say(cargoText(c), [[app(T.more, '?cargo=' + c.id)]]);
  const rows = [[app(T.app)]];
  if (all.length > offset + 5) rows.unshift([{ text: T.next, callback_data: 'driver:' + (offset + 5) }]);
  return say(T.pick, rows);
}

function route(method, url, body, user) {
  const uid = user.id, admin = ADMINS.includes(uid);
  const [, section, id, action] = url.split('/').slice(1);
  const part = url.split('/').slice(2);
  if (part[0] === 'me') return { id: uid, admin, firm: db.firms[uid] || null };

  if (part[0] === 'firm' && method === 'POST') {
    if (db.firms[uid]?.status === 'blocked') throw new Fail(403);
    const f = { name: str(body.name), person: str(body.person), tin: str(body.tin, 20), phone: str(body.phone, 30), username: str(body.username, 40), aliases: str(body.aliases, 300) };
    if (!f.name || !f.person || !f.tin || !f.phone) throw new Fail(400);
    f.names = [f.name, ...f.aliases.split(',').map(s => str(s)).filter(Boolean).slice(0, 5)];
    const low = f.names.map(n => n.toLowerCase());
    if (Object.entries(db.firms).some(([k, x]) => +k !== uid && x.status === 'approved' && x.names.some(n => low.includes(n.toLowerCase())))) throw new Fail(409);
    db.firms[uid] = { ...f, status: 'pending' };
    save();
    toAdmins(`Новая фирма на проверку: ${f.names.join(', ')}\nСТИР: ${f.tin}\n${f.phone}`);
    return {};
  }

  if (part[0] === 'tickets' && method === 'POST') {
    const text = str(body.text, 1000);
    if (!text) throw new Fail(400);
    if (db.tickets.filter(t => t.user === uid && t.open).length >= 5) throw new Fail(429);
    const c = db.cargos.find(x => x.id === body.cargo);
    const about = c ? `${c.company}: ${c.from} → ${c.to} (${c.id})` : '';
    db.tickets.push({ id: crypto.randomUUID(), user: uid, from: str(user.username || user.first_name), about, text, open: true });
    save();
    toAdmins(`Новое обращение\n${about}\n${text}`);
    return {};
  }

  if (part[0] === 'admin') {
    if (!admin) throw new Fail(403);
    const [, kind, key] = part;
    if (!kind) return { tickets: db.tickets.filter(t => t.open), firms: Object.entries(db.firms).map(([k, f]) => ({ ...f, id: k })) };
    if (kind === 'firm' && db.firms[key] && ['approved', 'blocked'].includes(body.status)) {
      db.firms[key].status = body.status;
      save();
      notify(Number(key), body.status === 'approved' ? 'Ваша фирма подтверждена ✅' : 'Ваша фирма заблокирована.');
      return {};
    }
    const t = db.tickets.find(x => x.id === key);
    if (kind === 'ticket' && t) {
      const answer = str(body.answer, 1000);
      return (answer ? notify(t.user, 'Поддержка: ' + answer) : Promise.resolve(true)).then(ok => {
        if (!ok) throw new Fail(502);
        t.open = false;
        save();
        return {};
      });
    }
    throw new Fail(404);
  }

  if (part[0] !== 'cargos') throw new Fail(404);
  const [, cid, act] = part;
  if (!cid && method === 'GET') return db.cargos.filter(c => approved(c) || c.owner === uid || admin).map(c => show(c, uid)).reverse();
  if (!cid && method === 'POST') {
    const data = cargoData(body, uid);
    addCargo(data, uid);
    return {};
  }
  const item = db.cargos.find(c => c.id === cid);
  if (!item) throw new Fail(404);
  if (act && method === 'POST' && approved(item)) {
    const list = act === 'view' ? item.views : item.likes;
    const i = list.indexOf(uid);
    if (i < 0) list.push(uid); else if (act === 'like') list.splice(i, 1);
    save();
    return show(item, uid);
  }
  if (method === 'DELETE' && (item.owner === uid || admin)) db.cargos = db.cargos.filter(c => c !== item);
  else if (method === 'PUT' && item.owner === uid) Object.assign(item, cargoData(body, uid));
  else throw new Fail(403);
  save();
  return {};
}

function send(res, code, data, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
}
http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html')), 'text/html');
  if (url === '/telegram' && req.method === 'POST') {
    if (req.headers['x-telegram-bot-api-secret-token'] !== HOOK) return send(res, 401, {});
    let update = '';
    req.setEncoding('utf8');
    req.on('data', d => { update += d; if (update.length > 100000) req.destroy(); });
    req.on('end', () => {
      send(res, 200, {});
      try { onUpdate(JSON.parse(update)).catch(console.error); } catch (e) { console.error(e); }
    });
    return;
  }
  if (!url.startsWith('/api/')) return send(res, 404, {});
  const user = auth(req.headers['x-init-data']);
  if (!user) return send(res, 401, {});
  let raw = '';
  req.on('data', d => { raw += d; if (raw.length > 10000) req.destroy(); });
  req.on('end', async () => {
    try { send(res, 200, await route(req.method, url, JSON.parse(raw || '{}') || {}, user)); }
    catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      send(res, e.code || 500, {});
    }
  });
}).listen(process.env.PORT || 3000, '0.0.0.0', async () => {
  console.log('Started');
  if (!DOMAIN) return console.log('No public domain: bot commands are off');
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/setWebhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `https://${DOMAIN}/telegram`, secret_token: HOOK, allowed_updates: ['message', 'callback_query'] })
  });
  console.log('Webhook:', await r.text());
});
