const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// Yapılandırma dosyasını yükle
const configPath = path.join(__dirname, 'config.json');
let config = {};
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (error) {
  console.error('config.json yüklenirken hata oluştu:', error.message);
  process.exit(1);
}

// ProxyManager'ı başlat
const ProxyManager = require('./proxyManager');
const proxyManager = new ProxyManager(config);

let running = true;
let browser = null;

async function runSlot(slotId) {
  console.log(`[Slot ${slotId}] Başlatılıyor...`);

  while (running) {
    let context = null;
    let page = null;
    let selectedProxy = null;
    let success = false;

    try {
      const options = {
        viewport: { width: 1280, height: 720 },
        bypassCSP: true,
        ignoreHTTPSErrors: true,
      };

      // Rastgele User-Agent seçimi
      if (config.randomizeUserAgent && config.userAgentList && config.userAgentList.length > 0) {
        const randomUA = config.userAgentList[Math.floor(Math.random() * config.userAgentList.length)];
        options.userAgent = randomUA;
      }

      // Proxy yapılandırması
      if (config.useProxy) {
        selectedProxy = proxyManager.getProxy(slotId);
        if (selectedProxy) {
          options.proxy = selectedProxy.parsed;
          console.log(`[Slot ${slotId}] Proxy kullanılıyor: ${selectedProxy.parsed.server}`);
        } else {
          console.warn(`[Slot ${slotId}] Kullanılabilir proxy bulunamadı! 5 saniye sonra tekrar denenecek.`);
          await new Promise(resolve => setTimeout(resolve, 5000));
          continue;
        }
      }

      // Yeni izole tarayıcı oturumu aç
      context = await browser.newContext(options);
      page = await context.newPage();

      // Resim ve yazı tiplerini (font) yüklemeyerek bant genişliğini ve RAM kullanımını azalt
      await page.route('**/*', (route) => {
        const type = route.request().resourceType();
        if (type === 'image' || type === 'font') {
          route.abort();
        } else {
          route.continue();
        }
      });

      // Varsayılan sayfa yüklenme süresi (60 saniye)
      page.setDefaultTimeout(60000);

      console.log(`[Slot ${slotId}] Sayfaya gidiliyor: ${config.targetUrl}`);
      
      // Sayfaya git ve DOM'un yüklenmesini bekle
      await page.goto(config.targetUrl, { waitUntil: 'domcontentloaded' });
      console.log(`[Slot ${slotId}] Sayfa başarıyla yüklendi.`);
      
      // Eğer buraya kadar hatasız geldiyse, proxy başarılı çalışmıştır
      success = true;

      // Sayfa içi video/ses medyası varsa otomatik oynatmayı dener (Örn: Twitch, YouTube vb.)
      try {
        await page.evaluate(() => {
          // Yaygın oynatıcı elementlerini veya oynat butonlarını hedefle
          const playButtons = document.querySelectorAll('button[aria-label="Play"], button[class*="play"], .play-button, video');
          playButtons.forEach(btn => {
            if (btn.tagName === 'VIDEO') {
              btn.play().catch(() => {});
            } else if (typeof btn.click === 'function') {
              btn.click();
            }
          });
        });
      } catch (evalError) {
        // Otomatik oynatma denemesi başarısız olsa da devam et
      }

      // Belirtilen süre kadar bekle
      const waitTime = config.durationSeconds * 1000;
      if (waitTime > 0) {
        await page.waitForTimeout(waitTime);
        console.log(`[Slot ${slotId}] Süre doldu (${config.durationSeconds}sn). Oturum yenileniyor...`);
      } else {
        // durationSeconds: 0 ise süresiz bekle
        while (running) {
          await page.waitForTimeout(10000);
        }
      }

    } catch (error) {
      console.error(`[Slot ${slotId}] Hata oluştu: ${error.message}`);
      // Hata durumunda hızlıca döngüye girip sistemi yormamak için 5 saniye bekle
      await new Promise(resolve => setTimeout(resolve, 5000));
    } finally {
      if (selectedProxy) {
        proxyManager.releaseProxy(selectedProxy, success);
      }
      if (context) {
        await context.close().catch(() => {});
      }
    }
  }
}

async function start() {
  console.log('==================================================');
  console.log('            İZLENME BOTU BAŞLATILIYOR            ');
  console.log('==================================================');
  console.log(`Hedef URL: ${config.targetUrl}`);
  console.log(`Oturum Sayısı (Eşzamanlı): ${config.concurrency}`);
  console.log(`Headless (Arka Plan): ${config.headless ? 'Evet' : 'Hayır'}`);
  console.log(`Proxy Kullanımı: ${config.useProxy ? 'Aktif' : 'Pasif'}`);
  console.log('==================================================');

  // Tarayıcıyı başlatmadan önce ilk proxy doğrulamalarının tamamlanması için 3 saniye bekleyelim
  if (config.useProxy) {
    console.log('Proxy havuzu doğrulanırken bekleniyor (3 saniye)...');
    await new Promise(resolve => setTimeout(resolve, 3000));
  }

  // Ana tarayıcıyı başlat
  browser = await chromium.launch({
    headless: config.headless,
    args: [
      '--disable-dev-shm-usage',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-gpu',
      '--js-flags="--max-old-space-size=256"',
      '--disable-extensions',
      '--disable-component-update'
    ]
  });

  // Belirtilen eşzamanlı oturum sayısı kadar slot (worker) başlat
  const slots = [];
  for (let i = 1; i <= config.concurrency; i++) {
    slots.push(runSlot(i));
    // Tarayıcıların aynı milisaniyede yığılma yapmaması için aralarında 3 saniye gecikme koy
    await new Promise(resolve => setTimeout(resolve, 3000));
  }

  // Tüm slotların çalışmasını bekle
  await Promise.all(slots);
}

// SIGINT (Ctrl+C) sinyalini yakala ve temiz kapatma yap
process.on('SIGINT', async () => {
  console.log('\n[SİNYAL] Bot kapatılıyor. Lütfen bekleyin...');
  running = false;
  if (browser) {
    await browser.close().catch(() => {});
  }
  console.log('Bot başarıyla kapatıldı.');
  process.exit(0);
});

start().catch(async (error) => {
  console.error('Ana süreç hatası:', error);
  if (browser) {
    await browser.close().catch(() => {});
  }
  process.exit(1);
});
