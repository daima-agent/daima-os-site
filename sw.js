// Уведомления ОС на телефон (db/36). Только две вещи: принять уведомление и открыть ОС по нажатию.
// Ничего не кэширует и запросы страницы не трогает: загрузка и обновления ОС — как без него.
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
