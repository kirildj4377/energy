require('dotenv').config();
const express = require('express');
const path = require('path');
const { parse } = require('csv-parse/sync');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const FALLBACK_PRODUCTS = [
  {
    id: 'demo-1',
    sku: 'EVC-101',
    title: 'Аккумулятор LiFePO4 12.8V 100Ah BMS',
    category: 'Аккумуляторы',
    price: 11500,
    image: '',
    description:
      'Тестовый товар (показывается, если таблица недоступна из песочницы). 6000+ циклов.',
    inStock: true,
    stockLabel: 'В наличии',
    specs: { Напряжение: '12.8 В', Ёмкость: '100 А·ч', Технология: 'LiFePO4' },
  },
  {
    id: 'demo-2',
    sku: 'EVC-201',
    title: 'Гибридный инвертор 3.5 кВт 24V Pure Sine',
    category: 'Инверторы',
    price: 16900,
    image: '',
    description: 'Чистая синусоида, встроенный MPPT-контроллер.',
    inStock: true,
    stockLabel: 'В наличии',
    specs: { Мощность: '3500 Вт', Напряжение: '24 В', Тип: 'Гибридный' },
  },
];

let cachedProducts = null;
let cacheTimestamp = 0;
const CACHE_TTL = 5 * 60 * 1000;

function pickField(row, candidates) {
  const keys = Object.keys(row || {});
  for (const candidate of candidates) {
    const found = keys.find((k) =>
      k.trim().toLowerCase().includes(candidate.toLowerCase())
    );
    if (found && row[found] !== undefined && String(row[found]).trim() !== '') {
      return String(row[found]).trim();
    }
  }
  return '';
}

function parsePrice(raw) {
  if (!raw) return 0;
  const cleaned = String(raw)
    .replace(/[^\d.,]/g, '')
    .replace(',', '.');
  return Math.round(parseFloat(cleaned)) || 0;
}

function normalizeCategory(rawCat, title) {
  const text = `${rawCat} ${title}`.toLowerCase();
  if (
    text.includes('аккум') ||
    text.includes('акум') ||
    text.includes('lifepo4') ||
    text.includes('батаре') ||
    text.includes('agm')
  ) {
    return 'Аккумуляторы';
  }
  if (
    text.includes('инверт') ||
    text.includes('інверт') ||
    text.includes('дбж') ||
    text.includes('ибп')
  ) {
    return 'Инверторы';
  }
  if (
    text.includes('солнеч') ||
    text.includes('соняч') ||
    text.includes('панел')
  ) {
    return 'Солнечные панели';
  }
  return rawCat || 'Комплектующие';
}

async function fetchProductsFromSheet(force = false) {
  const now = Date.now();
  if (!force && cachedProducts && now - cacheTimestamp < CACHE_TTL) {
    return cachedProducts;
  }

  const csvUrl = process.env.GOOGLE_SHEET_CSV_URL;
  if (!csvUrl) {
    return FALLBACK_PRODUCTS;
  }

  try {
    const response = await fetch(csvUrl);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const csvText = await response.text();
    const records = parse(csvText, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });

    const products = records
      .map((row, index) => {
        const title =
          pickField(row, [
            'название',
            'назва',
            'товар',
            'title',
            'name',
            'модель',
          ]) || `Товар #${index + 1}`;
        const rawPrice = pickField(row, [
          'цена',
          'ціна',
          'price',
          'стоимость',
          'вартість',
        ]);
        const rawCat = pickField(row, [
          'категория',
          'категорія',
          'category',
          'тип',
          'группа',
        ]);
        const category = rawCat || 'Комплектующие';

        const rawImages = pickField(row, [
          'image_url',
          'images',
          'фото',
          'изображение',
          'зображення',
          'image',
          'img',
          'url',
          'картинка',
        ]);
        const images = rawImages
          .split(/[\n,|;]+/)
          .map((s) => s.trim())
          .filter((url) => url.startsWith('http'));
        const image = images[0] || '';
        const badge = pickField(row, [
          'badge',
          'бейдж',
          'метка',
          'хит',
          'акция',
        ]);
        const description = pickField(row, [
          'описание',
          'опис',
          'description',
          'характеристики',
          'spec',
        ]);
        const stockRaw = pickField(row, [
          'наличие',
          'наявність',
          'stock',
          'остаток',
          'статус',
        ]);
        const sku =
          pickField(row, ['артикул', 'код', 'sku', 'id']) ||
          `EVC-${100 + index}`;

        const inStock = ![
          'нет',
          'немає',
          '0',
          'out',
          'false',
          'закончился',
        ].some((w) => stockRaw.toLowerCase().includes(w));

        const specs = {};
        for (const [k, v] of Object.entries(row)) {
          if (v && String(v).trim() && !k.toLowerCase().includes('http')) {
            specs[k.trim()] = String(v).trim();
          }
        }

        return {
          id: String(index + 1),
          sku,
          title,
          category,
          price: parsePrice(rawPrice),
          image,
          images,
          badge,
          description,
          inStock,
          stockLabel: stockRaw || (inStock ? 'В наличии' : 'Под заказ'),
          specs,
        };
      })
      .filter((p) => p.title && p.price > 0);

    if (products.length > 0) {
      cachedProducts = products;
      cacheTimestamp = now;
      return products;
    }
    return FALLBACK_PRODUCTS;
  } catch (err) {
    console.error(
      'Ошибка загрузки Google Таблицы, отдаём резервный список:',
      err.message
    );
    return cachedProducts || FALLBACK_PRODUCTS;
  }
}

const serverTranslationCache = new Map();

async function translateTextServer(text, targetLang) {
  const clean = String(text || '').trim();
  if (!clean) return clean;

  // Не переводим ссылки, числа и технические значения вроде 12.8V / 100Ah
  if (
    /^https?:\/\//i.test(clean) ||
    /^[\d\s.,+\-%/VWAhкВтВ·год]+$/i.test(clean)
  ) {
    return clean;
  }

  const cacheKey = `${targetLang}::${clean}`;
  if (serverTranslationCache.has(cacheKey)) {
    return serverTranslationCache.get(cacheKey);
  }

  const langMap = { uk: 'uk', ru: 'ru', en: 'en' };
  const tl = langMap[targetLang] || 'uk';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    tl
  )}&dt=t&q=${encodeURIComponent(clean)}`;

  try {
    const res = await fetch(url);
    if (!res.ok) return clean;
    const data = await res.json();
    const translated = Array.isArray(data?.[0])
      ? data[0]
          .map((part) => part?.[0] || '')
          .join('')
          .trim()
      : clean;

    const finalText = translated || clean;
    serverTranslationCache.set(cacheKey, finalText);
    return finalText;
  } catch (err) {
    return clean;
  }
}

async function localizeProductsServer(products, lang) {
  const normalizedLang = ['uk', 'ru', 'en'].includes(lang) ? lang : 'uk';

  // Собираем уникальные строки из всех товаров
  const uniqueStrings = new Set();
  for (const p of products) {
    if (p.title) uniqueStrings.add(String(p.title).trim());
    if (p.category) uniqueStrings.add(String(p.category).trim());
    if (p.description) uniqueStrings.add(String(p.description).trim());
    if (p.stockLabel) uniqueStrings.add(String(p.stockLabel).trim());
    for (const [k, v] of Object.entries(p.specs || {})) {
      if (k) uniqueStrings.add(String(k).trim());
      if (v) uniqueStrings.add(String(v).trim());
    }
  }

  // Переводим пачками, чтобы не перегружать запрос
  const list = [...uniqueStrings];
  const chunkSize = 10;
  for (let i = 0; i < list.length; i += chunkSize) {
    const batch = list.slice(i, i + chunkSize);
    await Promise.all(
      batch.map((str) => translateTextServer(str, normalizedLang))
    );
  }

  const tr = (val) => {
    const clean = String(val || '').trim();
    if (!clean) return clean;
    return serverTranslationCache.get(`${normalizedLang}::${clean}`) || clean;
  };

  return products.map((p) => {
    const localizedSpecs = {};
    for (const [k, v] of Object.entries(p.specs || {})) {
      localizedSpecs[tr(k)] = tr(v);
    }

    return {
      ...p,
      title: tr(p.title),
      category: tr(p.category),
      description: tr(p.description),
      stockLabel: tr(p.stockLabel),
      specs: localizedSpecs,
    };
  });
}

async function sendTelegramNotification(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !chatId) {
    console.log('⚠️ Telegram не настроен. Сообщение заказа:\n', text);
    return { sent: false, reason: 'Telegram credentials not set' };
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
    }),
  });

  const data = await res.json();
  return { sent: data.ok, data };
}

app.get('/api/products', async (req, res) => {
  try {
    const refresh = req.query.refresh === '1';
    const lang = String(req.query.lang || 'uk').toLowerCase();
    const baseProducts = await fetchProductsFromSheet(refresh);
    const products = await localizeProductsServer(baseProducts, lang);
    res.json({ ok: true, products });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/company-info', (req, res) => {
  res.json({
    fopName: process.env.FOP_NAME || 'ФОП Іваненко І.І.',
    edrpou: process.env.FOP_EDRPOU || '1234567890',
    iban: process.env.FOP_IBAN || 'UA003220010000026000000000000',
    phone: process.env.FOP_PHONE || '+38 (099) 000-00-00',
    onlinePaymentConfigured: Boolean(process.env.MONO_TOKEN),
  });
});

app.post('/api/order', async (req, res) => {
  try {
    const { customer, items, total, paymentMethod } = req.body;

    if (
      !customer?.name ||
      !customer?.phone ||
      !Array.isArray(items) ||
      items.length === 0
    ) {
      return res
        .status(400)
        .json({ ok: false, error: 'Заполните имя, телефон и добавьте товары' });
    }

    const orderId = `EVC-${Date.now().toString().slice(-6)}`;
    const paymentLabels = {
      online: '💳 Онлайн-оплата картой (Monobank / Apple Pay)',
      iban: '🏦 Оплата по реквизитам IBAN (ФОП)',
      cod: '📦 Наложенный платёж (Новая Почта)',
    };

    const itemsLines = items
      .map(
        (item, i) =>
          `${i + 1}. <b>${item.title}</b> (${item.qty} шт.) — ${
            item.price * item.qty
          } грн`
      )
      .join('\n');

    const message = [
      `⚡ <b>НОВЫЙ ЗАКАЗ #${orderId}</b>`,
      ``,
      `👤 <b>Клиент:</b> ${customer.name}`,
      `📞 <b>Телефон:</b> ${customer.phone}`,
      `🚚 <b>Доставка:</b> ${customer.city || 'Не указан'}, ${
        customer.delivery || 'Новая Почта'
      }`,
      `💰 <b>Оплата:</b> ${paymentLabels[paymentMethod] || paymentMethod}`,
      customer.comment ? `💬 <b>Комментарий:</b> ${customer.comment}` : '',
      ``,
      `🛒 <b>Товары:</b>`,
      itemsLines,
      ``,
      `💵 <b>ИТОГО: ${total} грн</b>`,
    ]
      .filter(Boolean)
      .join('\n');

    await sendTelegramNotification(message);

    let paymentUrl = null;
    if (paymentMethod === 'online' && process.env.MONO_TOKEN) {
      const origin = `${req.protocol}://${req.get('host')}`;
      const monoRes = await fetch(
        'https://api.monobank.ua/api/merchant/invoice/create',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Token': process.env.MONO_TOKEN,
          },
          body: JSON.stringify({
            amount: Math.round(total * 100),
            ccy: 980,
            merchantPaymInfo: {
              reference: orderId,
              destination: `Оплата заказа ${orderId} (${process.env.FOP_NAME})`,
            },
            redirectUrl: `${origin}/?paid=${orderId}`,
          }),
        }
      );
      const monoData = await monoRes.json();
      if (monoData.pageUrl) {
        paymentUrl = monoData.pageUrl;
      }
    }

    res.json({
      ok: true,
      orderId,
      paymentMethod,
      paymentUrl,
      demoOnlinePayment: paymentMethod === 'online' && !paymentUrl,
    });
  } catch (err) {
    console.error('Ошибка оформления заказа:', err);
    res
      .status(500)
      .json({ ok: false, error: 'Ошибка сервера при оформлении заказа' });
  }
});

app.post('/api/order/confirm-demo-payment', async (req, res) => {
  const { orderId, total } = req.body;
  await sendTelegramNotification(
    `✅ <b>ЗАКАЗ #${orderId} ОПЛАЧЕН ОНЛАЙН!</b>\nСумма: <b>${total} грн</b>`
  );
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`🚀 Сервер запущен на http://localhost:${PORT}`);
});



app.post('/api/calc-lead', async (req, res) => {
  const { objectType, power, autonomy, contact, lang } = req.body || {};
  if (!contact) {
    return res.status(400).json({ ok: false, error: 'Contact is required' });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.error('[CALC_LEAD] Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID');
    return res.status(500).json({ ok: false, error: 'Telegram env vars are missing' });
  }

  const text = [
    '🛠 Инженерный подбор системы',
    `• Объект: ${objectType || '-'}`,
    `• Мощность: ${power || '-'}`,
    `• Автономность: ${autonomy || '-'}`,
    `• Контакт: ${contact}`,
    `• Язык: ${lang || 'uk'}`,
  ].join('\n');

  try {
    const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
      }),
    });

    const tgData = await tgRes.json().catch(() => ({}));
    if (!tgRes.ok || !tgData.ok) {
      console.error('[CALC_LEAD] Telegram error:', tgData);
      return res.status(502).json({
        ok: false,
        error: tgData.description || `Telegram HTTP ${tgRes.status}`,
      });
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error('[CALC_LEAD] Fetch failed:', err);
    return res.status(500).json({ ok: false, error: err.message || 'Telegram request failed' });
  }
});