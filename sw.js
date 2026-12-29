// Уведомления ОС на телефон (db/36): принять уведомление и открыть ОС по нажатию. И хранение программы кассы на телефоне
// кассира (29.12.2026, внизу файла): у всех остальных хранилища нет, и запросы идут в сеть, как без службы.
// Область — папка, откуда он загружен (./): корень сайта или просмотр preview/pr-N/
// Напоминание о заказе, ждущем подтверждения (db/123): в нём tag (новое заменяет прежнее о том же заказе) и accept —
// пропуск для кнопки «Принято» (у напоминания о заказе ко времени, db/129, — accept_title «Принял») прямо в уведомлении (Android; iPhone кнопок не показывает — там нажатие открывает кассу)

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

const icon = () => new URL('icon-192.png', self.registration.scope).href

// Значок из уведомления (db/131: у сообщений гостей — значок «Разговоров»): только относительный путь внутри своей области
function iconOf(path) {
  if (typeof path !== 'string' || !path || /^([a-z][a-z0-9+.-]*:|[\\/])/i.test(path)) return icon()
  try {
    const url = new URL(path, self.registration.scope).href
    return url.startsWith(self.registration.scope) ? url : icon()
  } catch {
    return icon()
  }
}

// iPhone не заменяет уведомление по tag — прежние о том же закрываем сами
async function closeSame(tag) {
  try {
    const old = await self.registration.getNotifications()
    old.filter((n) => n.data && n.data.tag === tag).forEach((n) => n.close())
  } catch {
    // список уведомлений недоступен — новое всё равно показываем
  }
}

self.addEventListener('push', (e) => {
  let d = {}
  try {
    d = e.data ? e.data.json() : {}
  } catch {
    d = { body: e.data ? e.data.text() : '' }
  }
  const data = { url: d.url || './' }
  const options = { body: d.body || '', icon: iconOf(d.icon), lang: 'ru', data }
  if (d.tag) {
    data.tag = d.tag
    options.tag = d.tag
    if (d.renotify) options.renotify = true
  }
  if (d.accept) {
    data.accept = d.accept
    options.actions = [{ action: 'accept', title: d.accept_title || 'Принято' }]
  }
  e.waitUntil((async () => {
    if (d.tag) await closeSame(d.tag)
    await self.registration.showNotification(d.title || 'Даима', options)
  })())
})

// Запрос с пределом 10 секунд (вместе с чтением ответа): без него «Принято» на плохой связи молча повисло бы
async function fetchJson(url, options) {
  const stop = new AbortController()
  const t = setTimeout(() => stop.abort(), 10000)
  try {
    const r = await fetch(url, { ...options, signal: stop.signal })
    if (!r.ok) throw new Error(String(r.status))
    return await r.json()
  } finally {
    clearTimeout(t)
  }
}

// «Принято» из уведомления, без открытия ОС: cashier_accept_push по пропуску уведомления. Адрес базы и открытый
// (публичный) ключ кладёт сборка в push-config.json. Не получилось — говорим об этом, нажатие откроет кассу
async function accept(data) {
  try {
    const conf = await fetchJson(new URL('push-config.json', self.registration.scope).href, { cache: 'no-store' })
    await fetchJson(conf.url + '/rest/v1/rpc/cashier_accept_push', {
      method: 'POST',
      headers: { apikey: conf.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_token: data.accept }),
    })
    // Пока принимали, мог прийти повтор
    if (data.tag) await closeSame(data.tag)
  } catch {
    const options = { body: 'Не получилось принять. Откройте кассу', icon: icon(), lang: 'ru', data: { url: data.url } }
    if (data.tag) {
      options.data.tag = data.tag
      options.tag = data.tag
      options.renotify = true
    }
    await self.registration.showNotification('Касса', options)
  }
}

// Нажатие: открытая страница той же программы (ОС или «Разговоры») выводится вперёд и переходит по адресу уведомления;
// нет открытой — открывается новая. Окна просмотра (preview/…) лежат внутри области корня — их не трогаем
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const data = e.notification.data || {}
  if (e.action === 'accept' && data.accept) {
    e.waitUntil(accept(data))
    return
  }
  const url = new URL(data.url || './', self.registration.scope).href
  const home = new URL(self.registration.scope).pathname
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    // GitHub отдаёт страницы и без .html
    const page = (u) => {
      const p = new URL(u).pathname
      if (p === home || p === home + 'index.html') return 'os'
      return p === home + 'razgovory' || p === home + 'razgovory.html' ? 'talks' : null
    }
    const want = page(url) || 'os'
    const mine = all.find((c) => page(c.url) === want)
    if (mine) {
      mine.postMessage({ type: 'daima-open', url })
      return mine.focus()
    }
    return self.clients.openWindow(url)
  })())
})

// ------------------------------------------------------------ программа кассы на телефоне (29.12.2026)
// Включает касса кассира (сообщение daima-offline) — тогда и появляется хранилище; стирает его сама ОС («Выйти», «Доступа
// нет», другой пользователь). Нет хранилища или с ним ошибка — обычный запрос в сеть. Запросы к базе не трогаем.
// Выключить у всех — выпустить sw.js без обработчика fetch, который удаляет хранилище.

const HOME = self.registration.scope
const STORE = 'daima-os-kassa:' + HOME
const PAGES = ['index.html', 'razgovory.html']
const PREVIOUS = HOME + '__prezhnyaya__'
const WINDOW = HOME + '__okno__'
// Сколько ↻ ждёт свежее с сайта, прежде чем показать сохранённое
const FRESH_WAIT = 5000
let freshUntil = 0
const updating = new Map()

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const base = (url) => url.split(/[?#]/)[0].split('/').pop()
const tokens = (text) => text.match(/[\w.-]+\.(?:js|css|woff2?|svg|png)/g) || []
const pageUrl = (page) => (page === 'index.html' ? HOME : HOME + page)
const assetsOf = (html) => [...html.matchAll(/(?:src|href)="(?:\.\/)?(assets\/[^"?#]+\.(?:js|css))"/g)].map((m) => HOME + m[1])
const htmlResponse = (text) => new Response(text, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })

// Годится ли html, чтобы его сохранить: наша страница и в ней названы и программа, и оформление
function goodHtml(html) {
  const files = assetsOf(html)
  return html.includes('id="root"') && files.some((f) => f.endsWith('.js')) && files.some((f) => f.endsWith('.css'))
}

// Файл — в хранилище. Только ответ 200 с непустым телом (беда 15.12: GitHub отдаёт пустой файл)
async function keep(cache, url, r) {
  if (r.status !== 200) return false
  const body = await r.arrayBuffer()
  if (!body.byteLength) return false
  await cache.put(url, new Response(body, { status: 200, headers: r.headers }))
  return true
}

async function getFile(cache, url) {
  if (await cache.match(url, { ignoreVary: true })) return true
  // Сперва из кэша браузера — страница этот файл только что скачала; там пусто или нет — с сайта заново
  for (const mode of ['force-cache', 'reload']) {
    if (await keep(cache, url, await fetch(url, { cache: mode }))) return true
  }
  return false
}

// Сохранённая страница, у которой на месте все её файлы; иначе null
async function complete(cache, page) {
  const saved = await cache.match(HOME + page, { ignoreVary: true })
  if (!saved) return null
  const text = await saved.text()
  for (const f of assetsOf(text)) {
    if (!(await cache.match(f, { ignoreVary: true }))) return null
  }
  return text
}

// Старые файлы убираем, только если на них не ссылаются ни сохранённая страница, ни прежняя (её могли только что отдать),
// ни открытое окно
async function sweep(cache) {
  const wanted = new Set()
  const add = (text) => tokens(text).forEach((t) => wanted.add(t))
  const live = new Set((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((c) => c.id))
  const all = (await cache.keys()).map((r) => r.url)
  for (const url of all) {
    if (url.startsWith(WINDOW) && !live.has(url.slice(WINDOW.length))) await cache.delete(url)
    else if (url.startsWith(WINDOW) || url.startsWith(PREVIOUS) || PAGES.some((p) => url === HOME + p)) {
      add(await (await cache.match(url)).text())
    }
  }
  // Оформление называет шрифты, программа — свои части: их тоже оставляем
  const assets = all.filter((u) => u.startsWith(HOME + 'assets/'))
  const seen = new Set()
  for (let more = true; more;) {
    more = false
    for (const url of assets) {
      if (seen.has(url) || !wanted.has(base(url)) || !/\.(js|css)$/.test(url)) continue
      seen.add(url)
      more = true
      add(await (await cache.match(url)).text())
    }
  }
  for (const url of assets) if (!wanted.has(base(url))) await cache.delete(url)
}

// Страница с сайта мимо кэша. Новая — сначала все её файлы, потом подменяем саму страницу; что-то не так — остаётся прежняя
async function download(cache, page) {
  const r = await fetch(pageUrl(page), { cache: 'no-store' })
  if (r.status !== 200) return
  const html = await r.text()
  if (!goodHtml(html)) return
  for (const f of assetsOf(html)) if (!(await getFile(cache, f))) return
  const old = await cache.match(HOME + page, { ignoreVary: true })
  const was = old ? await old.text() : null
  if (was === html) return
  if (was !== null) await cache.put(PREVIOUS + page, htmlResponse(was))
  await cache.put(HOME + page, htmlResponse(html))
  await sweep(cache)
}

// Одновременные просьбы об одной странице — одно скачивание; ошибка сети или хранилища — молча остаётся прежнее
function refresh(cache, page) {
  let p = updating.get(page)
  if (!p) {
    p = download(cache, page).catch(() => {}).finally(() => updating.delete(page))
    updating.set(page, p)
  }
  return p
}

// Открытие ОС: сохранённая страница сразу, свежая — следом. После ↻ — сперва свежая, не дольше 5 секунд
async function openPage(e, page) {
  let saved
  let cache
  try {
    if (!(await caches.has(STORE))) return fetch(e.request)
    cache = await caches.open(STORE)
    saved = await complete(cache, page)
    const done = refresh(cache, page)
    e.waitUntil(done)
    if (saved !== null && Date.now() < freshUntil) {
      freshUntil = 0
      await Promise.race([done, sleep(FRESH_WAIT)])
      saved = (await complete(cache, page)) || saved
    }
  } catch {
    return fetch(e.request)
  }
  return saved === null ? fetch(e.request) : htmlResponse(saved)
}

// Файл программы: сперва с телефона
async function openAsset(e) {
  let cache
  try {
    if (await caches.has(STORE)) {
      cache = await caches.open(STORE)
      const hit = await cache.match(e.request.url, { ignoreVary: true })
      if (hit) return hit
    }
  } catch {
    cache = undefined
  }
  const r = await fetch(e.request)
  if (cache && r.status === 200) e.waitUntil(keep(cache, e.request.url, r.clone()).catch(() => {}))
  return r
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== new URL(HOME).origin || !url.pathname.startsWith(new URL(HOME).pathname)) return
  const path = url.pathname.slice(new URL(HOME).pathname.length)
  // Просмотры изменений и подарок — не наши: у них своё
  if (path.startsWith('preview/') || path.startsWith('podarok/')) return
  const asset = path.startsWith('assets/')
  if (url.search) {
    // Защита от пустого файла из index.html берёт файл заново (?r=) — значит, сохранённому верить нельзя
    if (asset && url.search.startsWith('?r=')) e.waitUntil(caches.delete(STORE).catch(() => {}))
    return
  }
  const page = path === '' ? 'index.html' : PAGES.includes(path) ? path : null
  if (page && req.mode === 'navigate') e.respondWith(openPage(e, page))
  else if (asset) e.respondWith(openAsset(e))
})

// Касса кассира открыта: заводим хранилище, кладём то, что она уже загрузила, и проверяем, не вышла ли новая версия.
// В ответ — файлы версии, что теперь лежит на телефоне
async function turnOn(e) {
  const cache = await caches.open(STORE)
  const files = (Array.isArray(e.data.files) ? e.data.files : [])
    .filter((f) => typeof f === 'string' && f.startsWith(HOME + 'assets/') && !f.includes('?'))
  if (e.source && e.source.id) await cache.put(WINDOW + e.source.id, new Response(files.map(base).join('\n')))
  for (const f of files) await getFile(cache, f).catch(() => false)
  await refresh(cache, 'index.html')
  const saved = await complete(cache, 'index.html')
  if (saved !== null && e.ports && e.ports[0]) e.ports[0].postMessage({ files: assetsOf(saved) })
}

self.addEventListener('message', (e) => {
  const type = e.data && e.data.type
  if (type === 'daima-fresh') {
    freshUntil = Date.now() + 15000
    if (e.ports && e.ports[0]) e.ports[0].postMessage(true)
  }
  if (type === 'daima-offline-off') e.waitUntil(caches.delete(STORE).catch(() => {}))
  if (type === 'daima-offline') e.waitUntil(turnOn(e).catch(() => {}))
})
