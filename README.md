# Gelişmiş Proxy Yönetimli İzlenme Botu

Bu proje, hedeflenen web sitelerini Playwright kullanarak izole tarayıcı oturumlarıyla yükleyen ve proxy hatalarını en aza indiren gelişmiş bir izlenme botudur.

## Özellikler

- **Gelişmiş Proxy Yöneticisi (`ProxyManager`):**
  - **Hedef Odaklı HTTPS CONNECT Doğrulaması:** Proxyleri basit bir bağlantı testi yerine, doğrudan hedef sunucuya (`pump.fun:443`) güvenli bir tünel açıp açamadığına göre doğrular.
  - **Dinamik Havuz Yönetimi:** Çalışan (`good`), test edilen (`testing`) ve ölü (`dead`) proxyleri ayırarak tarayıcı oturumlarının ölü proxylere takılmasını önler.
  - **Aktif Hata Tespiti (Feedback Loop):** Playwright oturumunda hata veren proxy anında işaretlenir ve arka planda kara listeye (blacklist) alınır.
  - **Yük Dengeleme (Least-Connections):** Concurrent slotların aynı proxy üzerinde çakışmasını engellemek için yükü en az aktif bağlantısı olan proxylere dağıtır.
  - **Otomatik Ücretsiz Proxy Çekimi:** `config.json` dosyasında aktif edilirse, internetten ücretsiz proxy çekip doğrular.

## Kurulum ve Çalıştırma

1. **Gereksinimler:** Bilgisayarınızda [Node.js](https://nodejs.org/) kurulu olmalıdır.
2. **Bağımlılıkları Yükleme:**
   Klasörün içinde bir terminal açarak şu komutu çalıştırın:
   ```bash
   npm install
   ```
3. **Yapılandırma (`config.json`):**
   `config.json` dosyasını kendi ihtiyaçlarınıza göre düzenleyin:
   - `targetUrl`: Botun ziyaret edeceği hedef adres.
   - `concurrency`: Aynı anda açılacak tarayıcı oturumu (slot) sayısı.
   - `headless`: `true` ise tarayıcılar arka planda çalışır, `false` ise görünür olur.
   - `useProxy`: Proxy kullanımını açar/kapatır.
   - `autoScrapeFreeProxies`: Otomatik ücretsiz proxy çekimini açar/kapatır.

4. **Proxyleri Ekleme (`proxies.txt`):**
   `proxies.txt` dosyasına kendi proxy listelerinizi ekleyebilirsiniz (IP:PORT, IP:PORT:USER:PASS veya USER:PASS@IP:PORT formatlarında).

5. **Çalıştırma:**
   ```bash
   node bot.js
   ```

## Lisans
Bu proje MIT lisansı altındadır.
